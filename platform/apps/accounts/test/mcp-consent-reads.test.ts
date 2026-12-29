import { describe, expect, it, vi } from "vitest";
import { decodeJwt } from "jose";
import { saveBoundary } from "../src/mcp-boundaries.js";
import { exportAccount } from "../src/rights.js";
import { MCP_AUDIENCE } from "@admetos/contracts";
import { ISSUER } from "./helpers.js";
import { exactReads, freshReads, readsPath } from "./mcp-consent-fixture.js";

describe("first OAuth read selection", () => {
  it.each(["callback", "proof", "disable"])("retires the first review after a %s change, including change back", async change => {
    const w = await freshReads();
    const { preview, finish } = await w.begin();
    const first = await finish(await w.send((await preview({ stay: "yes" })).fields));
    const db = w.env.sqlite;
    const field = change === "proof" ? "dpopBoundAccessTokens" : change === "disable" ? "disabled" : "redirectUris";
    const earlier = db.prepare(`select ${field} from oauthClient where clientId=?`).pluck().get(w.client_id);
    const modify = db.prepare(`update oauthClient set ${field}=? where clientId=?`);
    modify.run(change === "callback" ? '["https://other.example/callback"]' : 1, w.client_id);
    modify.run(earlier, w.client_id);
    expect((await w.catalog(first.access!)).ok).toBe(false);
    expect((await w.refresh(first.refresh!)).status).toBe(400);
  });

  it("shows the applicable limit, exports only this person's review and removes it with consent", async () => {
    const w = await freshReads();
    const { env, acme } = w;
    const db = env.sqlite;
    const { preview, finish } = await w.begin();
    const { fields } = await preview({ stay: "yes" });
    const first = await finish(await w.send(fields));
    const id = db.prepare("select id from oauthConsent where clientId=?").pluck().get(w.client_id) as string;
    const saved = w.selected()[0]!;
    const marker = JSON.parse(saved.receipt);
    const subject = { kind: "client" as const, userId: acme.owner.id, clientId: w.client_id };
    expect(await saveBoundary(env.auth.security.db, acme.id, acme.owner.id, subject, 1, { version: 1, mode: "inherit" })).toBe(true);
    const current = async () => {
      const res = await w.browser.fetch("/mcp-permissions/current?org=acme&target=client:" + id);
      expect(res.status).toBe(200);
      return res.text();
    };
    const html = await current();
    expect(html).toContain("First read deadline");
    expect(html).toContain("agenda_read_note");
    expect(html).not.toContain("private_note");
    const exported = async (actor = acme.owner.id) => {
      const data = await exportAccount((await env.auth.$context).adapter, env.auth.security, actor);
      return data!.mcpFirstReadApprovals;
    };
    const snapshot = await exported();
    expect(snapshot).toEqual([{ organizationId: acme.id, clientId: w.client_id, approvedAt: expect.any(Number),
      boundary: JSON.parse(saved.boundary), appliesToNewSignIns: true, digest: marker.digest }]);
    for (const secret of [marker.nonce, id, first.refresh, first.access, decodeJwt(first.access!).mcpGrant]) {
      expect(JSON.stringify(snapshot)).not.toContain(secret);
    }
    expect(await exported(acme.member.id)).toEqual([]);
    const next = await w.open("openid offline_access context:read");
    const ordinary = next.fields(["offline_access", "context:read"]);
    ordinary.set("useCurrent", "yes");
    const second = await (await next.accept(ordinary))();
    expect(await exported()).toEqual([{ ...snapshot[0], appliesToNewSignIns: false }]);
    expect(await current()).toContain("agenda_private_note");
    expect(await w.tools(first.access!)).toEqual(["read_note"]);
    expect(await w.tools(second.access!)).toEqual(["private_note", "read_note"]);
    const reset = db.prepare("select detail from auditLog where action='mcp_consent.changed'").pluck().all();
    expect(reset).toEqual(['{"futureSignIns":"current"}']);
    for (const change of [
      "delete from mcpReadApproval", "update mcpReadApproval set boundary='{}'",
      "insert or replace into mcpReadApproval select * from mcpReadApproval", "update oauthConsent set mcpReadMode=1",
    ]) expect(() => db.exec(change)).toThrow();
    const revoke = () => w.browser.fetch("/oauth2/delete-consent", {
      method: "POST", headers: { origin: ISSUER, "content-type": "application/json" }, body: JSON.stringify({ id }),
    });
    expect((await revoke()).status).toBe(200);
    expect(db.prepare("select * from mcpReadApproval").all()).toEqual([]);
    expect(db.prepare("select * from mcpOAuthGrant where consentId=?").all(id)).toEqual([]);
    expect(await exported()).toEqual([]);
    for (const token of [first, second]) {
      expect((await w.catalog(token.access!)).ok).toBe(false);
      expect((await w.refresh(token.refresh!)).status).toBe(400);
    }
  });

  it("withholds the callback if a concurrent reset changed how the provider bound the code", async () => {
    const w = await freshReads();
    const { preview } = await w.begin();
    const { fields } = await preview();
    w.env.sqlite.exec(`create trigger reset before insert on verification
      when case when json_valid(new.value) then json_extract(new.value,'$.type')='authorization_code' else 0 end
      begin update oauthConsent set mcpReadMode=2 where mcpReadMode=1; end`);
    const result = await w.send(fields);
    expect(result.headers.get("location")).toBeNull();
    expect(result.status).toBe(400);
    expect(await result.text()).not.toContain("code=");
    expect(w.stored()).toHaveLength(1);
    expect(w.selected()).toHaveLength(1);
    expect(w.env.sqlite.prepare("select id from mcpOAuthGrant").pluck().all()).toEqual([expect.stringMatching(/^[a-f0-9]{32}$/)]);
  });

  it("fails closed on incomplete or inconsistent approval storage without masking a later ordinary grant", async () => {
    const w = await freshReads();
    const { preview, finish } = await w.begin();
    const first = await finish(await w.send((await preview()).fields));
    const next = await w.open("openid context:read");
    const fields = next.fields(["context:read"]);
    fields.set("useCurrent", "yes");
    const db = w.env.sqlite;
    db.exec(`create trigger skip_reset before insert on auditLog
      when new.action='mcp_consent.changed' begin select raise(ignore); end`);
    const fail = await next.submit(fields);
    expect(fail.status).toBe(400);
    expect(fail.headers.get("location")).toBeNull();
    expect(db.prepare("select mcpReadMode,mcpRevision from oauthConsent where clientId=?").get(w.client_id))
      .toEqual({ mcpReadMode: 1, mcpRevision: 0 });
    db.exec("drop trigger skip_reset");
    const second = await (await next.accept(fields))();
    for (const fault of [
      "delete from mcpReadApproval",
      "update mcpReadApproval set at=at+1",
      "update mcpReadApproval set registrationRevision=registrationRevision+1",
      "update mcpReadApproval set clientRow='unrelated'",
      "update mcpReadApproval set boundary=json_set(boundary,'$.expiresAt',unixepoch()+123456)",
      "update mcpReadApproval set boundary=json_set(boundary,'$.apps[0].tools[0]','private_note')",
      "update mcpReadApproval set receipt='{}'",
    ]) {
      db.exec("savepoint restore");
      try {
        // Model a broken database restore in a disposable in-memory copy.
        db.exec("drop trigger mcpReadApproval_immutable; drop trigger mcpReadApproval_retained");
        db.exec(fault);
        expect((await w.catalog(first.access!)).ok).toBe(false);
        expect(await w.tools(second.access!)).toEqual(["read_note"]);
      } finally { db.exec("rollback to restore; release restore"); }
      expect(await w.tools(first.access!)).toEqual(["read_note"]);
    }
  });

  it("does not transfer an edited selection to earlier tokens, codes, refreshes or silent authorizations", async () => {
    const w = await freshReads();
    const { preview, finish } = await w.begin();
    const { fields } = await preview({ stay: "yes" });
    const first = await finish(await w.send(fields));
    const target = { kind: "client" as const, userId: w.acme.owner.id, clientId: w.client_id };
    const save = (n: number, mode: "inherit" | "off") => saveBoundary(
      w.env.auth.security.db, w.acme.id, w.acme.owner.id, target, n, { version: 1, mode });
    const scopes = "openid offline_access context:read";
    const pending = await w.silent(scopes);
    const oldTab = await w.open(scopes);
    const prior = oldTab.fields(["offline_access", "context:read"]);
    prior.set("useCurrent", "yes");
    expect(await save(1, "inherit")).toBe(true);
    expect(await w.tools(first.access!)).toEqual(["read_note"]);
    expect((await oldTab.submit(prior)).status).toBe(400);
    const restricted = await (await w.silent(scopes))();
    expect(await w.tools(restricted.access!)).toEqual(["read_note"]);
    const repeat = await w.open(scopes);
    expect(repeat.html).toContain('name="useCurrent" value="yes"');
    expect(repeat.html).not.toContain('name="useCurrent" value="yes" checked');
    const same = await (await repeat.approve("offline_access", "context:read"))();
    const unlock = await w.open(scopes);
    const proposed = unlock.fields(["offline_access", "context:read"]);
    proposed.set("useCurrent", "yes");
    const invalid = new URLSearchParams(proposed);
    invalid.append("useCurrent", "yes");
    expect((await unlock.submit(invalid)).status).toBe(400);
    invalid.set("useCurrent", "true");
    expect((await unlock.submit(invalid)).status).toBe(400);
    const current = await (await unlock.accept(proposed))();
    const ordinary = await (await w.silent(scopes))();
    expect((await w.open(scopes)).html).not.toContain('name="useCurrent"');
    const limited = [first, restricted, same, await pending(), await w.refresh(first.refresh!)];
    for (const token of limited) {
      expect(token.status).toBe(200);
      expect(decodeJwt(token.access!).mcpGrant).toMatch(/^r1_[0-9a-f]{32}$/);
      expect(await w.tools(token.access!)).toEqual(["read_note"]);
    }
    for (const token of [current, ordinary]) {
      expect(decodeJwt(token.access!).mcpGrant).toMatch(/^[0-9a-f]{32}$/);
      expect(await w.tools(token.access!)).toEqual(["private_note", "read_note"]);
    }
    expect(await save(2, "off")).toBe(true);
    for (const token of [...limited, current, ordinary]) expect(await w.tools(token.access!)).toEqual([]);
    expect(await save(3, "inherit")).toBe(true);
    const deadline = Math.floor(Number(fields.get("start")) / 1000) + 900;
    const now = vi.spyOn(Date, "now").mockReturnValue(deadline * 1000);
    try { for (const token of limited) expect(await w.tools(token.access!)).toEqual([]); }
    finally { now.mockRestore(); }
  });

  it.each([false, true])("replays the provider's statement across 32,768 changes after confirmation, tickets %s", async tickets => {
    const w = await freshReads();
    const { sqlite: db } = w.env;
    const { id: user } = w.acme.owner;
    const org = w.acme.id;
    const client = w.client_id;
    const team = "tem_" + "b".repeat(26);
    db.prepare("insert into orgTeam(id,organizationId,name,createdAt,updatedAt) values (?,?,?,1,1)").run(team, org, "Test");
    expect(await saveBoundary(w.env.auth.security.db, org, user, { kind: "workspace" }, 0,
      { version: 1, mode: "inherit" })).toBe(true);
    const { preview } = await w.begin();
    const { fields } = await preview(tickets ? { oncePerTool: "yes", readInputs: '{"agenda_read_note":{}}' } : {});
    // Capture the SQL and bindings *after* the provider has validated
    // this request. An empty result must leave the caller without a code.
    const attempts: { query: string; args: unknown[] }[] = [];
    const actual = db.prepare.bind(db);
    const spy = vi.spyOn(db, "prepare").mockImplementation(query => {
      const stmt = actual(query);
      if (query.includes(tickets ? 'insert into "mcpApproveTickets"' : 'insert into "mcpApproveReads"')) {
        vi.spyOn(stmt, "all").mockImplementation((...args: unknown[]) => {
          attempts.push({ query, args });
          return [];
        });
      }
      return stmt;
    });
    try {
      const response = await w.send(fields);
      expect(response.status).toBe(400);
      expect(response.headers.get("location")).toBeNull();
      expect(attempts).toHaveLength(1);
    } finally { spy.mockRestore(); }
    const { query, args } = attempts[0]!;
    expect([w.stored(), w.events(), w.selected()]).toEqual([[], [], []]);
    db.exec(`create temp table dropped(action text primary key);
      create temp trigger skipApproval before insert on mcpReadApproval
      when exists (select 1 from dropped where action='approval')
      begin select raise(ignore); end;
      create temp trigger skip before insert on auditLog
      when new.target in ('client','consent') and new.action in (select action from dropped)
      begin select raise(ignore); end;`);
    const run = (q: string, ...values: string[]) => {
      const stmt = db.prepare(q);
      return () => stmt.run(...values);
    };
    const changes = {
      role: run("update member set role='member' where userId=? and organizationId=?", user, org),
      version: run(`insert into membershipVersion (organizationId,userId,version) values (?,?,1)
        on conflict(organizationId,userId) do update set version=version+1`, org, user),
      verification: run("update user set emailVerified=0 where id=?", user),
      team: run("insert into orgTeamMember(teamId,organizationId,userId,createdAt) values (?,?,?,1)", team, org, user),
      ambiguous: run("insert into member(id,userId,organizationId,role,createdAt) values ('other',?,?,'owner',1)", user, org),
      workspace: run("update organization set name='Rename' where id=?", org),
      session: run("update session set expiresAt=1 where userId=?", user),
      proof: run("update oauthClient set dpopBoundAccessTokens=1 where clientId=?", client),
      registration: run("update oauthClient set mcpRevision=mcpRevision+1 where clientId=?", client),
      parent: run("update mcpBoundary set revision=revision+1 where organizationId=? and kind='workspace'", org),
      selection: run(`insert into mcpBoundary(organizationId,selector,kind,userId,revision,boundary,updatedAt,updatedBy)
        values (?,json_array('client',?,?),'client',?,1,'{"version":1,"mode":"off"}',1,?)`, org, user, client, user, user),
      consent: run(`insert into oauthConsent(id,clientId,userId,referenceId,resources,scopes,createdAt,updatedAt)
        values ('other',?,?,?,?,'["openid"]',1,1)`, client, user, org, JSON.stringify([MCP_AUDIENCE])),
      selectionAudit: run("insert into dropped values ('mcp_permissions.changed')"),
      consentAudit: run("insert into dropped values ('mcp_consent.granted')"),
      approval: run("insert into dropped values ('approval')"),
    };
    const statement = db.prepare(query);
    const state = db.prepare(`select
      (select count(*) from mcpBoundary where kind='client') +
      (select count(*) from oauthConsent)*2 +
      (select count(*) from auditLog where target='${tickets ? "consent" : "client"}' and action='mcp_permissions.changed')*4 +
      (select count(*) from auditLog where target='client' and action='mcp_consent.granted')*8 +
      (select count(*) from mcpReadApproval)*16 +
      (select count(tickets) from mcpReadApproval)*64`).pluck();
    const alter = Object.values(changes);
    const steps = new Array<number>(1 << alter.length);
    const replay = (i: number, bits: number) => {
      if (i < alter.length) {
        replay(i + 1, bits);
        db.exec("savepoint change");
        alter[i]!();
        replay(i + 1, bits | (1 << i));
        db.exec("rollback to change; release change");
        return;
      }
      db.exec("savepoint attempt");
      const before = Number(state.get());
      let rows = 0;
      try { rows = statement.all(...args).length; }
      catch (error) {
        if (!(error instanceof Error) || !/Missing (MCP (selection audit|consent or audit)|first read approval|OAuth ticket audit)/.test(error.message)) throw error;
      }
      steps[bits] = Number(state.get()) - before + 32 * rows;
      db.exec("rollback to attempt; release attempt");
    };
    replay(0, 0);
    expect(steps.length).toBe(32_768);
    expect(steps[0]).toBe(tickets ? 126 : 63);
    expect(steps.slice(1).every(n => n === 0)).toBe(true);
    expect([w.stored(), w.events(), w.selected()]).toEqual([[], [], []]);
    if (process.env.MCP_EVIDENCE === "1") console.log((tickets ? "MCP_TASK_CONSENT " : "MCP_READ_CONSENT ") + JSON.stringify({
      axes: Object.keys(changes), observations: steps.map(n => n.toString(16).padStart(2, "0")).join(""),
    }));
  }, 30_000);

  it("binds the review to both the membership and parent revision even after an identical edit", async () => {
    const w = await freshReads();
    const save = (n: number) => saveBoundary(w.env.auth.security.db, w.acme.id, w.acme.owner.id,
      { kind: "workspace" }, n, { version: 1, mode: "inherit" });
    for (const rev of [0, 1]) {
      const { preview, form } = await w.begin();
      const { fields } = await preview();
      expect(await save(rev)).toBe(true);
      expect((await w.send(fields)).status).toBe(400);
      // Reopen the consent page even to preview again. A workspace
      // edit may have removed the first-read option altogether.
      expect((await w.send(form("preview", { readList: exactReads, minutes: "15" }))).status).toBe(400);
    }
    const { fields } = await (await w.begin()).preview();
    w.env.sqlite.prepare(`insert into membershipVersion (organizationId,userId,version) values (?,?,1)
      on conflict(organizationId,userId) do update set version=version+1`).run(w.acme.id, w.acme.owner.id);
    expect((await w.send(fields)).status).toBe(400);
    expect([w.stored(), w.events(), w.selected()]).toEqual([[], [], []]);
  });

  it.each(["selection", "consent", "selection audit", "consent audit", "approval"])(
    "rolls back both records on an ignored or failed %s insert", async fault => {
      const w = await freshReads();
      const db = w.env.sqlite;
      const dest = fault.includes("audit") ? `auditLog when new.target='client' and new.action='${
        fault === "selection audit" ? "mcp_permissions.changed" : "mcp_consent.granted"}'` :
        fault === "consent" ? "oauthConsent" : fault === "approval" ? "mcpReadApproval" : "mcpBoundary";
      const { preview, finish } = await w.begin();
      const { fields } = await preview();
      for (const action of ["ignore", "abort,'Synthetic insert failure'"]) {
        db.exec(`create trigger fault before insert on ${dest} begin select raise(${action}); end`);
        const response = await w.send(fields);
        expect(response.status).toBe(400);
        expect(response.headers.get("location")).toBeNull();
        expect(await response.text()).not.toContain("Synthetic");
        db.exec("drop trigger fault");
        expect([w.stored(), w.events(), w.selected()]).toEqual([[], [], []]);
        expect(db.prepare("select * from mcpReadApproval").all()).toEqual([]);
      }
      const token = await finish(await w.send(fields));
      expect(await w.tools(token.access!)).toEqual(["read_note"]);
    },
  );

  it("requires an explicit, current, signed opt-in to a complete eligible proposal and never grants on failure", async () => {
    const w = await freshReads();
    const { form, pending, preview } = await w.begin("openid context:read");
    const request = form("preview", { minutes: "15", readList: exactReads });
    expect((await w.send(form(), "https://other.example.org")).status).toBe(403);
    expect((await w.send(form(), ISSUER, readsPath + "?anything")).status).toBe(400);
    expect((await w.send(form(), ISSUER, readsPath, "application/json")).status).toBe(400);
    expect(await (await w.send(form())).text()).not.toContain('name="stay"');
    for (const change of [
      { stay: "yes" }, { step: "approve" }, { choice: "agenda_read_note context:read" },
      { choice: "agenda_read_note context:read\nagenda_private_note context:read", readList: "" },
      { permission: "context:write" }, { after: "agenda" }, { minutes: "0" }, { minutes: "60.0" },
      { readList: "" }, { readList: exactReads.replace("person", "agent") },
      { readList: exactReads.replace("read_note", "write_note") }, { readList: exactReads.replace("context:read", "events:read") },
      { readList: exactReads.replace("agenda_read_note", "other_read_note") }, { readList: exactReads + "agenda_read_note context:read" },
    ]) {
      const test = new URLSearchParams(request);
      for (const [k, v] of Object.entries(change)) test.set(k, v);
      expect((await w.send(test)).status).toBe(400);
    }
    const { fields } = await preview();
    for (const candidate of [form(), request, fields]) for (const k of new Set(candidate.keys())) {
      const repeated = new URLSearchParams(candidate), missing = new URLSearchParams(candidate);
      repeated.append(k, candidate.get(k)!);
      missing.delete(k);
      for (const bad of [missing, repeated]) expect((await w.send(bad)).status).toBe(400);
    }
    for (const change of [
      { stay: "yes" }, { confirm: "no" }, { minutes: "60" }, { step: "preview" }, { readReview: "old" },
      { start: String(Number(fields.get("start")) - 1) }, { readList: exactReads.replace("read_note", "private_note") },
      { choice: "agenda_read_note context:read" }, { oauth_query: "foo=bar" }, { mcp_review: "invalid" },
      { permission: "context:read" }, { accept: "true" }, { scope: "context:read" }, { graph: "1" },
    ]) {
      const bad = new URLSearchParams(fields);
      for (const [k, v] of Object.entries(change)) bad.set(k, v);
      expect((await w.send(bad)).status).toBe(400);
    }
    const alternate = new URLSearchParams(fields);
    alternate.set("accept", "true");
    expect((await pending.submit(alternate)).status).toBe(400);
    const other = await w.begin("openid context:write");
    expect(other.pending.html).not.toContain("Choose specific reads");
    expect((await w.send(other.form("preview", { minutes: "60", readList: exactReads }))).status).toBe(400);
    const future = vi.spyOn(Date, "now").mockReturnValue(Number(fields.get("start")) + 300_000);
    try { expect((await w.send(fields)).status).toBe(400); } finally { future.mockRestore(); }
    expect([w.stored(), w.events(), w.selected()]).toEqual([[], [], []]);
    expect((await pending.submit(pending.fields([], "false"))).status).toBe(303);
    expect([w.stored(), w.events(), w.selected()]).toEqual([[], [], []]);
  });

  it("keeps both stale consent paths out of an existing registration and both audit records in order", async () => {
    const w = await freshReads();
    const [a, b] = await Promise.all([w.begin(), w.begin()]);
    const first = await a.preview(), second = await b.preview();
    const swapped = new URLSearchParams(first.fields);
    swapped.set("readReview", second.fields.get("readReview")!);
    expect((await w.send(swapped)).status).toBe(400);
    const res = await Promise.all([w.send(first.fields), w.send(second.fields)]);
    expect(res.map(r => r.status).sort()).toEqual([303, 400]);
    const winner = res[0]!.status === 303 ? a : b;
    const token = await winner.finish(res.find(r => r.status === 303)!);
    expect(await w.tools(token.access!)).toEqual(["read_note"]);
    expect(w.stored()).toHaveLength(1);
    expect(w.selected()).toHaveLength(1);
    expect(w.events()).toHaveLength(2);
  });

  it("allows requested refresh separately and bounds the selection by the earlier parent expiry", async () => {
    const w = await freshReads();
    const expiresAt = Math.floor(Date.now() / 1000) + 120;
    const parent = { kind: "person" as const, userId: w.acme.owner.id };
    const save = (n: number, expires?: number) => saveBoundary(w.env.auth.security.db, w.acme.id, w.acme.owner.id, parent, n,
      { version: 1, mode: "inherit", ...(expires ? { expiresAt: expires } : {}) });
    expect(await save(0, expiresAt)).toBe(true);
    const { preview, finish } = await w.begin();
    const { fields, html } = await preview({ stay: "yes" });
    expect(html).toContain("Refresh allowed");
    const switched = new URLSearchParams(fields);
    switched.delete("stay");
    expect((await w.send(switched)).status).toBe(400);
    const first = await finish(await w.send(fields));
    expect(first.refresh).toBeTruthy();
    expect(decodeJwt(first.access!).scope).toBe("openid offline_access context:read");
    expect(await save(1)).toBe(true);
    const later = await w.refresh(first.refresh!);
    expect(later.status).toBe(200);
    expect(later.refresh).toBeTruthy();
    expect(await w.tools(later.access!)).toEqual(["read_note"]);
    expect(JSON.parse(w.selected()[0]!.boundary).expiresAt).toBe(expiresAt);
    const now = vi.spyOn(Date, "now").mockReturnValue((expiresAt + 1) * 1000);
    try { expect(await w.tools(later.access!)).toEqual([]); } finally { now.mockRestore(); }
    // Reusing an authorization code retires its refresh family. Check
    // rotation before that independent provider rejection.
    expect((await first.replay()).status).toBe(400);
    expect((await w.refresh(later.refresh!)).status).toBe(400);
  });

  it("starts with only one tool even when registration, installation and user allow its sibling", async () => {
    const w = await freshReads();
    const { auth } = w.env;
    expect(await saveBoundary(auth.security.db, w.acme.id, w.acme.owner.id, { kind: "workspace" }, 0,
      { version: 1, mode: "inherit", requireSelection: true })).toBe(true);
    const { pending, form, preview, finish } = await w.begin();
    expect(pending.html).toContain("Choose specific reads");
    const menu = await w.send(form());
    expect(menu.status).toBe(200);
    const text = await menu.text();
    expect(text).toContain('name="choice" value="agenda_read_note context:read"');
    expect(text).toContain('name="choice" value="agenda_private_note context:read"');
    expect(text).not.toContain("write_note");
    expect(text).toContain('name="stay" value="yes"');
    expect(text).not.toContain('value="yes" checked');
    const { fields, html } = await preview({ readList: "", choice: "agenda_read_note context:read" });
    expect(html).toContain("Refresh off");
    expect([w.stored(), w.events(), w.selected()]).toEqual([[], [], []]);
    const token = await finish(await w.send(fields));
    expect(token.refresh).toBeUndefined();
    expect((await token.replay()).status).toBe(400);
    expect(decodeJwt(token.access!).scope).toBe("openid context:read");
    expect(await w.tools(token.access!)).toEqual(["read_note"]);
    expect(w.events().map(e => e.action)).toEqual(["mcp_permissions.changed", "mcp_consent.granted"]);
    expect(JSON.stringify(w.events())).not.toMatch(/context:read|read_note|private_note|reviewed|acme|client_id|oauth_query/);
    const [entry] = w.selected();
    expect(entry!.revision).toBe(1);
    expect(JSON.parse(entry!.boundary)).toMatchObject({
      mode: "custom", graph: false, expiresAt: Math.floor(Number(fields.get("start")) / 1000) + 900,
      apps: [{ app: "agenda", tools: ["read_note"], scopes: ["context:read"] }],
    });
    expect(JSON.parse(w.events()[0]!.detail).receipt).toBe(JSON.parse(entry!.receipt).digest);
    expect((await w.send(fields)).status).toBe(400);
    expect((await pending.submit(pending.fields(["context:write"]))).status).toBe(400);
    const again = await w.open("openid context:read context:write");
    expect(again.html).not.toContain("Choose specific reads");
    expect((await again.submit(again.fields(["context:read", "context:write"]))).status).toBe(400);
    const later = await (await again.approve("context:read"))();
    expect(await w.tools(later.access!)).toEqual(["read_note"]);
    expect(w.selected()).toEqual([entry]);
  });
});

it("removes ticketed product reads from OAuth choices, pasted lists and live discovery", async () => {
  const w = await freshReads(true);
  const { form, preview, finish } = await w.begin();
  const menu = await (await w.send(form())).text();
  expect(menu).not.toContain("ticketed_");
  expect(menu).toContain("agenda_read_note");
  for (const index of [0, 1]) {
    const readList = exactReads.replace("read_note", "ticketed_" + index);
    expect((await w.send(form("preview", { minutes: "60", readList }))).status).toBe(400);
  }
  expect(w.events()).toEqual([]);
  const ordinary = await finish(await w.send((await preview()).fields));
  expect(await w.tools(ordinary.access!)).toEqual(["read_note"]);
});
