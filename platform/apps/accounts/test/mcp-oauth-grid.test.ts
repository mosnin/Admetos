import { decodeJwt } from "jose";
import { expect, it, vi } from "vitest";
import { MCP_FIXED_INPUT_TOOLS, MCP_READ_GROUP_LIMIT, mcpDigest, mcpFixedReadProof } from "@admetos/contracts";
import { resolveAuthority } from "../src/mcp.js";
import { freshReads } from "./mcp-consent-fixture.js";

const count = MCP_FIXED_INPUT_TOOLS;
const full = process.env.MCP_OAUTH_TICKET_GRID === "1";
type Row = { slot: number; id: string; position: number; detail: { tool: string } };
type Item = Pick<Row, "slot" | "id">;
const groupMask = (rows: Item[]) => rows.reduce((mask, r) => mask | (1 << r.slot), 0);
const pop = Array.from({ length: 1 << count }, (_, m) => m.toString(2).replaceAll("0", "").length);

/** Use the statement and committed arguments from a real 12-read consent.
 * Freeze only the test database clock for the longer replay. */
async function capture() {
  const tools = Array.from({ length: count }, (_, i) => "item" + String(i).padStart(2, "0"));
  const w = await freshReads(false, tools);
  const db = w.env.sqlite;
  const names = tools.map(name => "agenda_" + name);
  const readList = "admetos.read-list/v1 person\n" + names.map(name => name + " context:read\n").join("");
  const readInputs = JSON.stringify(Object.fromEntries(names.map((name, index) => [name, { index }])));
  const { preview, finish } = await w.begin();
  const { fields } = await preview({ oncePerTool: "yes", readList, readInputs, stay: "yes" });
  const token = await finish(await w.send(fields));
  const claims = decodeJwt(token.access!);
  const { access, spend } = await resolveAuthority(w.env.auth.security.db, claims, undefined, ["agenda"]);
  expect(access.consentTickets).toBe(true);
  const nonce = access.fixedInputs!.nonce;
  const cells = await Promise.all(tools.map(async (tool, index) => ({
    app: "agenda", tool, scopes: "context:read", proof: await mcpFixedReadProof(nonce, "agenda", tool, { index }),
  })));
  const now = Math.floor(Date.now() / 1000);
  const deadline = now + 45;
  const prepare = db.prepare.bind(db);
  const writes: { query: string; args: unknown[] }[] = [];
  db.exec("savepoint sample");
  const spy = vi.spyOn(db, "prepare").mockImplementation(query => {
    const stmt = prepare(query);
    const all = stmt.all.bind(stmt);
    if (query.includes('insert into "mcpReserveOAuthTicket"')) vi.spyOn(stmt, "all").mockImplementation((...values: unknown[]) => {
      writes.push({ query, args: values.flat() });
      return all(...values);
    });
    return stmt;
  });
  try {
    for (let j = 0; j < count; j += MCP_READ_GROUP_LIMIT) {
      const used = await spend!(deadline, cells.slice(j, j + MCP_READ_GROUP_LIMIT));
      expect([...used].sort()).toEqual([0, 1, 2]);
    }
    expect((await spend!(deadline, [cells[0]!])).size).toBe(0);
  } finally {
    spy.mockRestore();
    db.exec("rollback to sample; release sample");
  }
  expect(writes).toHaveLength(5);
  const { query, args } = writes[0]!;
  expect(new Set(writes.map(w => w.query)).size).toBe(1);
  expect(args.length).toBeLessThan(100);
  const source = args.findIndex(a => typeof a === "string" && a.startsWith('[{"id":"aud_'));
  expect(source).toBeGreaterThan(0);
  const items = writes.slice(0, -1).flatMap(w => JSON.parse(w.args[source] as string) as Row[]);
  expect(items.map(r => r.slot)).toEqual(tools.map((_, index) => index));
  expect(items.map(r => r.detail.tool)).toEqual(tools);
  const params = (slots: number[]) => args.map((a, index) => index === source
    ? JSON.stringify(slots.map((slot, position) => ({ ...items[slot]!, position }))) : a);
  let clock = now;
  db.function("unixepoch", () => BigInt(clock));
  const statement = db.prepare(query);
  const execute = (values: unknown[]) => statement.all(...values) as Item[];
  const state = db.prepare(`select coalesce((select sum(1 << slot) from mcpOAuthTicketUse),0) as spent,
      coalesce(sum(1 << (json_extract(detail,'$.readGrantSlot')-1)),0) as audited,
      coalesce(sum(1 << (json_extract(detail,'$.readGrantNumber')-1)),0) as ordinal, count(*) as entries
    from auditLog where action='token.exchanged' and json_type(detail,'$.oauthReadReceipt')='text'`);
  function assertState(mask: number, returned: Item[], added: number) {
    const row = state.get() as { spent: number; audited: number; ordinal: number; entries: number };
    if (row.spent !== mask || row.audited !== mask || row.entries !== pop[mask] || row.ordinal !== (1 << row.entries) - 1 ||
        groupMask(returned) !== added || returned.length !== pop[added] ||
        returned.some(r => items[r.slot]!.id !== r.id)) throw Error("Different spend or audit at " + mask + "/" + added);
  }
  return { w, db, params, execute, assertState, deadline, setClock: (at: number) => { clock = at; } };
}

