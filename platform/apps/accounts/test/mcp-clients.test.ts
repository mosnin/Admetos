import { expect, it, vi } from "vitest";
import { MCP_AUDIENCE, mcpDigest } from "@admetos/contracts";
import { clientEditor, commitClientChange, proposeClientChange as propose, type ClientEditor } from "../src/mcp-clients.js";
import { registration, type ClientRecord } from "../src/mcp-registration.js";
import { saveBoundary } from "../src/mcp-boundaries.js";
import { setup, org } from "./helpers.js";

it("reviews every distinct registration and keeps other workspaces and unrelated clients out", async () => {
  const { auth, sqlite } = await setupWorld();
  const { owner, id, member } = auth.workspace;
  const now = Date.now();
  const client = sqlite.prepare(`insert into oauthClient
    (id,clientId,name,redirectUris,tokenEndpointAuthMethod) values (?,?,?,?,'none')`);
  const consent = sqlite.prepare(`insert into oauthConsent (id,clientId,userId,referenceId,scopes,createdAt,updatedAt)
    values (?,?,?,?,'["context:read"]',?,?)`);
  const resource = sqlite.prepare(`insert into oauthClientResource (id,clientId,resourceId) values (?,?,?)`);
  sqlite.transaction(() => {
    for (let i = 0; i < 280; i++) {
      const code = "client-" + i.toString().padStart(3, "0");
      client.run("r" + i, code, "Reviewer " + i, JSON.stringify(["https://review.example/cb?code=" + i]));
      if (i !== 277) resource.run("r" + i, code, MCP_AUDIENCE);
      if (i === 279) continue;
      for (const who of [owner, member]) {
        consent.run("grant" + i + who.id, code, who.id, i === 278 ? "other" : id, now, now);
      }
    }
  })();
  const { db, adapter } = auth;
  const proposeClientChange = (editor: ClientEditor, form: URLSearchParams) => propose(editor, form, "test-review-secret");
  const open = async (list = "connected", after?: string) => (await clientEditor(adapter, db, owner.id, auth.sessionId, "acme", list, after))!;
  expect(await clientEditor(adapter, db, member.id, auth.sessionId, "acme")).toBeUndefined();
  expect(await clientEditor(adapter, db, owner.id, auth.sessionId, "other")).toBeUndefined();
  expect(await clientEditor(adapter, db, owner.id, auth.sessionId, "acme", "unknown")).toBeUndefined();
  expect(await clientEditor(adapter, db, owner.id, auth.sessionId, "acme", "connected", "invalid:id")).toBeUndefined();
  const traverse = async (list: string) => {
    const cards: ClientEditor["cards"] = [];
    let after: string | undefined;
    do {
      const page = await open(list, after);
      expect(page.cards.length).toBeLessThanOrEqual(12);
      cards.push(...page.cards);
      expect(cards.length).toBeLessThanOrEqual(277);
      after = page.next;
    } while (after);
    return cards;
  };
  const all = await traverse("connected");
  expect(all.map(c => c.id)).toEqual(Array.from({ length: 277 }, (_, i) => "r" + i));
  expect(all.every(c => c.current && !c.approved)).toBe(true);
  expect(JSON.stringify(all)).not.toContain("code=");
  expect((await open("connected", "r278")).cards).toEqual([]);
  const toggle = new URLSearchParams({ action: "settings", oauth: "all", keys: "on", specialists: "on", agents: "on", dpop: "on" });
  const editor = await open();
  const review = await proposeClientChange(editor, toggle);
  expect(review?.impact).toEqual({ total: 256, bearer: 256, more: true });
  expect(review?.rules.requireDpop).toBe(true);
  for (const value of ["", "true", "1", "deny"]) {
    const invalid = new URLSearchParams(toggle);
    invalid.set("dpop", value);
    expect(await proposeClientChange(editor, invalid)).toBeUndefined();
  }
  toggle.append("dpop", "on");
  expect(await proposeClientChange(editor, toggle)).toBeUndefined();
  toggle.set("dpop", "on");
  sqlite.exec("update oauthClient set dpopBoundAccessTokens=1 where id='r42'");
  const changed = await proposeClientChange(await open(), toggle);
  expect(changed?.impact).toEqual({ total: 256, bearer: 255, more: true });
  expect(changed?.confirmation).not.toBe(review?.confirmation);
  expect(await commitClientChange(db, editor, review!)).toBe("conflict");
  sqlite.exec("update oauthClient set dpopBoundAccessTokens=0 where id='r42'");
  const approved = all.slice(0, 256).map(c => c.current!.pin);
  const rule = { version: 1 as const, mode: "inherit" as const,
    clients: { approved, oauth: "approved" as const, keys: true, specialists: false, agents: true } };
  expect(await saveBoundary(db, id, member.id, { kind: "workspace" }, 0, rule)).toBe(false);
  expect(await saveBoundary(db, id, member.id, { kind: "person", userId: member.id }, 0, rule)).toBe(false);
  expect(await saveBoundary(db, id, owner.id, { kind: "workspace" }, 0, rule)).toBe(true);
  expect((await traverse("approved")).map(c => c.approved!.id)).toEqual(approved.map(p => p.id).sort());
  const first = await open();
  const last = await open("connected", "r255");
  const add = (page: ClientEditor) => new URLSearchParams({ action: "approve", ...page.cards[0]!.current!.pin });
  expect(await proposeClientChange(first, add(last))).toBeUndefined();
  expect(await proposeClientChange(last, add(last))).toBeUndefined();
  const remove = await proposeClientChange(first, new URLSearchParams({ action: "remove", ...approved[0]! }));
  expect(remove!.rules.approved).toHaveLength(255);
  // A failure in the client audit trigger must roll back the entire edit.
  sqlite.exec(`create trigger fail_client_audit before insert on auditLog when new.action = 'mcp_clients.changed'
    begin select raise(abort, 'client audit paused'); end;`);
  await expect(commitClientChange(db, first, remove!)).rejects.toThrow();
  expect((await open()).rules.approved).toHaveLength(256);
  sqlite.exec("drop trigger fail_client_audit");
  expect(await commitClientChange(db, first, remove!)).toBe("saved");
  expect(await commitClientChange(db, first, remove!)).toBe("conflict");
  const pending = await open("connected", "r255");
  const values = add(pending);
  const approve = await proposeClientChange(pending, values);
  expect(approve).toBeDefined();
  sqlite.prepare("update oauthClient set disabled = 1 where id = ?").run(pending.cards[0]!.id);
  expect(await commitClientChange(db, pending, approve!)).toBe("conflict");
  expect(await proposeClientChange(await open("connected", "r255"), values)).toBeUndefined();
  const another = await open("connected", "r256");
  const next = await proposeClientChange(another, add(another));
  sqlite.prepare("update member set role='member' where organizationId=? and userId=?").run(id, owner.id);
  expect(await commitClientChange(db, another, next!)).toBe("conflict");
  expect(await open()).toBeUndefined();
}, 30_000);

