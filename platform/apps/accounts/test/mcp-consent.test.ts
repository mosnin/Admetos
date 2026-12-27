import { describe, expect, it, vi } from "vitest";
import { decodeJwt } from "jose";
import { MCP_AUDIENCE, MCP_CLIENT_SCOPES, MCP_ORIGIN } from "@admetos/contracts";
import { pkcePair } from "@admetos/sdk";
import { ISSUER, follow, manifest, org, queryOf, register, setup } from "./helpers.js";
import { installFirstPartyApp } from "../src/clients.js";
import { resolveAuthority } from "../src/mcp.js";
import { mcpConsentGrant } from "../src/mcp-consent.js";
import { runRetention } from "../src/retention.js";
import { sameConsentWorkspace, withConsentReview } from "../src/mcp-consent.js";

const callback = "http://127.0.0.1:9632/complete";
const resource = MCP_ORIGIN + "/acme";
const type = "application/x-www-form-urlencoded";

async function world() {
  const env = await setup();
  const acme = await org(env, "acme");
  const { browser } = acme.owner;
  await register(env, {
    ...(manifest({ id: "agenda", firstParty: true, scopes: ["openid", "org:read", "context:read", "context:write"] }) as object),
    mcp: { url: "https://agenda.example.org/mcp", tools: [
      { name: "read_note", effect: "read", access: { scopes: ["context:read"], principals: ["person"] } },
      { name: "write_note", effect: "write", access: { scopes: ["context:write"], principals: ["person"] } },
    ] },
  });
  await installFirstPartyApp(env.auth, env.config, { org: "acme", appId: "agenda" }, { headers: env.operator });
  const registered = await env.app.request(ISSUER + "/oauth2/register", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Scope fixture", redirect_uris: [callback] }),
  });
  expect(registered.ok).toBe(true);
  const { client_id } = await registered.json() as { client_id: string };
  const token = async (params: Record<string, string>) => {
    const res = await env.app.request(ISSUER + "/oauth2/token", {
      method: "POST", headers: { "content-type": type },
      body: new URLSearchParams({ resource, client_id, ...params }).toString(),
    });
    const body = await res.json() as { access_token?: string; refresh_token?: string; error?: string };
    return { status: res.status, access: body.access_token, refresh: body.refresh_token, error: body.error };
  };
  const refresh = (refresh_token: string, scope?: string) =>
    token({ grant_type: "refresh_token", refresh_token, ...(scope ? { scope } : {}) });

  async function open(scope: string | null = MCP_CLIENT_SCOPES.join(" ")) {
    const { verifier, challenge } = await pkcePair();
    const start = new URL("/oauth2/authorize", ISSUER);
    start.search = new URLSearchParams({
      response_type: "code", client_id, redirect_uri: callback, resource, ...(scope === null ? {} : { scope }),
      state: "review", prompt: "consent", code_challenge: challenge, code_challenge_method: "S256",
    }).toString();
    const screen = await follow(browser, start.href);
    expect(new URL(screen.url).pathname).toBe("/consent");
    expect(screen.res.headers.get("cache-control")).toContain("no-store");
    const html = await screen.res.text();
    const stamp = /name="mcp_review" value="([^"]+)"/.exec(html)?.[1];
    expect(stamp).toBeTruthy();
    const fields = (permissions: string[], accept = "true") => {
      const form = new URLSearchParams({ accept, oauth_query: queryOf(screen.url), mcp_review: stamp! });
      for (const p of permissions) form.append("permission", p);
      return form;
    };
    const submit = (body: URLSearchParams, origin = ISSUER) => browser.fetch("/consent", {
      method: "POST", headers: { origin, "content-type": type }, body: body.toString(),
    });
    async function approve(...permissions: string[]) {
      const response = await submit(fields(permissions));
      expect(response.status).toBe(303);
      const url = new URL(response.headers.get("location")!);
      expect(url.origin + url.pathname).toBe(callback);
      expect(url.searchParams.get("iss")).toBe(ISSUER);
      expect(url.searchParams.get("state")).toBe("review");
      const code = url.searchParams.get("code");
      expect(code).toBeTruthy();
      return () => token({ grant_type: "authorization_code", code: code!, code_verifier: verifier, redirect_uri: callback });
    }
    return { fields, submit, approve, html, url: screen.url };
  }
  const catalog = (access: string) => env.app.request(ISSUER + "/mcp/apps?access=1", { headers: { authorization: "Bearer " + access } });
  async function tools(access: string) {
    const res = await catalog(access);
    expect(res.status).toBe(200);
    const rows = await res.json() as { apps: { tools: { name: string }[] }[] };
    return rows.apps.flatMap(app => app.tools.map(t => t.name)).sort();
  }
  const stored = () => env.sqlite.prepare('select scopes from "oauthConsent" where "clientId"=?').all(client_id);
  return { acme, env, client_id, browser, open, refresh, catalog, tools, stored };
}