it("commits one complete event per fresh slot through every prior balance", async () => {
  const { db, params, execute, assertState } = await capture();
  try {
    const groups = pop.flatMap((n, mask) => {
      if (!n || n > MCP_READ_GROUP_LIMIT) return [];
      const slots = Array.from({ length: count }, (_, i) => i).filter(i => mask & (1 << i));
      return [{ mask, values: params(slots) }];
    });
    const output = new Array<string>(pop.length);
    let issued = 0, attempts = 0;
    function walk(slot: number, prior: number) {
      if (slot < count) {
        walk(slot + 1, prior);
        db.exec("savepoint more");
        const next = prior | (1 << slot);
        assertState(next, execute(params([slot])), 1 << slot);
        walk(slot + 1, next);
        db.exec("rollback to more; release more");
        return;
      }
      let row = "";
      for (const { mask, values } of full ? groups : [groups[prior % groups.length]!]) {
        db.exec("savepoint attempt");
        const fresh = execute(values);
        assertState(mask | prior, fresh, mask & ~prior);
        attempts++;
        row += String(fresh.length);
        issued += fresh.length;
        db.exec("rollback to attempt; release attempt");
      }
      output[prior] = row;
    }
    walk(0, 0);
    assertState(0, [], 0);
    expect(groups.length).toBe(298);
    expect(attempts).toBe(full ? 1_220_608 : 4096);
    if (full) console.log("MCP_OAUTH_BALANCE " + JSON.stringify({
      masks: pop.length, groups: groups.length, issued, attempts, digest: await mcpDigest(output.join("")),
    }));
  } finally { db.close(); }
}, full ? 1_200_000 : 60_000);

