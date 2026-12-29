import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { MCP_AUDIENCE, type McpBoundary } from "@admetos/contracts";
import { AuditLog } from "../src/audit.js";
import { saveBoundary, selectionReceipt } from "../src/mcp-boundaries.js";
import { ISSUER, org, setup } from "./helpers.js";

const path = "/mcp-permissions/receipt";
const binding = "sha256:" + "4".repeat(64);
const fingerprint = (body: string) => "sha256:" + createHash("sha256").update(body).digest("hex");

async function receiptFields(response: Response) {
  expect(response.status).toBe(200);
  const html = await response.text();
  const form = html.split('action="' + path + '"')[1]?.split("</form>")[0] ?? "";
  const fields = Object.fromEntries([...form.matchAll(/type="hidden" name="([^"]+)" value="([^"]+)"/g)].map(m => [m[1]!, m[2]!]));
  expect(Object.keys(fields).sort()).toEqual(["digest", "org", "revision", "target"]);
  return fields;
}

it("binds all 256 saved apps to the private file and shows only the digest to workspace auditors", async () => {
  const env = await setup();
  const { id, owner, member } = await org(env, "acme");
  const browser = member.browser;
  const target = { kind: "person", userId: member.id } as const;
  const rule: McpBoundary = {
    version: 1, mode: "custom", graph: false, requireSelection: true,
    apps: Array.from({ length: 256 }, (_, i) => ({
      app: "private" + i, tools: ["list_invoices"], binding, scopes: ["context:read"],
    })),
  };
  const db = env.auth.security.db;
  const view = () => browser.fetch("/mcp-permissions?org=acme&target=me");
  expect(await (await view()).text()).not.toContain(path);
  expect(await saveBoundary(db, id, member.id, target, 0, rule)).toBe(true);
  const preview = await browser.post("/mcp-permissions", {
    org: "acme", target: "me", revision: "1", preset: "inherit", intent: "preview",
  });
  expect(await preview.text()).toMatch(/All saved pages · Broader limits[\s\S]*May allow more · inherited and future apps, workspace graph/);
  const form = await receiptFields(await view());
  expect(form).toMatchObject({ org: "acme", target: "me", revision: "1" });
  const reply = await browser.post(path, form);
  expect(reply.status).toBe(200);
  expect(reply.headers.get("content-disposition")).toBe('attachment; filename="admetos-mcp-selection-1.json"');
  expect(reply.headers.get("cache-control")).toContain("no-store");
  expect(reply.headers.get("x-content-type-options")).toBe("nosniff");
  const body = await reply.text();
  const file = JSON.parse(body);
  expect(file).toEqual({
    format: "admetos.mcp.selection/v1", organizationId: id, target: ["person", member.id], revision: 1,
    boundary: rule, updatedAt: expect.any(Number), nonce: expect.stringMatching(/^[a-f0-9-]{36}$/),
  });
  expect(fingerprint(body)).toBe(form.digest);
  expect(fingerprint(body.replace("private255", "private256"))).not.toBe(form.digest);
  expect(await (await browser.post(path, form)).text()).toBe(body);
  expect((await owner.browser.post(path, form)).status).toBe(409);
  expect(await selectionReceipt(db, id, owner.id, target, 1, form.digest!, "me")).toBeUndefined();
  expect((await browser.post(path, { ...form, target: "workspace" })).status).toBe(404);
  expect((await browser.post(path, { ...form, digest: binding })).status).toBe(409);
  expect((await browser.post(path, { ...form, tool: "private255" })).status).toBe(400);
  expect((await browser.fetch(path, { method: "POST", headers: { origin: "https://other.invalid" } })).status).toBe(403);
  expect((await browser.fetch(path, { method: "POST", headers: { origin: ISSUER, "content-type": "application/json" } })).status).toBe(415);
  expect((await browser.fetch(path, {
    method: "POST", headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString() + "&org=acme",
  })).status).toBe(400);
  expect(await saveBoundary(db, id, member.id, target, 1, rule)).toBe(true);
  const next = await receiptFields(await view());
  const later = await (await browser.post(path, next)).json() as typeof file;
  expect(later.nonce).not.toBe(file.nonce);
  expect(next.digest).not.toBe(form.digest);
  expect((await browser.post(path, form)).status).toBe(409);
  const log = new AuditLog(db);
  const releases = (await log.forWorkspace(id)).entries.filter(e => e.action === "mcp_receipt.exported");
  expect(releases.map(e => e.detail)).toEqual([
    { revision: 2, receipt: next.digest }, { revision: 1, receipt: form.digest }, { revision: 1, receipt: form.digest },
  ]);
  expect(await (await owner.browser.fetch("/orgs/acme/audit?kind=keys")).text()).toContain("MCP receipt exported");
  const events = await log.forWorkspace(id, { mcpSettings: true });
  expect(events.entries.map(e => e.detail)).toMatchObject([
    { revision: 2, receipt: next.digest, previousReceipt: form.digest }, { revision: 1, receipt: form.digest },
  ]);
  const audit = await (await owner.browser.fetch("/orgs/acme/audit?kind=mcp")).text();
  for (const content of [JSON.stringify(events), audit]) {
    expect(content).toContain(form.digest);
    expect(content).toContain(next.digest);
    for (const secret of [binding, "private255", "list_invoices", "context:read", file.nonce, later.nonce]) expect(content).not.toContain(secret);
  }
  expect((await browser.fetch("/orgs/acme/audit?kind=mcp")).status).toBe(403);
});