async function setupWorld() {
  const env = await setup();
  const workspace = await org(env, "acme");
  const adapter = (await env.auth.$context).adapter;
  const sessionId = (await env.auth.api.getSession({ headers: workspace.owner.headers }))!.session.id;
  return { auth: { workspace, sessionId, adapter, db: env.auth.security.db }, sqlite: env.sqlite };
}

it("restricts review to public registrations and binds all exact callbacks without displaying paths or queries", async () => {
  const values = ["https://service.example/cb?request=private", "app.example:/finish", "http://[::1]:3001/callback"];
  const row: ClientRecord = {
    clientId: "https://service.example/cimd", registrationId: "r1", discovery: "cimd", revision: 0,
    publicClient: 1, redirects: JSON.stringify(values),
  };
  const valid = await registration(row);
  expect(valid?.native).toBe(true);
  expect(valid?.origins).toEqual(["https://service.example", "app.example:", "http://[::1]:3001"]);
  expect(JSON.stringify(valid)).not.toContain("private");
  for (const redirects of [null, "not-json", "[]", "[1]", JSON.stringify(Array(11).fill(values[0])),
    ...["https://user@a.example/cb", "http://plain.example/", "https://service.example/path#part",
      "file:///test", "data:,abc", "with spaces"].map(v => JSON.stringify([v]))]) {
    expect(await registration({ ...row, redirects })).toBeUndefined();
  }
  for (const extra of [{ registrationId: null }, { revision: -1 }, { publicClient: 0 }]) {
    expect(await registration({ ...row, ...extra })).toBeUndefined();
  }
  expect((await registration({ ...row, dpop: 0 }))?.pin).toEqual(valid?.pin);
  expect((await registration({ ...row, dpop: 1 }))?.dpop).toBe(true);
  for (const extra of [{ dpop: 1 }, { registrationId: "r2" }, { revision: 1 }, { discovery: null }, { clientId: "new" },
    { redirects: JSON.stringify([values[0]]) }, { redirects: row.redirects!.replace("private", "other") }]) {
    const current = await registration({ ...row, ...extra });
    expect(current).toBeDefined();
    expect(current!.pin.binding).not.toBe(valid!.pin.binding);
  }
});