describe("choosing MCP scopes at OAuth consent", () => {
  it("limits first grants and rotated refresh tokens to checked boxes", async () => {
    const w = await world();
    const pending = await w.open("openid offline_access context:read context:write events:read");
    expect(pending.html).toContain("ACME · acme");
    expect(pending.html).not.toContain('name="permission" value="wallet:charge"');
    expect(pending.html).not.toContain('name="permission" value="openid"');
    expect(pending.html.match(/name="permission" value="[^"]+" checked/g)).toBeNull();
    const first = await (await pending.approve("context:read", "offline_access"))();
    expect(first.status).toBe(200);
    expect(String(decodeJwt(first.access!).scope).split(" ").sort()).toEqual(["context:read", "offline_access", "openid"]);
    expect(await w.tools(first.access!)).toEqual(["read_note"]);
    const rotated = await w.refresh(first.refresh!);
    expect(rotated.status).toBe(200);
    expect(rotated.refresh).toBeTruthy();
    const gid = decodeJwt(first.access!).mcpGrant;
    expect(gid).toMatch(/^[0-9a-f]{32}$/);
    expect(decodeJwt(rotated.access!).mcpGrant).toBe(gid);
    const lifetime = w.env.sqlite.prepare("select expiresAt from mcpOAuthGrant where id=?").get(gid as string) as { expiresAt: number };
    expect(lifetime.expiresAt).toBeGreaterThan(Date.now() / 1000 + 86400);
    expect(await w.tools(rotated.access!)).toEqual(["read_note"]);
    expect((await w.refresh(rotated.refresh!, "context:write")).status).toBe(400);
  });

  it("replaces prior consent, narrows live access and ends old refresh grants and pending codes", async () => {
    const w = await world();
    const all = ["context:read", "context:write", "offline_access"];
    const first = await (await (await w.open()).approve(...all))();
    expect(await w.tools(first.access!)).toEqual(["read_note", "write_note"]);
    const pending = await (await w.open()).approve(...all);
    const smaller = await w.open();
    expect(smaller.html).toContain("replaces your previous permissions");
    for (const s of all) expect(smaller.html).toContain(`name="permission" value="${s}" checked`);
    expect(smaller.html).not.toContain('name="permission" value="events:read" checked');
    const latest = await (await smaller.approve("context:read"))();
    expect(latest.status).toBe(200);
    expect(latest.refresh).toBeUndefined();
    expect(await w.tools(first.access!)).toEqual(["read_note"]);
    expect(await w.tools(latest.access!)).toEqual(["read_note"]);
    expect(await w.refresh(first.refresh!)).toMatchObject({ status: 400, error: "invalid_grant" });
    expect(await pending()).toMatchObject({ status: 400, error: "invalid_grant" });
  });

  it("never restores a withdrawn scope on an earlier code, access token or refresh family", async () => {
    const w = await world();
    const full = ["context:read", "context:write", "offline_access"];
    const issue = async (...permissions: string[]) => (await (await w.open()).approve(...permissions))();
    const before = await issue(...full);
    const other = await issue("context:read", "offline_access");
    const all = await issue(...full);
    const pending = await (await w.open()).approve(...full);
    expect(await w.tools(before.access!)).toEqual(["read_note"]);
    expect(await w.tools(other.access!)).toEqual(["read_note"]);
    expect(await w.tools(all.access!)).toEqual(["read_note", "write_note"]);
    await issue("context:write", "offline_access");
    const restored = await issue(...full);
    expect(await w.tools(restored.access!)).toEqual(["read_note", "write_note"]);
    expect(await w.tools(before.access!)).toEqual([]);
    expect(await w.tools(other.access!)).toEqual([]);
    expect(await w.tools(all.access!)).toEqual(["write_note"]);
    expect(await pending()).toMatchObject({ status: 400, error: "invalid_grant" });
    for (const old of [before, other, all]) {
      expect(await w.refresh(old.refresh!)).toMatchObject({ status: 400, error: "invalid_grant" });
    }
    const renewed = await w.refresh(restored.refresh!);
    expect(renewed.status).toBe(200);
    expect(await w.tools(renewed.access!)).toEqual(["read_note", "write_note"]);
    w.env.sqlite.prepare("delete from oauthConsent where clientId=?").run(w.client_id);
    expect(w.env.sqlite.prepare("select count(*) n from mcpOAuthGrant").get()).toEqual({ n: 0 });
    const reconnected = await issue(...full);
    expect(await w.tools(reconnected.access!)).toEqual(["read_note", "write_note"]);
    for (const old of [before, other, all, restored, renewed]) expect((await w.catalog(old.access!)).status).toBe(401);
  });

  it("prunes expired authorizations in bounded batches and rejects a missing grant", async () => {
    const w = await world();
    const a = await (await (await w.open()).approve("context:read"))();
    const b = await (await (await w.open()).approve("context:read"))();
    const { sqlite, auth } = w.env;
    expect(await w.tools(a.access!)).toEqual(["read_note"]);
    sqlite.exec("update mcpOAuthGrant set expiresAt=1");
    for (const token of [a.access!, b.access!]) expect((await w.catalog(token)).status).toBe(401);
    for (const n of [1, 1, 0]) {
      const result = await runRetention((await auth.$context).adapter, auth.security, { batch: 1 });
      expect(result.mcpAuthorizations).toBe(n);
    }
    expect((await w.catalog(a.access!)).status).toBe(401);
  });

  it("keeps only continuously granted permissions over all 4,096 four-step histories", async () => {
    const w = await world();
    const { sqlite, auth } = w.env;
    const db = auth.security.db;
    const optional = ["context:read", "context:write", "offline_access"];
    const masks = Array.from({ length: 8 }, (_, mask) => optional.filter((_, i) => mask & (1 << i)));
    const saved = masks.map(values => JSON.stringify(["openid", ...values]));
    const set = sqlite.prepare("update oauthConsent set scopes=? where clientId=?");
    const identify = sqlite.prepare("select codeHash from mcpOAuthGrant where id=?");
    const observed: string[] = [];
    const counts = [0, 0, 0, 0];
    for (let first = 0; first < 8; first++) {
      const issued = await (await (await w.open()).approve(...masks[first]!))();
      expect(issued.status).toBe(200);
      const claims = decodeJwt(issued.access!);
      const { codeHash } = identify.get(claims.mcpGrant as string) as { codeHash: string };
      for (let later = 0; later < 512; later++) {
        const second = later & 7, third = (later >> 3) & 7, fourth = later >> 6;
        const at = first + 8 * later;
        sqlite.exec("savepoint history");
        try {
          for (const mask of [second, third, fourth]) set.run(saved[mask], w.client_id);
          const { subject } = await resolveAuthority(db, claims, auth.accessKeyCheck);
          const actual = optional.reduce((n, s, i) => subject.scopes.includes(s) ? n | (1 << i) : n, 0);
          // Check that an earlier authorization still qualifies only if
          // every later change added permissions or kept them the same.
          const bound = await mcpConsentGrant(db, w.acme.owner.id, w.acme.id, w.client_id,
            ["openid", ...masks[first]!], false, codeHash);
          const renew = bound?.mcpGrant === claims.mcpGrant;
          const expected = first & second & third & fourth;
          const survives = !(first & ~second || second & ~third || third & ~fourth);
          if (actual !== expected || renew !== survives) throw new Error(`consent history ${at} disagrees with the reference`);
          const flags = actual | (renew ? 8 : 0);
          observed[at] = flags.toString(16);
          for (let i = 0; i < 4; i++) if (flags & (1 << i)) counts[i] = counts[i]! + 1;
        } finally {
          sqlite.exec("rollback to history; release history");
        }
      }
    }
    expect(observed.join("")).toHaveLength(4096);
    expect(counts).toEqual([256, 256, 256, 125]);
    if (process.env.MCP_EVIDENCE === "1") {
      console.log("MCP_CONSENT_HISTORIES " + JSON.stringify({ optional, observed: observed.join("") }));
    }
  }, 60_000);

  it("allows sign-in alone, leaves a denial unchanged and refuses a stale page for the same registration", async () => {
    const w = await world();
    const old = await w.open();
    const connect = await w.open();
    const first = await (await connect.approve())();
    expect(decodeJwt(first.access!).scope).toBe("openid");
    expect([decodeJwt(first.access!).aud].flat()).toContain(MCP_AUDIENCE);
    expect(first.refresh).toBeUndefined();
    expect(await w.tools(first.access!)).toEqual([]);
    expect((await old.submit(old.fields(["context:write"]))).status).toBe(400);
    const before = w.stored();
    const deny = await w.open();
    const res = await deny.submit(deny.fields(["offline_access", "context:write"], "false"));
    expect(res.status).toBe(303);
    expect(new URL(res.headers.get("location")!).searchParams.get("error")).toBe("access_denied");
    expect(w.stored()).toEqual(before);
  });

  it("refuses changed registration, workspace, optional scopes, duplicate fields and unsigned reviews", async () => {
    const w = await world();
    const step = await w.open("openid context:read");
    const changed = new URL(step.url);
    changed.searchParams.set("scope", "openid context:write");
    expect((await w.browser.fetch(changed.href)).status).toBe(400);
    const simple = () => step.fields(["context:read"]);
    for (const key of ["oauth_query", "mcp_review", "accept"]) {
      const missing = simple(), repeated = simple();
      missing.delete(key);
      repeated.append(key, repeated.get(key)!);
      for (const form of [missing, repeated]) expect((await step.submit(form)).status).toBe(400);
    }
    for (const bad of [["context:read", "context:read"], ["events:read"], ["openid"], ["offline_access"], ["unknown"]]) {
      expect((await step.submit(step.fields(bad))).status).toBe(400);
    }
    expect((await step.submit(simple(), "https://other.example.org")).status).toBe(403);
    w.env.sqlite.prepare('update oauthClient set name=? where clientId=?').run("Changed", w.client_id);
    expect((await step.submit(simple())).status).toBe(400);
    const latest = await w.open();
    const another = await w.env.auth.api.createOrganization({ headers: w.acme.owner.headers, body: { name: "Other", slug: "other" } });
    await w.env.auth.api.setActiveOrganization({ headers: w.acme.owner.headers, body: { organizationId: another!.id } });
    const switched = await latest.submit(latest.fields(["context:read"]));
    expect(switched.status).toBe(400);
    expect(await switched.text()).not.toContain("Allow selected");
    expect(w.stored()).toEqual([]);
  });

  it("compares registration and grant revision at the actual consent write", async () => {
    const w = await world();
    const { sqlite, auth } = w.env;
    const handler = auth.handler.bind(auth);
    const between = async (change: () => unknown) => {
      const page = await w.open();
      const hook = vi.spyOn(auth, "handler").mockImplementationOnce(req => {
        expect(new URL(req.url).pathname).toBe("/oauth2/consent");
        change();
        return handler(req);
      });
      try {
        const response = await page.submit(page.fields(["context:write"]));
        expect(hook).toHaveBeenCalledOnce();
        expect(response.status).toBe(400);
        expect(await response.text()).not.toContain("Allow selected");
      } finally {
        hook.mockRestore();
      }
    };
    const rename = () => sqlite.prepare("update oauthClient set name=name||'x' where clientId=?").run(w.client_id);
    await between(rename);
    expect(w.stored()).toEqual([]);
    const onlyRead = JSON.stringify(["openid", "context:read"]);
    await between(() => sqlite.prepare(`insert into oauthConsent(id,clientId,userId,referenceId,resources,scopes,createdAt,updatedAt)
      values ('winner',?,?,?,?,?,?,?)`).run(w.client_id, w.acme.owner.id, w.acme.id, JSON.stringify([MCP_AUDIENCE]),
        onlyRead, new Date().toISOString(), new Date().toISOString()));
    expect(w.stored()).toEqual([{ scopes: onlyRead }]);
    await between(rename);
    const aba = sqlite.prepare("update oauthConsent set scopes=? where id='winner'");
    await between(() => {
      aba.run(JSON.stringify(["openid"]));
      aba.run(onlyRead);
    });
    expect(w.stored()).toEqual([{ scopes: onlyRead }]);
    expect(sqlite.prepare("select mcpRevision from oauthConsent where id='winner'").get()).toEqual({ mcpRevision: 2 });
    await between(() => sqlite.exec("delete from oauthConsent where id='winner'"));
    expect(w.stored()).toEqual([]);
  });

  it("commits exactly one of two simultaneous decisions on each version", async () => {
    const w = await world();
    for (const version of [0, 1, 2]) {
      const [a, b] = await Promise.all([w.open(), w.open()]);
      const both = await Promise.all([a.submit(a.fields(["context:read"])), b.submit(b.fields(["context:write"]))]);
      expect(both.map(r => r.status).sort()).toEqual([303, 400]);
      const scopes = JSON.stringify(["openid", both[0]!.status === 303 ? "context:read" : "context:write"]);
      expect(w.env.sqlite.prepare("select scopes,mcpRevision from oauthConsent where clientId=?").all(w.client_id))
        .toEqual([{ scopes, mcpRevision: version }]);
    }
  });

  it("isolates provider workspace checks across concurrent requests and outside reviews", async () => {
    await Promise.all(["east", "west"].map(orgId => withConsentReview({ userId: "person", sessionId: "session", orgId }, async () => {
      await Promise.resolve();
      expect(sameConsentWorkspace("person", "session", orgId)).toBe(true);
      expect(sameConsentWorkspace("person", "session", orgId === "west" ? "east" : "west")).toBe(false);
      expect(sameConsentWorkspace("other", "session", orgId)).toBe(false);
      expect(sameConsentWorkspace("person", "other", orgId)).toBe(false);
    })));
    expect(sameConsentWorkspace("person", "session", "third")).toBe(true);
  });
});
it("ends refresh grants only for the exact consent and covers both database commit orders", async () => {
  const { env, acme, client_id } = await world();
  const db = env.sqlite;
  const mcp = "second-client", ordinary = "first-party";
  for (const id of [mcp, ordinary]) {
    db.prepare(`insert into oauthClient (id,clientId,name,redirectUris,tokenEndpointAuthMethod,softwareId)
      values (?,?,?,'["https://example.org/return"]','none',?)`).run(id, id, id, id === mcp ? null : "agents");
    db.prepare("insert into oauthClientResource(id,clientId,resourceId) values (?,?,?)").run("resource_" + id, id, MCP_AUDIENCE);
  }
  const add = db.prepare(`insert into oauthConsent(id,clientId,userId,referenceId,scopes,createdAt,updatedAt)
    values (?,?,?,?,?,1000,1000)`);
  const grant = db.prepare(`insert into mcpOAuthGrant(id,codeHash,consentId,expiresAt)
    values (?,?,?,cast(strftime('%s','now') as integer)+1200)`);
  const issue = db.prepare(`insert into oauthRefreshToken(id,token,clientId,userId,referenceId,scopes,createdAt,expiresAt,rotationReplayResponse,rotationReplayExpiresAt,authorizationCodeId)
    select ?,?,clientId,userId,referenceId,?,1000,datetime('now','+1 day'),'test replay',2000,? from oauthConsent where id=?`);
  const original = JSON.stringify(["openid", "offline_access", "events:read", "context:read"]);
  const change = db.prepare("update oauthConsent set scopes=? where id=?");
  const stored = (id: string) => db.prepare("select revoked,rotationReplayResponse from oauthRefreshToken where id=?")
    .get(id) as { revoked: string | null; rotationReplayResponse: string | null };
  const active = { revoked: null, rotationReplayResponse: "test replay" };
  const ended = undefined;
  const other = (await org(env, "other")).id;
  for (const [id, client, user, workspace] of [
    ["main", client_id, acme.owner.id, acme.id],
    ["member", client_id, acme.member.id, acme.id],
    ["workspace", client_id, acme.owner.id, other],
    ["client", mcp, acme.owner.id, acme.id],
    ["ordinary", ordinary, acme.owner.id, acme.id],
  ] as const) {
    add.run(id, client, user, workspace, original);
    if (id !== "ordinary") grant.run(id, id, id);
    issue.run(id, id, original, id, id);
    expect(stored(id)).toEqual(active);
  }
  const higher = JSON.stringify(["openid", "context:read", "offline_access", "events:read", "org:read"]);
  change.run(higher, "main");
  expect(stored("main")).toEqual(active);
  // The audit append and refresh changes are in the same transaction.
  db.exec(`create trigger stop_review before insert on auditLog when new.action='mcp_consent.changed'
    begin select raise(abort,'audit unavailable'); end`);
  expect(() => change.run(original, "main")).toThrow(/audit unavailable/);
  expect(stored("main")).toEqual(active);
  expect(db.prepare("select scopes from oauthConsent where id='main'").get()).toEqual({ scopes: higher });
  db.exec("drop trigger stop_review");
  const lower = JSON.stringify(["openid", "offline_access", "context:read"]);
  change.run(lower, "main");
  expect(stored("main")).toEqual(ended);
  issue.run("late", "late", original, "main", "main");
  expect(stored("late")).toEqual(ended);
  issue.run("late_same", "late_same", lower, "main", "main");
  expect(stored("late_same")).toEqual(ended);
  grant.run("next", "next", "main");
  issue.run("new", "new", lower, "next", "main");
  expect(stored("new")).toEqual(active);
  db.exec("delete from oauthConsent where id='main'");
  expect(stored("new")).toEqual(ended);
  change.run(lower, "ordinary");
  for (const id of ["member", "workspace", "client", "ordinary"]) expect(stored(id)).toEqual(active);
  const events = db.prepare("select action, target, detail from auditLog where action like 'mcp_consent.%' order by seq")
    .all() as { action: string; target: string; detail: string }[];
  expect(events).toHaveLength(6);
  expect(events.map(e => JSON.parse(e.detail))).toEqual([
    ...Array(4).fill({ graph: 1, optional: 3, offline: 1 }),
    { graph: 1, optional: 4, offline: 1 }, { graph: 0, optional: 2, offline: 1 },
  ]);
  expect(events.every(e => e.target === "client")).toBe(true);
});
