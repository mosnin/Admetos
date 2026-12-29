import { expect, it, vi } from "vitest";
import { MCP_AUDIENCE } from "@admetos/contracts";
import { disconnectReview } from "../src/mcp-disconnect.js";
import { saveBoundary } from "../src/mcp-boundaries.js";
import { ISSUER, type Browser } from "./helpers.js";
import { freshReads } from "./mcp-consent-fixture.js";

const path = "/mcp-permissions/disconnect";
const list = "/mcp-permissions/connections?org=acme";
const intent = (id: string) => ({ org: "acme", target: "client:" + id, intent: "review" });
const reviewForm = async (browser: Browser, id: string) => {
  const response = await browser.post(path, intent(id));
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(response.headers.get("content-security-policy")).toContain("script-src 'none'");
  const html = await response.text();
  expect(html).not.toContain("<script");
  const proof = /name="proof" value="(d1\.\d+\.[^"]+)"/.exec(html)?.[1];
  expect(proof).toBeTruthy();
  return { html, fields: { ...intent(id), intent: "disconnect", proof: proof!, confirm: "yes" } };
};

async function existing() {
  const w = await freshReads();
  const { browser, env, client_id, acme } = w;
  const { sqlite } = env;
  const grant = await (await (await w.open()).approve("context:read", "offline_access"))();
  const id = sqlite.prepare("select id from oauthConsent where clientId=?").pluck().get(client_id) as string;
  const actor = { userId: acme.owner.id,
    sessionId: (await env.auth.api.getSession({ headers: acme.owner.headers }))!.session.id };
  const events = () => sqlite.prepare("select action,target,detail from auditLog where action='mcp_consent.disconnected'").all();
  return { ...w, id, grant, actor, sqlite, db: env.auth.security.db, events };
}

it("ends one consent, pending codes, all of its refresh generations and live authority, keeping the tool limit", async () => {
  const w = await existing();
  const { env, browser, db, acme, sqlite, grant, id, client_id } = w;
  const person = { kind: "client" as const, clientId: client_id, userId: acme.owner.id };
  expect(await saveBoundary(db, acme.id, acme.owner.id, person, 0, { version: 1, mode: "inherit" })).toBe(true);
  const before = w.selected();
  const screen = await browser.fetch("/mcp-permissions?org=acme&target=client:" + id);
  expect(await screen.text()).toContain("Review disconnection");
  const directory = await browser.fetch(list);
  expect(directory.status).toBe(200);
  const body = await directory.text();
  expect(body).toContain("Scope fixture");
  expect(body).toContain("client:" + id);
  const oldCode = await (await w.open()).approve("context:read", "offline_access");
  const { html, fields } = await reviewForm(browser, id);
  expect(html).toContain("http://127.0.0.1:9632");
  expect(html).toContain("Registration fingerprint");
  for (const value of [client_id, w.actor.sessionId, grant.access!, grant.refresh!, "/complete"]) {
    expect(body + html).not.toContain(value);
  }
  const rotated = await w.refresh(grant.refresh!);
  expect(rotated.status).toBe(200);
  const pending = () => sqlite.prepare(`select count(*) from verification v join mcpOAuthGrant g
    on v.identifier=g.codeHash where g.consentId=?`).pluck().get(id);
  const known = () => sqlite.prepare(`select count(*) from oauthRefreshToken where userId=? and clientId=? and referenceId=?`)
    .pluck().get(acme.owner.id, client_id, acme.id);
  expect(pending()).toBeGreaterThan(0);
  expect(known()).toBeGreaterThan(0);
  const remove = () => browser.post(path, fields);
  expect((await Promise.all([remove(), remove()])).map(r => r.status).sort()).toEqual([200, 409]);
  expect(pending()).toBe(0);
  expect(known()).toBe(0);
  expect(w.selected()).toEqual(before);
  expect(w.stored()).toEqual([]);
  expect(w.events()).toHaveLength(1);
  expect(JSON.stringify(w.events())).not.toContain(id);
  expect(JSON.stringify(w.events())).not.toContain(client_id);
  expect(await (await browser.fetch(list)).text()).toContain("No saved OAuth connections");
  expect((await w.catalog(grant.access!)).ok).toBe(false);
  const fresh = await (await (await w.open()).approve("context:read", "offline_access"))();
  expect(fresh.status).toBe(200);
  expect((await oldCode()).status).toBe(400);
  expect((await w.refresh(rotated.refresh!)).status).toBe(400);
  expect((await w.catalog(rotated.access!)).ok).toBe(false);
  expect((await remove()).status).toBe(409);
  expect((await w.refresh(fresh.refresh!)).status).toBe(200);
  expect(w.events()).toHaveLength(1);
  expect((await w.tools(fresh.access!))).toContain("read_note");
  env.sqlite.close();
});