it("pages settings ahead of unrelated activity and uses the same workspace receipt on both screens", async () => {
  const env = await setup();
  const { id, owner, member } = await org(env, "acme");
  const db = env.auth.security.db;
  const admin = owner.browser;
  const rule: McpBoundary = { version: 1, mode: "inherit", clients: {
    oauth: "approved", approved: [{ id: "reviewed-private-id", binding }], agents: false, specialists: false, keys: false,
  } };
  expect(await saveBoundary(db, id, owner.id, { kind: "workspace" }, 0, rule)).toBe(true);
  const form = await receiptFields(await admin.fetch("/mcp-clients?org=acme"));
  expect(await receiptFields(await admin.fetch("/mcp-permissions?org=acme&target=workspace"))).toEqual(form);
  const body = await (await admin.post(path, form)).text();
  expect(fingerprint(body)).toBe(form.digest);
  expect(JSON.parse(body).boundary).toEqual(rule);
  expect((await member.browser.post(path, form)).status).toBe(404);
  const other = await org(env, "elsewhere");
  await saveBoundary(db, other.id, other.owner.id, { kind: "workspace" }, 0, rule);
  const add = env.sqlite.prepare(`insert into auditLog (id, at, organizationId, actorType, actorId, action, outcome)
    values (?, ?, ?, 'user', ?, 'mcp_key.used', 'success')`);
  env.sqlite.transaction(() => {
    for (let i = 0; i < 225; i++) add.run("aud_test" + i, Date.now(), id, owner.id);
  })();
  const log = new AuditLog(db);
  const first = await log.forWorkspace(id, { mcpSettings: true, limit: 1 });
  const second = await log.forWorkspace(id, { mcpSettings: true, before: first.next, limit: 1 });
  expect(first.next).toBeDefined();
  expect(second.next).toBeUndefined();
  expect([first.entries[0]!.action, second.entries[0]!.action].sort()).toEqual(["mcp_clients.changed", "mcp_permissions.changed"]);
  const plan = env.sqlite.prepare(`explain query plan select * from auditLog where seq < ? and organizationId = ?
    and action in ('mcp_permissions.changed', 'mcp_clients.changed', 'mcp_consent.granted', 'mcp_consent.changed', 'mcp_consent.disconnected') order by seq desc limit 101`).all(99999, id);
  expect(JSON.stringify(plan)).toContain("auditLog_mcp_settings");
  const audit = await (await admin.fetch("/orgs/acme/audit?kind=mcp")).text();
  expect(audit).toContain(form.digest);
  expect(audit).toContain("MCP client rules changed");
  expect(audit).not.toContain("MCP access key used");
  expect(audit).not.toContain("MCP receipt exported");
  expect(audit).not.toContain("reviewed-private-id");
  expect(audit).not.toContain(binding);
});
it("rechecks consent and registration at download without copying callback URLs or secrets", async () => {
  const env = await setup();
  const { id, owner } = await org(env, "acme");
  const db = env.auth.security.db;
  const now = Date.now();
  const clientId = "https://client.example/mcp-client.json";
  env.sqlite.prepare(`insert into oauthClient (id,clientId,name,redirectUris,tokenEndpointAuthMethod)
    values ('clientRow',?,'Test browser','["https://client.example/private-callback"]','none')`).run(clientId);
  env.sqlite.prepare(`insert into oauthClientResource (id,clientId,resourceId) values ('resource',?,?)`).run(clientId, MCP_AUDIENCE);
  env.sqlite.prepare(`insert into oauthConsent (id,clientId,userId,referenceId,scopes,createdAt,updatedAt)
    values ('consentRow',?,?,?,'["context:read"]',?,?)`).run(clientId, owner.id, id, now, now);
  const target = { kind: "client", userId: owner.id, clientId } as const;
  const choice = "client:consentRow";
  expect(await saveBoundary(db, id, owner.id, target, 0, { version: 1, mode: "off" })).toBe(true);
  const form = await receiptFields(await owner.browser.fetch("/mcp-permissions?org=acme&target=" + choice));
  const body = await (await owner.browser.post(path, form)).text();
  expect(fingerprint(body)).toBe(form.digest);
  expect(JSON.parse(body).target).toEqual(["client", owner.id, clientId]);
  expect(body).not.toContain("private-callback");
  const get = () => selectionReceipt(db, id, owner.id, target, 1, form.digest!, choice);
  env.sqlite.exec("update oauthClient set disabled=1 where id='clientRow'");
  expect(await get()).toBeUndefined();
  env.sqlite.exec("update oauthClient set disabled=0 where id='clientRow'");
  expect(await get()).toBe(body);
  env.sqlite.exec("delete from oauthConsent where id='consentRow'");
  expect(await get()).toBeUndefined();
  expect((await owner.browser.post(path, form)).status).toBe(404);
});

