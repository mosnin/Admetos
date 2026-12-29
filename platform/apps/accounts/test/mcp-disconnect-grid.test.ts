import { expect, it, vi } from "vitest";
import { disconnectReview } from "../src/mcp-disconnect.js";
import { freshReads } from "./mcp-consent-fixture.js";

const full = process.env.MCP_DISCONNECT_GRID === "1";

it("replays the actual disconnect statement across identity changes and lost writes", async () => {
  const w = await freshReads(true);
  const { acme: { id: org, owner }, env: { sqlite: db, auth } } = w;
  const { preview, finish } = await w.begin();
  const { fields } = await preview({ oncePerTool: "yes", readInputs: '{"agenda_read_note":{}}', stay: "yes" });
  const grant = await finish(await w.send(fields));
  expect(grant.refresh).toBeTruthy();
  await (await w.open()).approve("context:read", "offline_access");
  const id = db.prepare("select consentId from mcpReadApproval where tickets is not null").pluck().get() as string;
  const who = { userId: owner.id, sessionId: (await auth.api.getSession({ headers: owner.headers }))!.session.id };
  const open = (proof?: string) => disconnectReview(auth.security.db, who, "acme", "client:" + id, "review-secret-fixture", proof);
  const initial = (await open())!, confirmed = (await open(initial.proof))!;
  expect(confirmed.entry.task).toBe(true);
  const writes: { query: string; args: unknown[] }[] = [];
  const prepare = db.prepare.bind(db);
  const spy = vi.spyOn(db, "prepare").mockImplementation(query => {
    const stmt = prepare(query);
    if (query.includes('insert into "mcpDisconnect"')) vi.spyOn(stmt, "all").mockImplementation((...args: unknown[]) => {
      writes.push({ query, args: args.flat() });
      return [];
    });
    return stmt;
  });
  try { expect(await confirmed.commit()).toBe(false); } finally { spy.mockRestore(); }
  expect(writes).toHaveLength(1);
  const { query, args } = writes[0]!;
  const apply = db.prepare(query);
  const deadline = args.indexOf(confirmed.deadline);
  expect(deadline).toBeGreaterThan(0);
  const stale = args.map((a, i) => i === deadline ? 1 : a);
  // Add an opaque access token without a parent refresh record, so the
  // direct deletion must also succeed independently of cascade behavior.
  db.prepare(`insert into oauthAccessToken(id,token,userId,clientId,referenceId,expiresAt,createdAt,scopes)
    values('opaque','opaque-fixture',?,?,?,9000000000000,1,'[]')`).run(owner.id, w.client_id, org);
  db.exec("create temp table missing(kind text primary key)");
  for (const table of ["oauthRefreshToken", "oauthAccessToken", "oauthConsent", "verification", "mcpReadApproval"]) {
    db.exec(`create temp trigger skip_${table} before delete on ${table}
      when exists(select 1 from missing where kind='${table}') begin select raise(ignore); end;`);
  }
  db.exec(`create temp trigger skipAudit before insert on auditLog
    when new.action='mcp_consent.disconnected' and exists(select 1 from missing where kind='audit')
    begin select raise(ignore); end;`);
  const edit = (query: string, ...values: string[]) => {
    const statement = db.prepare(query);
    return () => statement.run(...values);
  };
  const skip = (table: string) => edit("insert into missing values(?)", table);
  const effects = {
    session: edit("update session set expiresAt=0 where id=?", who.sessionId),
    member: edit("delete from member where organizationId=? and userId=?", org, owner.id),
    verified: edit("update user set emailVerified=0 where id=?", owner.id),
    version: edit(`insert into membershipVersion(organizationId,userId,version) values(?,?,1)
      on conflict(organizationId,userId) do update set version=version+1`, org, owner.id),
    workspace: edit("update organization set name='Elsewhere' where id=?", org),
    name: edit("update oauthClient set name='Renamed' where clientId=?", w.client_id),
    registration: edit(`update oauthClient set redirectUris='["https://cb.example/new"]' where clientId=?`, w.client_id),
    consent: edit("update oauthConsent set mcpRevision=mcpRevision+1 where id=?", id),
    audit: skip("audit"),
    code: skip("verification"),
    access: skip("oauthAccessToken"),
    refresh: skip("oauthRefreshToken"),
    remove: skip("oauthConsent"),
    approval: skip("mcpReadApproval"),
    unrelatedLimit: edit(`insert into mcpBoundary(organizationId,selector,kind,revision,boundary,updatedAt,updatedBy)
      values(?,'["workspace"]','workspace',1,'{"mode":"off","version":1}',1,?)`, org, owner.id),
  };
  const snapshot = db.prepare(`select
    (select count(*) from oauthConsent) as consents,
    (select count(*) from mcpReadApproval) as approvals,
    (select count(*) from mcpOAuthGrant) as grants,
    (select count(*) from oauthRefreshToken) as refreshes,
    (select count(*) from oauthAccessToken) as opaque,
    (select count(*) from verification where identifier in (select codeHash from mcpOAuthGrant)) as codes,
    (select count(*) from auditLog where action='mcp_consent.disconnected') as audits`);
  const before = snapshot.get() as Record<string, number>;
  for (const property of ["consents", "grants", "approvals", "refreshes", "opaque", "codes"]) expect(before[property]).toBeGreaterThan(0);
  const beforeText = JSON.stringify(before);
  const successText = JSON.stringify({ consents: 0, approvals: 0, grants: 0, refreshes: 0, opaque: 0, codes: 0, audits: 1 });
  const actions = Object.values(effects);
  const axes = [...Object.keys(effects), "deadline"];
  const passed: number[] = [];
  let tested = 0;
  function visit(pos: number, mask: number) {
    if (pos < actions.length) {
      visit(pos + 1, mask);
      if (!full && mask !== 0) return;
      db.exec("savepoint change");
      actions[pos]!();
      visit(pos + 1, mask | 1 << pos);
      db.exec("rollback to change; release change");
      return;
    }
    for (const [late, params] of [args, stale].entries()) {
      db.exec("savepoint replay");
      let rows = 0;
      try { rows = apply.all(...params).length; }
      catch (e) {
        if (!(e instanceof Error) || !/MCP disconnect unavailable|Missing disconnect audit|Authorization code still present|Incomplete MCP disconnect/.test(e.message)) throw e;
      }
      const index = mask | late << pos;
      const success = index === 0 || index === 1 << axes.indexOf("unrelatedLimit");
      if (rows !== +success || JSON.stringify(snapshot.get()) !== (success ? successText : beforeText))
        throw Error("Inconsistent disconnect result in case " + index);
      if (rows) passed.push(index);
      db.exec("rollback to replay; release replay");
      tested++;
    }
  }
  visit(0, 0);
  expect(tested).toBe(full ? 65536 : 32);
  expect(passed).toEqual([0, 16384]);
  expect(snapshot.get()).toEqual(before);
  if (full) console.log("MCP_DISCONNECT " + JSON.stringify({ axes, tested, passed }));
  db.close();
}, 180_000);
