import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { decodeJwt } from "jose";
import {
  ACCESS_TOKEN_TYPE, McpOAuthTicketReceipt, TOKEN_EXCHANGE_GRANT, McpFixedReadInputs, mcpFixedReadProof,
  mcpGrantKind, mcpGrantTicketNonce, mcpPermit, type McpDestinationGrant,
} from "@admetos/contracts";
import { ISSUER, appAudience, manifest, register, tokenRequest } from "./helpers.js";
import { permissionConnections } from "../src/mcp-connections.js";
import { resolveAuthority } from "../src/mcp.js";
import { saveBoundary } from "../src/mcp-boundaries.js";
import { exportAccount } from "../src/rights.js";
import { personalRule } from "./mcp-personal-rule.js";
import { freshReads } from "./mcp-consent-fixture.js";

const secret = "private-note-123";
const readList = "admetos.read-list/v1 person\nagenda_read_note context:read\nagenda_ticketed_1 context:read\n";
const inputs = { agenda_read_note: { id: secret }, agenda_ticketed_1: {} };
const task = { oncePerTool: "yes", readList, readInputs: JSON.stringify(inputs), stay: "yes" };
const scopes = "openid offline_access context:read";

async function start(existing?: Awaited<ReturnType<typeof freshReads>>, together = false) {
  const w = existing ?? await freshReads(true);
  const gateway = await register(w.env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
  const { pending, form, preview, finish } = await w.begin();
  expect(pending.html).toContain("Choose one-time reads");
  const choices = await w.send(form("choose", { oncePerTool: "yes" }));
  expect(choices.status).toBe(200);
  const options = await choices.text();
  expect(options).toContain("agenda_ticketed_1");
  expect(options).toContain("Require all tickets in one request");
  const { fields, html } = await preview({ ...task, ...(together && { issueTogether: "yes" }) });
  expect(fields.get("issueTogether")).toBe(together ? "yes" : null);
  expect(html.includes("All tickets must be issued in one request")).toBe(together);
  expect(html).toContain("One ticket per selected tool");
  expect(html).toContain(secret);
  expect(fields.toString()).not.toContain(secret);
  const table = McpFixedReadInputs.parse(JSON.parse(fields.get("inputReview")!));
  const grant = await finish(await w.send(fields));
  const access = grant.access!;
  const claims = decodeJwt(access);
  const id = String(claims.mcpGrant);
  expect(mcpGrantKind(id)).toBe("tickets");
  expect(mcpGrantTicketNonce(id)).toBe(table.nonce);
  for (const value of [...table.hashes, secret]) expect(JSON.stringify(claims)).not.toContain(value);
  expect(w.selected()).toEqual([]);
  const catalog = await w.catalog(access);
  expect(catalog.status).toBe(200);
  const { apps } = await catalog.json() as { apps: McpDestinationGrant[] };
  expect(apps.flatMap(a => a.tools?.map(t => t.name))).toEqual(["read_note", "ticketed_1"]);
  const spend = async (bearer: string, which = 0, args?: object, listing = false) => {
    const name = which ? "ticketed_1" : "read_note";
    const permit = await mcpPermit(apps[0]!, listing ? undefined : { params: { name }, receipt: "approved" });
    const proof = await mcpFixedReadProof(table.nonce, "agenda", name,
      args ?? (which ? inputs.agenda_ticketed_1 : inputs.agenda_read_note));
    return tokenRequest(w.env, gateway, new URLSearchParams({
      grant_type: TOKEN_EXCHANGE_GRANT, subject_token: bearer, subject_token_type: ACCESS_TOKEN_TYPE,
      resource: appAudience("agenda"), admetos_mcp: JSON.stringify({ ...permit, ...(!listing && { fixedInput: proof }) }),
    }));
  };
  const spent = () => w.env.sqlite.prepare("select slot from mcpOAuthTicketUse order by slot").pluck().all();
  return { ...w, spend, spent, access, grant, table, id };
}

it("shares one exact allowance across sign-in, silent codes and rotating refresh grants", async () => {
  const w = await start();
  expect((await w.spend(w.access, 0, undefined, true)).status).toBe(200);
  expect((await w.spend(w.access, 0, { id: "other" })).status).toBe(400);
  expect(w.spent()).toEqual([]);
  for (const key of ["admetos_mcp", "admetos_mcp_selection", "admetos_oauth_ticket", "admetos_agent_input"]) {
    await expect(resolveAuthority(w.env.auth.security.db, { ...decodeJwt(w.access), [key]: null })).rejects.toThrow();
  }
  const second = await (await w.silent(scopes))();
  const refresh = await w.refresh(w.grant.refresh!);
  expect(second.status).toBe(200);
  expect(refresh.status).toBe(200);
  const next = await w.open();
  expect(next.html).toContain("One ticket per selected tool");
  expect(next.html).not.toContain('name="useCurrent"');
  const another = await (await next.approve("offline_access", "context:read"))();
  expect(another.status).toBe(200);
  const all = [w.access, second.access!, refresh.access!, another.access!];
  for (const token of all) expect(mcpGrantTicketNonce(String(decodeJwt(token).mcpGrant))).toBe(w.table.nonce);
  expect(new Set(all.map(t => decodeJwt(t).mcpGrant)).size).toBe(3);
  const attempts = await Promise.all(all.map(token => w.spend(token)));
  expect(attempts.map(t => t.status).sort()).toEqual([200, 400, 400, 400]);
  const product = decodeJwt(String(attempts.find(a => a.status === 200)!.json.access_token));
  expect(product).toMatchObject({ admetos_oauth_ticket: true, admetos_mcp: { singleUse: true, fixedInput: { digest: w.table.hashes[0] } } });
  expect(product).not.toHaveProperty("mcpGrant");
  expect(JSON.stringify(product)).not.toContain(w.table.hashes[1]!);
  expect(w.spent()).toEqual([0]);
  expect((await w.spend(refresh.access!, 1)).status).toBe(200);
  expect((await w.spend(w.access, 1)).status).toBe(400);
  expect(w.spent()).toEqual([0, 1]);
});

it("keeps a ticket ledger until revocation and exports positions only to the owner", async () => {
  const w = await start();
  const { auth, sqlite } = w.env;
  const exported = async (actor = w.acme.owner.id) =>
    (await exportAccount((await auth.$context).adapter, auth.security, actor))!.mcpFirstReadApprovals;
  expect((await w.spend(w.access, 1)).status).toBe(200);
  const snapshot = await exported();
  expect(snapshot).toMatchObject([{ readGrantLimit: 2, oncePerTool: true, readGrantsUsed: 1,
    spentReadTickets: [2], appliesToNewSignIns: true }]);
  expect(await exported(w.acme.member.id)).toEqual([]);
  for (const value of [w.id, secret, w.table.nonce, ...w.table.hashes]) expect(JSON.stringify(snapshot)).not.toContain(value);
  for (const write of [
    "delete from mcpOAuthTicketUse", "update mcpOAuthTicketUse set slot=0",
    "insert or replace into mcpOAuthTicketUse select * from mcpOAuthTicketUse",
    "update mcpReadApproval set tickets=null", "update oauthConsent set mcpReadMode=2",
  ]) expect(() => sqlite.exec(write)).toThrow();
  expect(w.spent()).toEqual([1]);
  const next = await w.open();
  const reset = next.fields(["context:read"]);
  reset.append("useCurrent", "yes");
  expect((await next.submit(reset)).status).not.toBe(303);
  expect((await next.submit(next.fields(["context:write"]))).status).not.toBe(303);
  sqlite.prepare("delete from oauthConsent where clientId=?").run(w.client_id);
  expect(w.spent()).toEqual([]);
  expect((await w.catalog(w.access)).ok).toBe(false);
  expect((await w.refresh(w.grant.refresh!)).status).not.toBe(200);
  expect(await exported()).toEqual([]);
  const fresh = await w.begin();
  const later = await fresh.finish(await w.send((await fresh.preview(task)).fields));
  expect(mcpGrantTicketNonce(String(decodeJwt(later.access!).mcpGrant))).not.toBe(w.table.nonce);
  expect((await w.catalog(w.access)).ok).toBe(false);
  expect(await w.tools(later.access!)).toEqual(["read_note", "ticketed_1"]);
});

it("shows the original task separately from editable settings and keeps its receipt after a narrower edit", async () => {
  const w = await start();
  const { auth, sqlite } = w.env;
  const db = auth.security.db;
  const { owner, member, id: org } = w.acme;
  const clientId = w.client_id;
  const stored = sqlite.prepare(`select a.id, f.boundary, json_extract(f.receipt,'$.digest') as digest
    from oauthConsent a join mcpReadApproval f on f.consentId=a.id where a.clientId=?`).get(clientId) as {
      id: string; digest: string; boundary: string;
    };
  const target = "client:" + stored.id;
  const view = async (page = "") => {
    const result = await w.browser.fetch("/mcp-permissions" + page + "?org=acme&target=" + target);
    expect(result.status).toBe(200);
    return result.text();
  };
  const coverage = async () => (await (await permissionConnections(
    (await auth.$context).adapter, db, org, owner.id, true, "me", {},
  ))!.coverage())[0];
  const receipt = (browser = w.browser, revision = "consent", digest = stored.digest) =>
    browser.post("/mcp-permissions/receipt", { target, org: "acme", revision, digest });
  expect(await saveBoundary(db, org, owner.id, { kind: "workspace" }, 0,
    { version: 1, mode: "inherit", requireSelection: true })).toBe(true);
  expect(await coverage()).toMatchObject({ total: 1, inheriting: 0, custom: 1, blocked: 0 });
  const page = await view();
  expect(page).toContain("One ticket per selected tool");
  expect(page).toContain(stored.digest);
  expect(page).toContain("0 of 2 tickets issued");
  expect(page).not.toContain(secret);
  expect((await receipt(member.browser)).ok).toBe(false);
  expect((await receipt(owner.browser, "1")).status).toBe(409);
  expect((await receipt(owner.browser, "consent", "sha256:" + "b".repeat(64))).status).toBe(409);
  const file = await receipt();
  expect(file.headers.get("cache-control")).toBe("no-store");
  const bytes = await file.text();
  expect("sha256:" + createHash("sha256").update(bytes).digest("hex")).toBe(stored.digest);
  expect(McpOAuthTicketReceipt.parse(JSON.parse(bytes)).approval.tickets.inputs).toEqual(w.table);
  expect(bytes).not.toContain(secret);
  expect(bytes).not.toContain(stored.id);
  const boundary = JSON.parse(stored.boundary);
  const editor = { kind: "client" as const, userId: owner.id, clientId };
  boundary.apps[0].tools = ["ticketed_1"];
  expect(await saveBoundary(db, org, owner.id, editor, 0, boundary)).toBe(true);
  expect(await w.tools(w.access)).toEqual(["ticketed_1"]);
  expect((await w.spend(w.access, 0)).status).toBe(400);
  expect((await w.spend(w.access, 1)).status).toBe(200);
  expect(w.spent()).toEqual([1]);
  expect(await view()).toContain("1 of 2 tickets issued");
  const current = await view("/current");
  expect(current).toContain("agenda_ticketed_1");
  expect(current).not.toContain("agenda_read_note");
  expect(current).toContain("1 of 2 lifetime read grants used");
  expect(await saveBoundary(db, org, owner.id, editor, 1, { version: 1, mode: "off" })).toBe(true);
  expect(await coverage()).toMatchObject({ total: 1, inheriting: 0, custom: 0, blocked: 1 });
  expect(await w.tools(w.access)).toEqual([]);
  expect(await (await receipt()).text()).toBe(bytes);
  const audit = await w.browser.fetch("/orgs/acme/audit?kind=mcp");
  expect(audit.status).toBe(200);
  const history = await audit.text();
  expect(history).toContain("OAuth read task");
  expect(history).toContain(stored.digest);
  for (const hidden of [w.table.nonce, ...w.table.hashes, secret]) expect(history).not.toContain(hidden);
  sqlite.prepare("delete from oauthConsent where id=?").run(stored.id);
  expect((await receipt()).ok).toBe(false);
});

it("requires a current exact approval and rejects stale, substituted and downgraded forms before consent", async () => {
  const w = await freshReads(true);
  const a = await w.begin();
  const proposal = a.form("preview", { ...task, minutes: "15" });
  const { fields } = await a.preview(task);
  expect((await w.send(fields, "https://other.example.org")).status).toBe(403);
  const ordinary = await a.preview();
  const second = await a.preview({ ...task, readInputs: task.readInputs.replace(secret, "second") });
  async function refuse(form: URLSearchParams, label: string) {
    const result = await w.send(form);
    expect(result.status, label).toBe(400);
    expect(result.headers.get("location")).toBeNull();
    const text = await result.text();
    expect(text).not.toContain(secret);
    expect(text).not.toContain(fields.get("inputReview")!);
  }
  for (const readInputs of ["", "{}", "[]", "null", task.readInputs.replace("ticketed_1", "ticketed_0"),
    task.readInputs.replace('"id":', '"id":1,"id":'), task.readInputs.replace('"id":', '"token":'),
    task.readInputs.replace('{"id":', '{"extra":0.5,"id":')]) {
    await refuse(a.form("preview", { ...task, readInputs, minutes: "15" }), "bad input");
  }
  for (const base of [proposal, fields]) for (const [name, value] of base) {
    const duplicate = new URLSearchParams(base);
    duplicate.append(name, value);
    await refuse(duplicate, "repeated " + name);
  }
  for (const patch of [
    { oncePerTool: "no" }, { inputReview: null }, { confirm: null }, { confirm: "true" }, { readReview: null },
    { stay: null }, { minutes: "60" }, { readInputs: task.readInputs }, { useCurrent: "yes" }, { readList: readList.replace("1 context", "0 context") },
    { oncePerTool: null, inputReview: null }, { inputReview: second.fields.get("inputReview")! },
    { readReview: second.fields.get("readReview")! }, { readReview: ordinary.fields.get("readReview")! },
  ]) {
    const copy = new URLSearchParams(fields);
    for (const [name, value] of Object.entries(patch)) {
      if (value === null) copy.delete(name);
      else copy.set(name, value);
    }
    await refuse(copy, Object.keys(patch).join(","));
  }
  const lifted = new URLSearchParams(ordinary.fields);
  lifted.set("oncePerTool", "yes");
  lifted.set("inputReview", fields.get("inputReview")!);
  await refuse(lifted, "changed mode");
  expect([w.stored(), w.events(), w.selected()]).toEqual([[], [], []]);
  // A second tab cannot grant ordinary access through a stale review.
  const other = await w.begin();
  const stale = await other.preview();
  const first = await a.finish(await w.send(fields, ISSUER));
  expect(await w.tools(first.access!)).toEqual(["read_note", "ticketed_1"]);
  for (const candidate of [fields, second.fields, stale.fields]) await refuse(candidate, "consumed");
  expect(w.stored()).toHaveLength(1);
  expect(w.selected()).toEqual([]);
  expect(w.env.sqlite.prepare("select count(*) n from mcpReadApproval where tickets is not null").get()).toEqual({ n: 1 });
}, 30_000);

it("keeps prior client rules and checks their revision before a fresh task and after disconnect", async () => {
  const w = await freshReads(true);
  const { sqlite, auth } = w.env;
  const target = { kind: "client" as const, clientId: w.client_id, userId: w.acme.owner.id };
  const save = (revision: number, mode: "off" | "inherit") =>
    saveBoundary(auth.security.db, w.acme.id, target.userId, target, revision, { version: 1, mode });
  expect(await save(0, "inherit")).toBe(true);
  const old = await w.begin();
  expect(old.pending.html).toContain("Choose one-time reads");
  expect(old.pending.html).not.toContain("Choose specific reads");
  const preview = await old.preview(task);
  expect(await save(1, "inherit")).toBe(true);
  expect((await w.send(preview.fields)).status).toBe(400);
  expect(w.stored()).toEqual([]);
  const prior = w.selected();
  const fresh = await w.begin();
  const grant = await fresh.finish(await w.send((await fresh.preview(task)).fields));
  expect(await w.tools(grant.access!)).toEqual(["read_note", "ticketed_1"]);
  expect(w.selected()).toEqual(prior);
  expect(await save(2, "off")).toBe(true);
  expect(await w.tools(grant.access!)).toEqual([]);
  const paused = w.selected();
  sqlite.prepare("delete from oauthConsent where clientId=?").run(w.client_id);
  expect(w.selected()).toEqual(paused);
  const blocked = await w.begin();
  expect((await w.send(blocked.form("preview", { ...task, minutes: "15" }))).status).toBe(400);
  expect(w.stored()).toEqual([]);
  expect(w.selected()).toEqual(paused);
});

it("gates ordinary OAuth grants immediately and applies live restrictions to qualifying approvals", async () => {
  const w = await freshReads(true);
  const ordinary = await (await (await w.open(scopes)).approve("context:read", "offline_access"))();
  const before = await w.tools(ordinary.access!);
  expect(before).toContain("read_note");
  const older = await w.open();
  const rules = await personalRule(w.browser, 0, { keys: "on" });
  expect(rules.html).toContain("Consents for public MCP registrations · 1");
  expect(rules.html).toContain("0 with one ticket per tool · 1 without");
  expect(rules.html).not.toContain("Unexpired, unrevoked keys");
  await rules.commit();
  expect((await older.submit(older.fields(["context:read"]))).ok).toBe(false);
  expect(await w.tools(ordinary.access!)).toEqual([]);
  const token = await w.refresh(ordinary.refresh!);
  if (token.access) expect(await w.tools(token.access)).toEqual([]);
  const id = w.env.sqlite.prepare("select id from oauthConsent where clientId=?").pluck().get(w.client_id) as string;
  const query = "?org=acme&target=client:" + id;
  expect(await (await w.browser.fetch("/mcp-permissions" + query)).text()).toContain("workspace requires one-time OAuth reads");
  expect(await (await w.browser.fetch("/mcp-permissions/current" + query)).text()).toContain("One-time OAuth reads are required");
  const page = await w.open();
  expect(page.html).toContain("Sign in only");
  expect(page.html).not.toContain('name="permission"');
  expect(page.html).not.toContain("Choose one-time reads");
  expect((await page.submit(page.fields(["context:read"]))).status).toBe(400);
  const release = await personalRule(w.browser, 1, { keys: "on", oauthTickets: "off" });
  await release.commit();
  expect(await w.tools(ordinary.access!)).toEqual(before);
});

it("allows separate enrollment, binds consent to the rule and keeps a task narrow across policy edits", async () => {
  const w = await freshReads(true);
  const stale = await w.begin();
  const old = await stale.preview(task);
  await (await personalRule(w.browser, 0)).commit();
  expect((await w.send(old.fields)).ok).toBe(false);
  const fresh = await w.begin();
  expect(fresh.pending.html).toContain("Sign in only");
  expect(fresh.pending.html).toContain("Choose one-time reads");
  expect(fresh.pending.html).not.toContain("Choose specific reads");
  expect(fresh.pending.html).not.toContain('name="permission"');
  expect((await w.send(fresh.form())).status).toBe(400);
  const login = await (await fresh.pending.approve())();
  expect(login.status).toBe(200);
  expect(w.stored()).toEqual([{ scopes: '["openid"]' }]);
  const id = w.env.sqlite.prepare("select id from oauthConsent where clientId=?").pluck().get(w.client_id);
  const revoke = await w.browser.fetch("/oauth2/delete-consent", {
    method: "POST", headers: { origin: ISSUER, "content-type": "application/json" }, body: JSON.stringify({ id }),
  });
  expect(revoke.status).toBe(200);
  const current = await start(w);
  expect((await current.spend(current.access)).status).toBe(200);
  const query = "?org=acme&target=client:" +
    w.env.sqlite.prepare("select id from oauthConsent where clientId=?").pluck().get(w.client_id);
  for (const page of ["/mcp-permissions", "/mcp-permissions/current"]) {
    const body = await (await w.browser.fetch(page + query)).text();
    expect(body).not.toMatch(/Workspace client rules block|requires one-time OAuth reads|One-time OAuth reads are required/);
  }
  await (await personalRule(w.browser, 1, { dpop: "on" })).commit();
  expect(await w.tools(current.access)).toEqual([]);
  expect((await current.spend(current.access, 1)).status).toBe(400);
  expect(current.spent()).toEqual([0]);
  const relax = await personalRule(w.browser, 2, { keys: "on", oauthTickets: "off" });
  expect(relax.html).toContain("1 with one ticket per tool · 0 without");
  expect(relax.html).not.toContain(secret);
  await relax.commit();
  // The catalog describes the approved set. Spending is checked again
  // atomically at exchange, even when one sibling remains available.
  expect(await w.tools(current.access)).toEqual(["read_note", "ticketed_1"]);
  expect((await current.spend(current.access)).status).toBe(400);
  expect((await current.spend(current.access, 1)).status).toBe(200);
});

it("applies an owner disconnect after a concurrent ticket debit and refresh", async () => {
  const w = await start();
  const { sqlite } = w.env;
  const id = sqlite.prepare("select consentId from mcpReadApproval where tickets is not null").pluck().get();
  const route = "/mcp-permissions/disconnect";
  const request = { org: "acme", target: "client:" + id };
  const page = await (await w.browser.post(route, { ...request, intent: "review" })).text();
  expect(page).toContain("Save any receipt you need");
  for (const v of [secret, ...w.table.hashes, w.table.nonce, w.id]) expect(page).not.toContain(v);
  const proof = /name="proof" value="(d1\.\d+\.[^"]+)"/.exec(page)![1]!;
  const rotated = await w.refresh(w.grant.refresh!);
  expect((await w.spend(rotated.access!, 1)).status).toBe(200);
  expect(w.spent()).toEqual([1]);
  const ended = await w.browser.post(route, { ...request, intent: "disconnect", proof, confirm: "yes" });
  expect(ended.status).toBe(200);
  expect(w.spent()).toEqual([]);
  expect(w.stored()).toEqual([]);
  expect((await w.refresh(rotated.refresh!)).status).toBe(400);
  expect((await w.spend(w.access)).status).toBe(400);
  const info = sqlite.prepare("select detail from auditLog where action='mcp_consent.disconnected'").pluck().get();
  expect(JSON.parse(String(info))).toMatchObject({ firstReads: 1, oncePerTool: 1 });
  expect((await w.browser.fetch("/mcp-permissions?org=acme&target=client:" + id)).status).toBe(404);
});