it("bounds agent impact and rolls back stale, incomplete and unrecorded rule changes", async () => {
  const { auth, sqlite } = await setupWorld();
  const { db, adapter, sessionId, workspace: { owner, id } } = auth;
  const open = async () => (await clientEditor(adapter, db, owner.id, sessionId, "acme"))!;
  const seed = sqlite.prepare(`insert into agentPrincipal (id,agentId,organizationId,name,status,appId,createdAt,updatedAt)
    values (?, ?, ?, 'Test', ?, 'govern', 1, 1)`);
  const initial = await open();
  const target = { kind: "workspace" as const };
  expect(await initial.agentImpact()).toEqual({ total: 0, more: false });
  sqlite.transaction(() => {
    for (let i = 0; i < 288; i++) seed.run("row" + i, "agent" + i, id, i < 32 ? "revoked" : "active");
  })();
  expect(await initial.agentImpact()).toEqual({ total: 256, more: false });
  seed.run("extra", "extra", id, "active");
  const form = new URLSearchParams({ action: "settings", agents: "selected", agentPolicy: "1", dpop: "on",
    keys: "on", specialists: "on", oauth: "all" });
  const review = (await propose(initial, form, "test-review-secret"))!;
  expect(review.agents).toEqual({ total: 256, more: true });
  const base = initial.saved.boundary;
  expect(await saveBoundary(db, id, owner.id, target, 0, { ...base, clients: review.rules })).toBe(false);
  const save = () => commitClientChange(db, initial, review);
  expect(await commitClientChange(db, initial, { ...review, until: 1 })).toBe("conflict");
  sqlite.exec("update agentPrincipal set status='revoked' where id='extra'");
  expect(await save()).toBe("conflict");
  sqlite.exec("update agentPrincipal set status='active' where id='extra'");
  for (const action of ["mcp_clients.changed", "mcp_permissions.changed"]) {
    sqlite.exec(`create temp trigger skip_log before insert on auditLog
      when new.action='${action}' begin select raise(ignore); end;`);
    await expect(save()).rejects.toThrow(/missing (client|safety) audit/);
    sqlite.exec("drop trigger skip_log");
    expect((await open()).saved.revision).toBe(0);
  }
  expect(await save()).toBe("saved");
  const editor = await open();
  const current = () => sqlite.prepare(`select revision, agentReadRevision from mcpBoundary
    where organizationId=? and kind='workspace'`).get(id);
  expect(current()).toEqual({ revision: 1, agentReadRevision: 1 });
  expect(await saveBoundary(db, id, owner.id, target, 1, base)).toBe(false);
  const oldWriter = (patch: string) => sqlite.prepare(`update mcpBoundary set revision=revision+1, ${patch}
    where organizationId=? and kind='workspace'`).run(id);
  expect(() => oldWriter("boundary=json_remove(boundary,'$.clients.agentReads')")).toThrow("agent edit required");
  expect(() => oldWriter("boundary=json_set(boundary,'$.clients.agentReads',null)")).toThrow("invalid agent rule");
  expect(() => oldWriter("boundary=json_set(boundary,'$.clients.agents',0)")).toThrow("invalid agent rule");
  expect(() => oldWriter("agentReadRevision=revision+1")).toThrow("unexpected agent revision");
  expect(current()).toEqual({ revision: 1, agentReadRevision: 1 });
  // Unrelated workspace edits retain the previous client marker.
  expect(await saveBoundary(db, id, owner.id, target, 1, { ...editor.saved.boundary, requireSelection: true })).toBe(true);
  expect(current()).toEqual({ revision: 2, agentReadRevision: 1 });
  form.set("agents", "on");
  form.set("dpop", "off");
  const latest = await open();
  const resume = (await propose(latest, form, "test-review-secret"))!;
  sqlite.prepare("delete from session where id=?").run(sessionId);
  expect(await commitClientChange(db, latest, resume)).toBe("conflict");
  expect(current()).toEqual({ revision: 2, agentReadRevision: 1 });
  expect(await open()).toBeUndefined();
});