it("never attributes a stale marker to a legacy edit and keeps the last successful revision on an audit failure", async () => {
  const env = await setup();
  const { id, owner } = await org(env, "acme");
  const db = env.auth.security.db;
  const log = new AuditLog(db);
  const write = (revision: number) => saveBoundary(db, id, owner.id, { kind: "workspace" }, revision, { version: 1, mode: "off" });
  expect(await write(0)).toBe(true);
  const page = () => owner.browser.fetch("/mcp-permissions?org=acme&target=workspace");
  const first = await receiptFields(await page());
  env.sqlite.exec(`create trigger reject_audit before insert on auditLog when new.action='mcp_permissions.changed'
    begin select raise(abort, 'could not persist'); end;`);
  await expect(write(1)).rejects.toThrow();
  expect(await receiptFields(await page())).toEqual(first);
  env.sqlite.exec(`create trigger reject_release before insert on auditLog when new.action='mcp_receipt.exported'
    begin select raise(abort, 'could not record release'); end;`);
  const blocked = await owner.browser.post(path, first);
  expect(blocked.status).toBeGreaterThanOrEqual(500);
  expect(blocked.headers.get("content-disposition")).toBeNull();
  expect(await blocked.text()).not.toContain("admetos.mcp.selection");
  env.sqlite.exec("drop trigger reject_audit; drop trigger reject_release;");
  env.sqlite.prepare("update mcpBoundary set revision=2 where organizationId=?").run(id);
  expect(await (await page()).text()).not.toContain(path);
  expect((await owner.browser.post(path, first)).status).toBe(409);
  expect(await write(2)).toBe(true);
  const third = await receiptFields(await page());
  const [latest, legacy] = (await log.forWorkspace(id, { mcpSettings: true })).entries;
  expect(latest!.detail).toMatchObject({ revision: 3, receipt: third.digest });
  expect(latest!.detail).not.toHaveProperty("previousReceipt");
  expect(legacy!.detail).toMatchObject({ revision: 2, previousReceipt: first.digest });
  expect(legacy!.detail).not.toHaveProperty("receipt");
  // A stored marker cannot validate any other selection.
  env.sqlite.prepare(`update mcpBoundary set boundary='{"version":1,"mode":"inherit"}' where organizationId=?`).run(id);
  expect((await owner.browser.post(path, third)).status).toBe(409);
});