it("keeps the one-request rule in OAuth consent, its receipt and the owner's private export", async () => {
  const w = await start(undefined, true);
  try {
    expect(w.table.issueTogether).toBe(true);
    const { auth, sqlite } = w.env;
    const row = sqlite.prepare("select consentId as id, tickets from mcpReadApproval where tickets is not null")
      .get() as { id: string; tickets: string };
    expect(JSON.parse(row.tickets).inputs.issueTogether).toBe(true);
    expect(JSON.stringify(decodeJwt(w.access))).not.toContain("issueTogether");
    const status = await w.browser.fetch("/mcp-permissions?org=acme&target=client:" + row.id);
    const page = await status.text();
    expect(page).toContain("Accounts refuses a request for only part of the group");
    expect(page).not.toContain(secret);
    for (const i of [0, 1]) {
      expect((await w.spend(w.access, i, undefined, true)).status).toBe(200);
      expect((await w.spend(w.access, i)).status).toBe(400);
    }
    expect(w.spent()).toEqual([]);
    const file = await exportAccount((await auth.$context).adapter, auth.security, w.acme.owner.id);
    expect(file?.mcpFirstReadApprovals).toMatchObject([{ oncePerTool: true, issueTogether: true, readGrantsUsed: 0 }]);
    expect(JSON.stringify(file?.mcpFirstReadApprovals)).not.toContain(secret);
  } finally { w.env.sqlite.close(); }
});

it("rejects a missing, injected or repeated group choice before OAuth consent", async () => {
  const w = await freshReads(true);
  try {
    const { preview, form } = await w.begin();
    const reviewed = { ...task, issueTogether: "yes" };
    const pair = await preview(reviewed);
    const normal = await preview(task);
    const removed = new URLSearchParams(pair.fields);
    removed.delete("issueTogether");
    const duplicate = new URLSearchParams(pair.fields);
    duplicate.append("issueTogether", "yes");
    const injected = new URLSearchParams(normal.fields);
    injected.set("issueTogether", "yes");
    for (const invalid of [removed, duplicate, injected, form("preview", { ...reviewed, minutes: "15", issueTogether: "false" }),
      form("preview", { readList, minutes: "15", issueTogether: "yes" })]) {
      expect((await w.send(invalid)).status).toBe(400);
    }
    expect(w.env.sqlite.prepare("select count(*) from mcpReadApproval").pluck().get()).toBe(0);
  } finally { w.env.sqlite.close(); }
});