it.runIf(process.env.MCP_CLIENT_WRITE === "1")("replays the three real client writes under simultaneous registration, session, policy and audit changes", async () => {
  const { auth, sqlite: db } = await setupWorld();
  const { db: store, adapter, sessionId, workspace: { owner, id } } = auth;
  db.prepare(`insert into oauthClient(id,clientId,name,redirectUris,tokenEndpointAuthMethod)
    values ('row','client','Reviewed','["https://p.example/cb"]','none')`).run();
  db.prepare("insert into oauthClientResource(id,clientId,resourceId) values ('app','client',?)").run(MCP_AUDIENCE);
  db.prepare(`insert into oauthConsent(id,clientId,userId,referenceId,scopes,createdAt,updatedAt)
    values ('consent','client',?,?,'["context:read"]',1,1)`).run(owner.id, id);
  db.prepare(`insert into agentPrincipal(id,agentId,organizationId,name,status,appId,createdAt,updatedAt)
    values ('active','agent1',?,'First','active','govern',1,1),('off','agent2',?,'Second','revoked','govern',1,1)`).run(id, id);
  const open = async () => (await clientEditor(adapter, store, owner.id, sessionId, "acme"))!;
  const pin = (await open()).cards[0]!.current!.pin;
  db.exec(`create temp table dropped(action text);
    create temp trigger skipAudit before insert on auditLog
    when exists(select 1 from dropped where action=new.action)
    begin select raise(ignore); end;`);
  const edit = (sql: string, ...values: string[]) => {
    const stmt = db.prepare(sql);
    return () => stmt.run(...values);
  };
  const common = {
    role: edit("update member set role='admin' where userId=? and organizationId=?", owner.id, id),
    verified: edit("update user set emailVerified=0 where id=?", owner.id),
    session: edit("delete from session where id=?", sessionId),
    epoch: edit(`insert into membershipVersion (organizationId,userId,version) values (?,?,1)
      on conflict(organizationId,userId) do update set version=version+1`, id, owner.id),
    slug: edit("update organization set slug='renamed' where id=?", id),
    revision: edit("update mcpBoundary set revision=revision+1 where kind='workspace'"),
    source: edit("update mcpBoundary set boundary=boundary||' ' where kind='workspace'"),
    missingReceipt: edit("insert into dropped values ('mcp_permissions.changed')"),
    missingClient: edit("insert into dropped values ('mcp_clients.changed')"),
  };
  const registrationChanges = {
    disabled: edit("update oauthClient set disabled=1 where id='row'"),
    proof: edit("update oauthClient set dpopBoundAccessTokens=1 where id='row'"),
    resource: edit("delete from oauthClientResource where id='app'"),
    consent: edit("delete from oauthConsent where id='consent'"),
  };
  const settingsChanges = {
    uncounted: edit("update agentPrincipal set status='active' where id='off'"),
    departed: edit("update agentPrincipal set status='revoked' where id='active'"),
    proof: registrationChanges.proof,
    consent: registrationChanges.consent,
  };
  const state = db.prepare(`select revision + 2*(select count(*) from auditLog where action='mcp_permissions.changed')
    + 4*(select count(*) from auditLog where action='mcp_clients.changed')
    from mcpBoundary where kind='workspace'`).pluck();
  for (const action of ["settings", "approve", "remove"] as const) {
    db.exec("savepoint scenario");
    expect(await saveBoundary(store, id, owner.id, { kind: "workspace" }, 0, {
      version: 1, mode: "inherit", clients: { oauth: "approved", approved: action === "remove" ? [pin] : [],
        keys: true, agents: true, specialists: true },
    })).toBe(true);
    const editor = await open();
    const form = new URLSearchParams(action === "settings" ? { action, oauth: "approved", keys: "on",
      specialists: "on", agentPolicy: "1", agents: "fixed", dpop: "on" } : { action, ...pin });
    const change = (await propose(editor, form, "test-review-secret"))!;
    const writes: { query: string; args: unknown[] }[] = [];
    const prepare = db.prepare.bind(db);
    const spy = vi.spyOn(db, "prepare").mockImplementation(query => {
      const stmt = prepare(query);
      if (query.includes('insert into "mcpBoundary"')) vi.spyOn(stmt, "all").mockImplementation((...args: unknown[]) => {
        writes.push({ query, args: args.flat() });
        return [];
      });
      return stmt;
    });
    try { expect(await commitClientChange(store, editor, change)).toBe("conflict"); } finally { spy.mockRestore(); }
    expect(writes).toHaveLength(1);
    const { query, args } = writes[0]!;
    const execute = db.prepare(query);
    const expiry = args.indexOf(change.until);
    expect(expiry).toBeGreaterThan(0);
    const late = args.map((v, i) => i === expiry ? 1 : v);

const axes = { ...common, ...(action === "settings" ? settingsChanges : registrationChanges) };
    const effects = Object.values(axes);
    const history: number[] = [];
    function visit(i: number, index: number) {
      if (i < effects.length) {
        visit(i + 1, index);
        db.exec("savepoint changed");
        effects[i]!();
        visit(i + 1, index | (1 << i));
        db.exec("rollback to changed; release changed");
        return;
      }
      for (const [bit, params] of [args, late].entries()) {
        db.exec("savepoint save");
        const before = Number(state.get());
        let rows = 0;
        try { rows = execute.all(...params).length; }
        catch (error) {
          if (!(error instanceof Error) || !/missing (client|safety) audit/.test(error.message)) throw error;
        }
        history[index | (bit << i)] = Number(state.get()) - before + 8 * rows;
        db.exec("rollback to save; release save");
      }
    }
    visit(0, 0);
    expect(history).toHaveLength(16_384);
    // Settings compare only the counts shown in the review. A balanced
    // swap has no effect. Removal needs no live registration at all.
    const allowed = action === "remove" ? Array.from({ length: 16 }, (_, i) => i << 9)
      : action === "settings" ? [0, 3 << 9] : [0];
    expect(history.flatMap((v, i) => v ? [[i, v]] : [])).toEqual(allowed.map(i => [i, 15]));
    const digest = await mcpDigest(history.map(v => v.toString(16)).join(""));
    console.log("MCP_CLIENT_WRITE " + JSON.stringify({ action, axes: [...Object.keys(axes), "expiry"], cases: history.length, digest }));
    db.exec("rollback to scenario; release scenario");
  }
}, 120_000);
