import { expect, it, vi } from "vitest";
import {
  ACCESS_TOKEN_TYPE, MCP_ACCESS_VERSION, MCP_FIXED_INPUT_TOOLS, MCP_GROUP_GRANTS_RESOURCE, MCP_GROUP_GRANTS_TYPE,
  MCP_READ_GROUP_LIMIT, TOKEN_EXCHANGE_GRANT, canonicalJson, mcpDigest, mcpFixedReadInputs, mcpFixedReadProof,
  mcpPermit, packMcpAgentReads,
} from "@admetos/contracts";
import type { CatalogEntry } from "../src/mcp-directory.js";
import { ISSUER } from "./helpers.js";
import { world, agent, read } from "./mcp-agent-fixture.js";

const count = MCP_FIXED_INPUT_TOOLS;
const cases = it.runIf(process.env.MCP_AGENT_SPEND === "1");
type Item = { id: string; app: string; slot: number; position: number; detail: { tool: string } };
type Statement = { query: string; args: unknown[] };

/** Capture all twelve approved slots from a real run. Reuse the exact
 * issuer statement with subsets of those rows. No service secrets or
 * signed requests leave the test process. Freeze only SQLite's local
 * clock during replay so a long run cannot turn into an expiry test. */
async function capture() {
  const w = await world();
  const { env, add, mint, catalog, acme, gateway, privateRequest } = w;
  const db = env.sqlite;
  const app = "ledger";
  const tools = Array.from({ length: count }, (_, i) => "read" + String(i).padStart(2, "0"));
  await add(app, tools.map(name => ({ name, effect: "read", access: read })));
  const names = tools.map(name => app + "_" + name);
  const list = "admetos.read-list/v1 agent\n" + names.map(n => n + " context:read\n").join("");
  const inputs = Object.fromEntries(names.map((n, index) => [n, { index }]));
  const nonce = crypto.randomUUID();
  const fixed = (await mcpFixedReadInputs(JSON.stringify(inputs), names, nonce))!;
  const { status, json } = await mint({
    admetos_reads: packMcpAgentReads(list), admetos_inputs: JSON.stringify(fixed), admetos_once_per_tool: "1",
  });
  expect(status).toBe(200);
  const token = json.access_token as string;
  const { apps } = await (await catalog(token, "app=" + app + "&access=1")).json() as { apps: CatalogEntry[] };
  const calls = await Promise.all(tools.map(async (name, index) => ({
    app, permit: await mcpPermit(apps[0]!, {
      params: { name, arguments: { index } },
      fixedInput: await mcpFixedReadProof(nonce, app, name, { index }),
    }),
  })));
  const writes: Statement[] = [];
  const prepare = db.prepare.bind(db);
  const spy = vi.spyOn(db, "prepare").mockImplementation(query => {
    const stmt = prepare(query);
    if (query.includes('insert into "mcpReserveAgentRead"')) vi.spyOn(stmt, "all").mockImplementation((...args: unknown[]) => {
      writes.push({ query, args: args.flat() });
      return [];
    });
    return stmt;
  });
  try {
    for (let start = 0; start < count; start += MCP_READ_GROUP_LIMIT) {
      const request = new Request(ISSUER + "/oauth2/token", {
        method: "POST", headers: {
          "content-type": "application/x-www-form-urlencoded",
          authorization: "Basic " + btoa(gateway.clientId + ":" + gateway.clientSecret),
        },
        body: new URLSearchParams({
          grant_type: TOKEN_EXCHANGE_GRANT, subject_token: token, subject_token_type: ACCESS_TOKEN_TYPE,
          resource: MCP_GROUP_GRANTS_RESOURCE, requested_token_type: MCP_GROUP_GRANTS_TYPE,
          admetos_mcp: canonicalJson({ v: 1, accessVersion: MCP_ACCESS_VERSION, nonce: crypto.randomUUID(),
            org: { id: acme.id, slug: "acme" }, calls: calls.slice(start, start + MCP_READ_GROUP_LIMIT) }),
        }),
      });
      expect((await privateRequest(request)).status).toBe(200);
    }
  } finally { spy.mockRestore(); }
  expect(writes).toHaveLength(4);
  const { query, args } = writes[0]!;
  expect(new Set(writes.map(w => w.query)).size).toBe(1);
  expect(args.length).toBeLessThan(100);
  const series = args.findIndex(a => typeof a === "string" && a.startsWith('[{"id":"aud_'));
  expect(series).toBeGreaterThan(0);
  const items = writes.flatMap(w => JSON.parse(w.args[series] as string) as Item[]);
  expect(items.map(r => r.slot)).toEqual(tools.map((_, i) => i));
  expect(items.map(r => r.detail.tool)).toEqual(tools);
  const now = Math.floor(Date.now() / 1000);
  let clock = now;
  db.function("unixepoch", () => BigInt(clock));
  const apply = db.prepare(query);
  const params = (slots: number[]) => args.map((a, j) => j === series
    ? JSON.stringify(slots.map((slot, position) => ({ ...items[slot]!, position }))) : a);
  const state = db.prepare(`select coalesce((select spent from mcpAgentReadUse),0) as spent,
    coalesce(sum(1 << (json_extract(detail,'$.agentReadNumber') - 1)),0) as audited,
    count(*) as entries from auditLog where action='token.exchanged' and actorType='agent'`);
  const observe = () => state.get() as { spent: number; audited: number; entries: number };
  const execute = (v: unknown[]) => apply.all(...v) as { id: string; slot: number }[];
  return { w, db, params, observe, execute, items, now,
    deadline: Number(args[series - 1]), setClock: (time: number) => { clock = time; } };
}