it("requires explicit current consent from its owner and rejects substituted, expired and ambiguous forms", async () => {
  const w = await existing();
  const { browser, id, acme, sqlite } = w;
  const { fields } = await reviewForm(browser, id);
  const submit = (data: URLSearchParams, origin = ISSUER, type = "application/x-www-form-urlencoded") =>
    browser.fetch(path, { method: "POST", headers: { origin, "content-type": type }, body: data.toString() });
  const data = new URLSearchParams(fields);
  expect((await submit(data, "https://elsewhere.example")).status).toBe(403);
  expect((await submit(data, ISSUER, "text/plain")).status).toBe(415);
  expect((await browser.fetch(path)).status).not.toBe(200);
  expect((await acme.member.browser.post(path, intent(id))).status).toBe(409);
  expect((await acme.member.browser.post(path, fields)).status).toBe(409);
  expect(await (await acme.member.browser.fetch(list)).text()).not.toContain(id);
  for (const field of data.keys()) {
    const copy = new URLSearchParams(data);
    copy.delete(field);
    expect((await submit(copy)).status).toBe(400);
    copy.append(field, data.get(field)!);
    copy.append(field, data.get(field)!);
    expect((await submit(copy)).status).toBe(400);
  }
  const invalid: Record<string, string>[] = [{ confirm: "no" }, { target: "key:" + id }, { extra: "value" }];
  for (const patch of invalid) {
    expect((await browser.post(path, { ...fields, ...patch })).status).toBe(400);
  }
  for (const patch of [{ org: "another" }, { target: "client:missing" }, { proof: fields.proof + "1" }]) {
    expect((await browser.post(path, { ...fields, ...patch })).status).toBe(409);
  }
  const now = Date.now();
  const time = vi.spyOn(Date, "now").mockReturnValue(now + 301000);
  try { expect((await browser.post(path, fields)).status).toBe(409); } finally { time.mockRestore(); }
  sqlite.prepare("update oauthClient set name=? where clientId=?").run("Changed", w.client_id);
  expect((await browser.post(path, fields)).status).toBe(409);
  expect(w.stored()).toHaveLength(1);
  expect(w.events()).toHaveLength(0);
});

it("rechecks the original owner and session in the write itself", async () => {
  const w = await existing();
  const open = (proof?: string) => disconnectReview(w.db, w.actor, "acme", "client:" + w.id, "test-only", proof);
  const first = (await open())!;
  expect(await first.commit()).toBe(false);
  const approved = (await open(first.proof))!;
  w.sqlite.exec("savepoint changed");
  w.sqlite.prepare("delete from session where id=?").run(w.actor.sessionId);
  expect(await approved.commit()).toBe(false);
  w.sqlite.exec("rollback to changed; release changed");
  expect(await approved.commit()).toBe(true);
  expect(await approved.commit()).toBe(false);
});

it("lists only the member’s MCP records, including inactive rows, and keeps sibling grants intact", async () => {
  const w = await existing();
  const { sqlite, id, client_id, acme, browser } = w;
  const other = "other-workspace";
  sqlite.prepare("insert into organization(id,name,slug,createdAt) values(?,'Other','other',1)").run(other);
  sqlite.prepare("insert into member(id,organizationId,userId,role,createdAt) values('another',?,?,'member',1)").run(other, acme.owner.id);
  const consent = sqlite.prepare(`insert into oauthConsent(id,clientId,userId,referenceId,scopes,createdAt,updatedAt)
    values(?,?,?,?,'["openid","offline_access"]',1,1)`);
  const refresh = sqlite.prepare(`insert into oauthRefreshToken(id,token,clientId,userId,referenceId,createdAt,expiresAt,scopes,revoked)
    values(?,?,?,?,?,1,9000000000000,'["openid","offline_access"]',2)`);
  const client = sqlite.prepare(`insert into oauthClient(id,clientId,redirectUris,name,tokenEndpointAuthMethod)
    values(?,?,'["https://client.example/callback?private=1"]',?,'none')`);
  const resource = sqlite.prepare("insert into oauthClientResource(id,clientId,resourceId) values(?,?,?)");
  client.run("outside", "outside", "Unrelated private app");
  consent.run("hidden", "outside", acme.owner.id, acme.id);
  const expected = [id];
  for (let i = 0; i < 26; i++) {
    const label = "alpha" + (100 + i);
    client.run(label, label, i === 0 ? "<img src=x>\u202eevil" : "Reviewed " + i);
    resource.run(label, label, MCP_AUDIENCE);
    consent.run(label, label, acme.owner.id, acme.id);
    expected.push(label);
  }
  for (const [label, clientId, userId, orgId] of [
    ["sibling", client_id, acme.owner.id, other],
    ["colleague", client_id, acme.member.id, acme.id],
    ["samePerson", "alpha100", acme.owner.id, acme.id],
  ] as const) {
    if (label !== "samePerson") consent.run(label, clientId, userId, orgId);
    refresh.run(label, "token-" + label, clientId, userId, orgId);
  }
  const earlier = await reviewForm(browser, id);
  sqlite.prepare("update oauthClient set disabled=1 where clientId=?").run(client_id);
  sqlite.exec("delete from oauthClientResource where clientId='alpha101'");
  expect((await browser.post(path, earlier.fields)).status).toBe(409);
  const found: string[] = [];
  let next = list;
  for (let n = 0; next && n < 5; n++) {
    const response = await browser.fetch(next);
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).not.toMatch(/Unrelated private app|<img src=x>|private=1|\u202e|client:sibling|client:colleague/);
    const items = [...body.matchAll(/name="target" value="client:([^"]+)"/g)].map(m => m[1]!);
    expect(items.length).toBeLessThanOrEqual(12);
    found.push(...items);
    next = /href="([^"]+)">More connections/.exec(body)?.[1]?.replaceAll("&amp;", "&") ?? "";
  }
  expect(found).toEqual(expected.sort());
  expect((await browser.post(path, intent("hidden"))).status).toBe(409);
  expect((await browser.post(path, intent("colleague"))).status).toBe(409);
  const now = await reviewForm(browser, id);
  expect(now.html).toContain("registration is unavailable or inactive");
  expect((await browser.post(path, now.fields)).status).toBe(200);
  expect(sqlite.prepare("select id from oauthConsent where clientId=? order by id").pluck().all(client_id))
    .toEqual(["colleague", "sibling"]);
  expect(sqlite.prepare("select id from oauthRefreshToken order by id").pluck().all()).toEqual(["colleague", "samePerson", "sibling"]);
  expect((await browser.fetch(list + "&org=other")).status).toBe(400);
  expect((await browser.fetch(list + "&query=secret")).status).toBe(400);
  expect((await browser.fetch(list + "&after=../bad")).status).toBe(404);
  expect((await browser.fetch(list + "&after=")).status).toBe(400);
  expect((await acme.member.browser.fetch("/mcp-permissions/connections?org=other")).status).toBe(404);
  const removed = await reviewForm(browser, "alpha101");
  expect((await browser.post(path, removed.fields)).status).toBe(200);
});