it("rechecks the grant, client, person, policies, installation, time and both writes at issuance", async () => {
  const { w, db, params, execute, assertState, deadline, setClock } = await capture();
  try {
    const org = w.acme.id, user = w.acme.owner.id, client = w.client_id;
    const values = params([11, 0, 5]);
    const update = (query: string, ...args: (string | null)[]) => {
      const statement = db.prepare(query);
      return () => statement.run(...args);
    };
    const off = (kind: string, ...ids: string[]) => update(`insert into mcpBoundary
      (organizationId,selector,kind,userId,revision,boundary,updatedAt,updatedBy)
      values (?,?,?,?,1,'{"version":1,"mode":"off"}',1,?)`, org, JSON.stringify([kind, ...ids]), kind, ids[0] ?? null, user);
    const install = (patch: string) => update("update appInstallation set " + patch + " where organizationId=? and appId='agenda'", org);
    const registered = (patch: string) => update("update oauthClient set " + patch + " where clientId=?", client);
    db.exec(`create temp table missing(kind text);
      create temp trigger noTicket before insert on mcpOAuthTicketUse
        when new.slot=0 and exists(select 1 from missing where kind='ticket') begin select raise(ignore); end;
      create temp trigger noAudit before insert on auditLog
        when new.action='token.exchanged' and json_extract(new.detail,'$.readGrantNumber')=2
        and exists(select 1 from missing where kind='audit') begin select raise(ignore); end;`);
    const axes = {
      verified: update("update user set emailVerified=0 where id=?", user),
      role: update("update member set role='admin' where organizationId=? and userId=?", org, user),
      workspace: off("workspace"),
      personal: off("person", user),
      connection: off("client", user, client),
      consent: update("update oauthConsent set mcpRevision=mcpRevision+1 where clientId=?", client),
      ceiling: update("update mcpOAuthGrant set ceiling='[]'"),
      grant: update("update mcpOAuthGrant set expiresAt=0"),
      client: registered("disabled=1"),
      proof: registered("dpopBoundAccessTokens=1"),
      resource: update("delete from oauthClientResource where clientId=?", client),
      installation: install("status='removed'"),
      product: update("update oauthClient set metadata='{}' where softwareId='agenda'"),
      ticket: update("insert into missing values ('ticket')"),
      audit: update("insert into missing values ('audit')"),
    };
    const effects = Object.values(axes);
    const history: string[] = [];
    function run(index: number) {
      const late = index & (1 << effects.length);
      setClock(late ? deadline : deadline - 1);
      db.exec("savepoint submit");
      let returned: Item[] = [];
      try { returned = execute(values); }
      catch (error) {
        if (!(error instanceof Error) || !/OAuth ticket (unavailable|audit unavailable)/.test(error.message)) throw error;
      }
      const mask = index ? 0 : (1 << 11) | (1 << 5) | 1;
      assertState(mask, returned, mask);
      db.exec("rollback to submit; release submit");
      return String(returned.length);
    }
    function visit(i: number, index: number) {
      if (i === effects.length) {
        history[index] = run(index);
        const late = index | (1 << i);
        history[late] = run(late);
        return;
      }
      visit(i + 1, index);
      if (!full && index !== 0) return;
      db.exec("savepoint alterOne");
      effects[i]!();
      visit(i + 1, index | (1 << i));
      db.exec("rollback to alterOne; release alterOne");
    }
    visit(0, 0);
    // Isolate more changes that overlap the primary dimensions.
    const team = "tem_" + "t".repeat(26);
    db.prepare("insert into orgTeam values (?,?,?,?,?)").run(team, org, "Session", 1, 1);
    const more = {
      teams: update("insert into orgTeamMember values (?,?,?,1)", team, org, user),
      slug: update("update organization set slug='moved' where id=?", org),
      name: update("update organization set name='changed' where id=?", org),
      callback: registered(`redirectUris='["https://new.example.org/authorized"]'`),
      metadata: registered("metadata='{}' || ' '"),
      revoke: update("delete from oauthConsent where clientId=?", client),
      retired: update("delete from mcpOAuthGrant"),
      tool: install("tools='[]'"),
      permission: install("scopes='[]'"),
      binding: install("mcpGrant=null"),
      disabled: update("update oauthClient set disabled=1 where softwareId='agenda'"),
    };
    for (const [label, change] of Object.entries(more)) {
      db.exec("savepoint alternate");
      expect(change().changes, label).toBeGreaterThan(0);
      expect(run(1), label).toBe("0");
      db.exec("rollback to alternate; release alternate");
    }
    expect(history.filter(Boolean)).toHaveLength(full ? 65536 : 32);
    if (full) console.log("MCP_OAUTH_RELEASE " + JSON.stringify({
      axes: [...Object.keys(axes), "expiry"], states: history.length, extra: Object.keys(more),
      digest: await mcpDigest(history.join("")),
    }));
  } finally { db.close(); }
}, full ? 240_000 : 60_000);