cases("checks each spent mask against every authorized subset the wire can carry", async () => {
  const { db, params, observe, execute, items } = await capture();
  const masks = 1 << count;
  const pop = Array.from({ length: masks }, (_, m) => m.toString(2).replaceAll("0", "").length);
  const groups = pop.flatMap((n, mask) => {
    if (!n || n > MCP_READ_GROUP_LIMIT) return [];
    const slots = items.flatMap(r => (mask & (1 << r.slot)) ? [r.slot] : []);
    return [{ mask, args: params(slots) }];
  });
  // One hex digit for each new bit count, indexed by (mask, group).
  // Validate the exact audit, row ids and slot set before recording it.
  const output = new Array<string>(masks);
  let grants = 0;
  function walk(slot: number, prior: number) {
    if (slot < count) {
      walk(slot + 1, prior);
      db.exec("savepoint more");
      if (execute(params([slot])).length !== 1) throw Error("Could not reach a spent state");
      walk(slot + 1, prior | (1 << slot));
      db.exec("rollback to more; release more");
      return;
    }
    let row = "";
    for (const { mask, args } of groups) {
      db.exec("savepoint apply");
      const added = execute(args);
      const current = observe();
      const union = prior | mask;
      if (current.spent !== union || current.audited !== union || current.entries !== pop[union] ||
          added.length !== pop[mask & ~prior] || new Set(added.map(r => r.id)).size !== added.length ||
          added.some(r => !(mask & ~prior & (1 << r.slot)) || items[r.slot]!.id !== r.id)) {
        throw Error("Incorrect state at " + prior + "/" + mask);
      }
      row += String(added.length);
      grants += added.length;
      db.exec("rollback to apply; release apply");
    }
    output[prior] = row;
  }
  walk(0, 0);
  expect(observe()).toEqual({ spent: 0, audited: 0, entries: 0 });
  expect(groups).toHaveLength(298);
  expect(output.join("")).toHaveLength(1_220_608);
  const digest = await mcpDigest(output.join(""));
  console.log("MCP_AGENT_SPEND " + JSON.stringify({ masks, groups: groups.length, grants, digest }));
}, 1_200_000);

cases("requires every current issuer and product decision at the atomic ticket reservation", async () => {
  const { w, db, params, observe, execute, items, now, deadline, setClock } = await capture();
  const id = w.acme.id;
  const args = params([11, 0, 5]);
  expect(deadline).toBeGreaterThan(now);
  expect(deadline).toBeLessThanOrEqual(now + 60);
  db.exec(`create temp table missing(kind text);
    create temp trigger omitEvent before insert on auditLog
      when new.action='token.exchanged' and json_extract(new.detail,'$.agentReadNumber')=6
      and exists(select 1 from missing where kind='event') begin select raise(ignore); end;
    create temp trigger omitSpend before update on mcpAgentReadUse
      when exists(select 1 from missing where kind='spend') begin select raise(ignore); end;`);
  const action = (sql: string, ...values: string[]) => {
    const stmt = db.prepare(sql);
    return () => stmt.run(...values);
  };
  const off = (kind: string, selector: string) => action(`insert into mcpBoundary
    (organizationId,selector,kind,revision,boundary,updatedAt,updatedBy)
    values (?,?,?,1,'{"version":1,"mode":"off"}',1,?)`, id, selector, kind, w.acme.owner.id);
  const install = (app: string, patch: string) =>
    action("update appInstallation set " + patch + " where organizationId=? and appId=?", id, app);
  const client = (app: string, patch: string) => action("update oauthClient set " + patch + " where softwareId=?", app);
  const axes = {
    agent: action("update agentPrincipal set status='revoked' where agentId=?", agent.id),
    slug: action("update organization set slug='changed' where id=?", id),
    client: client("govern", "disabled=1"),
    authority: install("govern", "status='removed'"),
    permission: install("govern", "scopes='[]'"),
    workspace: off("workspace", JSON.stringify(["workspace"])),
    selection: off("agent", JSON.stringify(["agent", agent.id])),
    removed: install("ledger", "status='removed'"),
    scopes: install("ledger", "scopes='[]'"),
    tools: install("ledger", "tools='[]'"),
    grant: install("ledger", "mcpGrant=null"),
    disabled: client("ledger", "disabled=1"),
    metadata: client("ledger", "metadata='{}'"),
    spend: action("insert into missing values ('spend')"),
    audit: action("insert into missing values ('event')"),
  };
  const effects = Object.values(axes);
  const history: string[] = [];
  function visit(i: number, index: number) {
    if (i < effects.length) {
      visit(i + 1, index);
      db.exec("savepoint change");
      effects[i]!();
      visit(i + 1, index | (1 << i));
      db.exec("rollback to change; release change");
      return;
    }
    for (const late of [0, 1]) {
      const n = index | (late << i);
      setClock(late ? deadline : deadline - 1);
      db.exec("savepoint submit");
      let returned: { id: string; slot: number }[] = [];
      try { returned = execute(args); }
      catch (error) {
        if (!(error instanceof Error) || !/Agent read audit unavailable|Invalid initial agent read/.test(error.message)) throw error;
      }
      const { spent, audited, entries } = observe();
      const mask = n ? 0 : (1 << 11) | (1 << 5) | 1;
      if (spent !== mask || audited !== mask || returned.length !== (n ? 0 : 3) || entries !== returned.length ||
          returned.some(r => items[r.slot]!.id !== r.id)) throw Error("Partial release at " + n);
      history[n] = String(entries);
      db.exec("rollback to submit; release submit");
    }
  }
  visit(0, 0);
  expect(history).toHaveLength(65536);
  const digest = await mcpDigest(history.join(""));
  console.log("MCP_AGENT_RELEASE " + JSON.stringify({ axes: [...Object.keys(axes), "expiry"], states: history.length, digest }));
}, 180_000);