it("rolls back skipped deletes, failed audits and rejects a stale review after scope changes", async () => {
  const w = await existing();
  const { browser, sqlite, id } = w;
  const old = await reviewForm(browser, id);
  const next = await (await (await w.open()).approve("offline_access"))();
  expect(next.refresh).toBeTruthy();
  expect((await browser.post(path, old.fields)).status).toBe(409);
  const { fields } = await reviewForm(browser, id);
  const records = () => sqlite.prepare(`select (select count(*) from oauthRefreshToken) as n,
    (select count(*) from oauthConsent) as c, (select count(*) from mcpOAuthGrant) as g`).get();
  const before = records();
  for (const stmt of ["insert on auditLog when new.action='mcp_consent.disconnected'", "delete on oauthRefreshToken", "delete on oauthConsent"]) {
    for (const fault of ["ignore", "abort,'confidential fixture'"]) {
      sqlite.exec(`create temp trigger dropRecord before ${stmt} begin select raise(${fault}); end`);
      const result = await browser.post(path, fields);
      expect(result.status).toBe(503);
      const html = await result.text();
      expect(html).toContain("could not confirm");
      expect(html).not.toContain("confidential fixture");
      expect(html).not.toContain(fields.proof);
      expect(records()).toEqual(before);
      expect(w.events()).toHaveLength(0);
      sqlite.exec("drop trigger dropRecord");
    }
  }
  expect((await browser.post(path, fields)).status).toBe(200);
  expect(w.events()).toHaveLength(1);
});

it("preserves the provider owner check and gives JSON revocation the same mandatory transaction", async () => {
  const w = await existing();
  const { acme, browser, sqlite, id, grant } = w;
  const revoke = (client: Browser) => client.fetch("/oauth2/delete-consent", {
    method: "POST", headers: { origin: ISSUER, "content-type": "application/json" },
    body: JSON.stringify({ id }),
  });
  expect((await revoke(acme.member.browser)).ok).toBe(false);
  expect(w.events()).toHaveLength(0);
  sqlite.exec(`create trigger ignoreRemoval before insert on auditLog
    when new.action='mcp_consent.disconnected' begin select raise(ignore); end;`);
  const failed = await revoke(browser);
  expect(failed.ok).toBe(false);
  expect(await failed.text()).not.toContain(id);
  expect(w.events()).toHaveLength(0);
  expect(w.stored()).toHaveLength(1);
  expect((await w.catalog(grant.access!)).ok).toBe(true);
  sqlite.exec("drop trigger ignoreRemoval");
  expect((await revoke(browser)).status).toBe(200);
  expect((await w.catalog(grant.access!)).ok).toBe(false);
  expect((await w.refresh(grant.refresh!)).status).toBe(400);
  expect(w.events()).toHaveLength(1);
  expect(sqlite.prepare("select 1 from auditLog where action='consent.revoked'").all()).toEqual([]);
  expect(sqlite.prepare("select count(*) from oauthRefreshToken").pluck().get()).toBe(0);
});
