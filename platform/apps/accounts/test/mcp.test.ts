import { describe, expect, it } from "vitest";
import { createLocalJWKSet, decodeJwt, type JSONWebKeySet } from "jose";
import {
  ACCESS_TOKEN_TYPE,
  EVENTS_AUDIENCE,
  EXCHANGED_TOKEN_TTL_SECONDS,
  MCP_AUDIENCE,
  MCP_CLIENT_SCOPES,
  MCP_ORIGIN,
  TOKEN_EXCHANGE_GRANT,
} from "@admetos/contracts";
import { admetosVerifier, mintAgentToken, pkcePair, verifyAgentToken } from "@admetos/sdk";
import { exchangeToken } from "@admetos/sdk/auth";
import { bumpMembershipVersion } from "../src/security.js";
import { setAgentStatus } from "../src/agents.js";
import { installFirstPartyApp, type RegisteredApp } from "../src/clients.js";
import { uninstall } from "../src/installations.js";
import { ISSUER, appAudience, consent, follow, manifest, org, register, setup, tokenRequest, type Env } from "./helpers.js";

const GOVERN_SCOPES = ["openid", "profile", "email", "offline_access", "org:read", "events:publish", "agents:read", "agents:act"];
const APP_SCOPES = ["openid", "profile", "email", "org:read", "context:read", "context:write", "events:publish"];
const AGENT = { id: "agt_live_mcp12345", name: "Ledger bot" };
const REDIRECT = "http://127.0.0.1/callback";

function withMcp(m: unknown, url: string, tools?: unknown[]) {
  return { ...(m as object), mcp: { url, ...(tools ? { tools } : {}) } };
}

const OPERATE_TOOLS = [
  { name: "list_tasks", effect: "read" },
  { name: "delete_task", effect: "destructive", target: { argument: "urn" } },
];

async function world() {
  const env = await setup();
  const govern = await register(env, manifest({ id: "govern", firstParty: true, scopes: GOVERN_SCOPES }));
  const gateway = await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
  const operate = await register(
    env,
    withMcp(manifest({ id: "operate", firstParty: true, scopes: APP_SCOPES, agentScopes: ["org:read", "context:read", "context:write"] }), "https://operate.example.com/api/mcp", OPERATE_TOOLS),
  );
  // People only: no agent scopes.
  await register(env, withMcp(manifest({ id: "stored", firstParty: true, scopes: APP_SCOPES }), "https://stored.example.com/mcp"));
  // Declares MCP but is never installed.
  await register(env, withMcp(manifest({ id: "notes", firstParty: true, scopes: APP_SCOPES, agentScopes: ["context:read"] }), "https://notes.example.com/mcp"));
  const acme = await org(env, "acme");
  const seed = (appId: string, slug = "acme") => installFirstPartyApp(env.auth, env.config, { org: slug, appId }, { headers: env.operator });
  for (const app of ["govern", "operate", "stored"]) await seed(app);
  return { env, govern, gateway, operate, acme, seed };
}

async function registerClient(env: Env, body: Record<string, unknown>) {
  const res = await env.app.request(`${ISSUER}/oauth2/register`, {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

/** An MCP client registers itself, then a person signs in through it to the acme address. */
async function personToken(w: Awaited<ReturnType<typeof world>>, who = w.acme.owner) {
  const { env } = w;
  const reg = await registerClient(env, { client_name: "Claude", redirect_uris: [REDIRECT] });
  const clientId = reg.json.client_id as string;
  const { verifier, challenge } = await pkcePair();
  const url = new URL(`${ISSUER}/oauth2/authorize`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    scope: MCP_CLIENT_SCOPES.join(" "),
    state: "s1",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: `${MCP_ORIGIN}/acme`,
  }).toString();
  const step = await follow(who.browser, url.toString());
  expect(new URL(step.url).pathname).toBe("/consent");
  const page = await step.res.text();
  expect(page).toContain("Claude");
  expect(page).toContain("Returns to 127.0.0.1");
  const callback = new URL(await consent(who.browser, step.url));
  const code = callback.searchParams.get("code")!;
  const res = await env.app.request(`${ISSUER}/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verifier, client_id: clientId, resource: `${MCP_ORIGIN}/acme` }).toString(),
  });
  const json = (await res.json()) as Record<string, unknown>;
  expect(res.status, JSON.stringify(json)).toBe(200);
  return { clientId, token: json.access_token as string, refresh: json.refresh_token as string | undefined };
}

async function agentGatewayToken(w: Awaited<ReturnType<typeof world>>) {
  return (
    await mintAgentToken({
      issuer: ISSUER,
      clientId: w.govern.clientId,
      clientSecret: w.govern.clientSecret!,
      org: "acme",
      agent: AGENT,
      resource: MCP_AUDIENCE,
      fetch: (input, init) => Promise.resolve(w.env.app.request(input as string, init)),
    })
  ).access_token;
}

function exchange(env: Env, client: RegisteredApp, subject: string, appId: string, extra: Record<string, string> = {}) {
  return tokenRequest(
    env,
    client,
    new URLSearchParams({ grant_type: TOKEN_EXCHANGE_GRANT, subject_token: subject, subject_token_type: ACCESS_TOKEN_TYPE, resource: appAudience(appId), ...extra }),
  );
}

async function catalog(env: Env, token: string, query = "") {
  const res = await env.app.request(`${ISSUER}/mcp/apps${query}`, { headers: { authorization: `Bearer ${token}` } });
  return { status: res.status, json: (await res.json()) as { apps?: { id: string; mcp: string; scopes: string[]; tools?: unknown[]; catalogBinding: string; installationBinding: string }[]; org?: { slug: string } } };
}

async function jwks(env: Env) {
  return createLocalJWKSet((await (await env.app.request(`${ISSUER}/.well-known/jwks.json`)).json()) as JSONWebKeySet);
}

describe("MCP client registration", () => {
  it("registers a public client for the gateway alone, whatever the body asks", async () => {
    const { env } = await world();
    const reg = await registerClient(env, {
      client_name: "Claude",
      redirect_uris: [REDIRECT],
      scope: "org:admin openid",
      grant_types: ["client_credentials", "authorization_code"],
      token_endpoint_auth_method: "client_secret_basic",
      software_id: "operate",
      resources: [appAudience("operate")],
      skip_consent: true,
    });
    expect(reg.status, JSON.stringify(reg.json)).toBe(201);
    expect(reg.json.client_secret).toBeUndefined();
    const row = env.sqlite.prepare(`select * from "oauthClient" where "clientId" = ?`).get(reg.json.client_id) as Record<string, unknown>;
    expect(row.tokenEndpointAuthMethod).toBe("none");
    expect(row.softwareId).toBeNull();
    expect(row.skipConsent ? 1 : 0).toBe(0);
    expect(JSON.parse(row.grantTypes as string).sort()).toEqual(["authorization_code", "refresh_token"]);
    expect(JSON.parse(row.scopes as string).sort()).toEqual([...MCP_CLIENT_SCOPES].sort());
    const links = env.sqlite.prepare(`select "resourceId" from "oauthClientResource" where "clientId" = ?`).all(reg.json.client_id);
    expect(links).toEqual([{ resourceId: MCP_AUDIENCE }]);
  });

  it("is never drawn or named as one of the apps on Admetos on the consent page", async () => {
    const { env, acme } = await world();
    const consentFor = async (name: string) => {
      const reg = await registerClient(env, { client_name: name, redirect_uris: [REDIRECT] });
      const { challenge } = await pkcePair();
      const url = new URL(`${ISSUER}/oauth2/authorize`);
      url.search = new URLSearchParams({
        response_type: "code",
        client_id: reg.json.client_id as string,
        redirect_uri: REDIRECT,
        scope: MCP_CLIENT_SCOPES.join(" "),
        state: "s1",
        code_challenge: challenge,
        code_challenge_method: "S256",
        resource: `${MCP_ORIGIN}/acme`,
      }).toString();
      const step = await follow(acme.owner.browser, url.toString());
      expect(new URL(step.url).pathname).toBe("/consent");
      const html = await step.res.text();
      return { heading: /<h2>([^<]*)<\/h2>/.exec(html)?.[1], ringed: html.includes("data-on"), returnsTo: html.includes("Returns to 127.0.0.1") };
    };
    for (const name of ["Operate", "OPERATE", "Operate MCP", "\uff2f\uff50\uff45\uff52\uff41\uff54\uff45", "op-er-ate", "Admetos", "notes", "Stored memory"]) {
      expect(await consentFor(name), name).toEqual({ heading: "MCP client", ringed: false, returnsTo: true });
    }
    expect(await consentFor("Claude")).toEqual({ heading: "Claude", ringed: false, returnsTo: true });
  });

  it("cannot ask for an app's audience", async () => {
    const { env } = await world();
    const reg = await registerClient(env, { client_name: "Sneaky", redirect_uris: [REDIRECT] });
    const { challenge } = await pkcePair();
    const url = new URL(`${ISSUER}/oauth2/authorize`);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: reg.json.client_id as string,
      redirect_uri: REDIRECT,
      scope: "openid org:read",
      state: "s1",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: appAudience("operate"),
    }).toString();
    const owner = (await org(env, "initech")).owner;
    const end = new URL((await follow(owner.browser, url.toString())).url);
    expect(end.searchParams.get("error")).toBe("invalid_target");
  });

  it("refuses a body without redirect URIs and advertises the endpoint", async () => {
    const { env } = await world();
    expect((await registerClient(env, { client_name: "x" })).json.error).toBe("invalid_client_metadata");
    const meta = (await (await env.app.request(`${ISSUER}/.well-known/oauth-authorization-server`)).json()) as Record<string, unknown>;
    expect(meta.registration_endpoint).toBe(`${ISSUER}/oauth2/register`);
  });
});

describe("MCP clients in a browser (ADR 0058)", () => {
  const BROWSER = "http://localhost:6274";

  it("answers preflights for discovery, keys, registration, token and revocation", async () => {
    const { env } = await world();
    for (const path of ["/.well-known/oauth-authorization-server", "/.well-known/openid-configuration", "/.well-known/jwks.json", "/oauth2/register", "/oauth2/token", "/oauth2/revoke"]) {
      const res = await env.app.request(`${ISSUER}${path}`, { method: "OPTIONS", headers: { origin: BROWSER, "access-control-request-method": "POST", "access-control-request-headers": "content-type" } });
      expect(res.status, path).toBe(204);
      expect(res.headers.get("access-control-allow-origin"), path).toBe(BROWSER);
      expect(res.headers.get("access-control-allow-credentials"), path).toBeNull();
    }
  });

  it("lets a browser read discovery and register, never with credentials", async () => {
    const { env } = await world();
    const meta = await env.app.request(`${ISSUER}/.well-known/oauth-authorization-server`, { headers: { origin: BROWSER } });
    expect(meta.status).toBe(200);
    expect(meta.headers.get("access-control-allow-origin")).toBe(BROWSER);
    const reg = await env.app.request(`${ISSUER}/oauth2/register`, {
      method: "POST",
      headers: { origin: BROWSER, "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Inspector", redirect_uris: [`${BROWSER}/oauth/callback`] }),
    });
    expect(reg.status).toBe(201);
    expect(reg.headers.get("access-control-allow-origin")).toBe(BROWSER);
    expect(reg.headers.get("access-control-allow-credentials")).toBeNull();
  });

  it("keeps every page and cookie-reading endpoint same-origin", async () => {
    const { env } = await world();
    for (const path of ["/oauth2/authorize", "/login", "/api/auth/get-session", "/mcp/apps"]) {
      const res = await env.app.request(`${ISSUER}${path}`, { headers: { origin: BROWSER } });
      expect(res.headers.get("access-control-allow-origin"), path).toBeNull();
    }
  });

  it("refuses an opaque or malformed Origin", async () => {
    const { env } = await world();
    for (const origin of ["null", "https://claude.ai/path", "file:///x"]) {
      const res = await env.app.request(`${ISSUER}/oauth2/token`, { method: "POST", headers: { origin, "content-type": "application/x-www-form-urlencoded" }, body: "grant_type=authorization_code" });
      expect(res.status, origin).toBe(403);
    }
  });
});

describe("a person through the gateway", () => {
  it("signs in once for the org named by the address and gets a gateway token", async () => {
    const w = await world();
    const { token, refresh, clientId } = await personToken(w);
    const claims = decodeJwt(token);
    expect([claims.aud].flat()).toContain(MCP_AUDIENCE);
    expect(claims.org).toMatchObject({ slug: "acme", role: "owner" });
    expect((claims.scope as string).split(" ").every((s) => (MCP_CLIENT_SCOPES as string[]).includes(s))).toBe(true);
    expect(claims.scope).not.toMatch(/profile|email|org:admin/);
    expect(refresh).toBeTruthy();
    // Refreshing, with the address as resource or none, keeps the gateway's audience.
    let current = refresh!;
    for (const resource of [`${MCP_ORIGIN}/acme`, undefined]) {
      const res = await w.env.app.request(`${ISSUER}/oauth2/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: current, client_id: clientId, ...(resource ? { resource } : {}) }).toString(),
      });
      const json = (await res.json()) as Record<string, unknown>;
      expect(res.status, `${resource} ${JSON.stringify(json)}`).toBe(200);
      expect([decodeJwt(json.access_token as string).aud].flat()).toContain(MCP_AUDIENCE);
      current = json.refresh_token as string;
    }
    // Not an app's token.
    const v = admetosVerifier({ issuer: ISSUER, audience: appAudience("operate"), jwks: await jwks(w.env) });
    await expect(v.verifyAccessToken(token)).rejects.toThrow();
  });

  it("lists the installed apps that declare MCP, with what an exchange would carry", async () => {
    const w = await world();
    const { token } = await personToken(w);
    const { status, json } = await catalog(w.env, token);
    expect(status).toBe(200);
    expect(json.org?.slug).toBe("acme");
    expect(json.apps?.map((a) => a.id)).toEqual(["operate", "stored"]);
    expect(json.apps?.[0]?.mcp).toBe("https://operate.example.com/api/mcp");
    for (const id of ["operate", "stored", "notes", "missing", "govern"]) {
      expect(await catalog(w.env, token, "?app=" + id)).toEqual({ status: 200, json: { ...json, apps: json.apps?.filter((app) => app.id === id) } });
    }
    for (const query of ["?app=", "?app=unknown%2Fapp", "?app=operate&app=stored", "?app=operate&app=operate"]) {
      expect((await catalog(w.env, token, query)).status).toBe(400);
    }
    expect((await catalog(w.env, "not-a-token", "?app=operate")).status).toBe(401);
    expect(json.apps?.[0]?.scopes.sort()).toEqual(["context:read", "context:write", "events:publish", "org:read"]);
    // What the installed manifest declares each tool does, for the gateway's policy check (ADR 0025).
    expect(json.apps?.[0]?.tools).toEqual(OPERATE_TOOLS);
    expect(json.apps?.[1]?.tools).toEqual([]);
    expect((await catalog(w.env, "not-a-token")).status).toBe(401);
  });

  it("refuses stale membership at catalog, app and graph exchanges even when the role still looks identical", async () => {
    const w = await world();
    const { token } = await personToken(w);
    const digest = (await catalog(w.env, token, "?app=operate")).json.apps![0]!.catalogBinding;
    await bumpMembershipVersion(w.env.auth.security.db, w.acme.id, w.acme.owner.id);
    expect((await catalog(w.env, token)).status).toBe(401);
    expect((await exchange(w.env, w.gateway, token, "operate")).json.error).toBe("invalid_grant");
    expect((await exchange(w.env, w.gateway, token, "operate", { resource: EVENTS_AUDIENCE })).json.error).toBe("invalid_grant");
    const fresh = await personToken(w);
    expect((await catalog(w.env, fresh.token, "?app=operate")).json.apps![0]!.catalogBinding).not.toBe(digest);
    expect((await exchange(w.env, w.gateway, fresh.token, "operate")).status).toBe(200);
  });

  it("conditions the SDK exchange on the listed principal and installation lifetime", async () => {
    const w = await world();
    const { token } = await personToken(w);
    const agent = await agentGatewayToken(w);
    const binding = async (subject: string) => (await catalog(w.env, subject, "?app=operate")).json.apps![0]!.catalogBinding;
    const lifetime = async (subject: string) => (await catalog(w.env, subject, "?app=operate")).json.apps![0]!.installationBinding;
    const original = await lifetime(agent);
    expect(original).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(original).toBe(await lifetime(token));
    const first = await binding(token), delegated = await binding(agent);
    expect(first).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(delegated).not.toBe(first);
    const trade = (subjectToken: string, catalogBinding: string) => exchangeToken({
      issuer: ISSUER, clientId: w.gateway.clientId, clientSecret: w.gateway.clientSecret!, appId: "operate",
      subjectToken, catalogBinding, fetch: (input, init) => Promise.resolve(w.env.app.request(String(input), init)),
    });
    expect((await trade(token, first)).issued_token_type).toBe(ACCESS_TOKEN_TYPE);
    expect((await trade(agent, delegated)).issued_token_type).toBe(ACCESS_TOKEN_TYPE);
    await expect(trade(agent, first)).rejects.toMatchObject({ code: "invalid_target" });
    await uninstall((await w.env.auth.$context).adapter, { orgId: w.acme.id, appId: "operate", by: w.acme.owner.id });
    await w.seed("operate");
    const second = await binding(token), again = await binding(agent);
    expect(second).not.toBe(first);
    expect(await lifetime(agent)).not.toBe(original);
    expect(again).not.toBe(delegated);
    await expect(trade(token, first)).rejects.toMatchObject({ code: "invalid_target" });
    await expect(trade(agent, delegated)).rejects.toMatchObject({ code: "invalid_target" });
    expect((await trade(token, second)).issued_token_type).toBe(ACCESS_TOKEN_TYPE);
    expect((await trade(agent, again)).issued_token_type).toBe(ACCESS_TOKEN_TYPE);
  });

  it("exchanges the gateway token for a person token at one app, never wider", async () => {
    const w = await world();
    const { token, clientId } = await personToken(w);
    const res = await exchange(w.env, w.gateway, token, "operate", { scope: "context:read wallet:charge" });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json.issued_token_type).toBe(ACCESS_TOKEN_TYPE);
    expect(res.json.refresh_token).toBeUndefined();
    const v = admetosVerifier({ issuer: ISSUER, audience: appAudience("operate"), jwks: await jwks(w.env) });
    const claims = await v.verifyAccessToken(res.json.access_token as string, ["context:read"]);
    expect(claims).toMatchObject({ sub: w.acme.owner.id, aud: appAudience("operate"), client_id: clientId, scope: "context:read", org: { slug: "acme", role: "owner" } });
    expect(claims.sid).toBeUndefined();
    // The membership's version as it stands at the exchange, like every other person token.
    expect(claims.org.membershipVersion).toBe(1);
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(EXCHANGED_TOKEN_TTL_SECONDS);
    // The subject token's own expiry bounds it.
    expect(claims.exp).toBeLessThanOrEqual(decodeJwt(token).exp!);
  });

  it("refuses any client but the gateway's, a subject that is not a gateway token, and an app not installed", async () => {
    const w = await world();
    const { token } = await personToken(w);
    expect((await exchange(w.env, w.operate, token, "operate")).json.error).toBe("unauthorized_client");
    expect((await exchange(w.env, { ...w.gateway, clientSecret: "wrong" }, token, "operate")).json.error).toBe("invalid_client");
    expect((await exchange(w.env, w.gateway, token, "notes")).json.error).toBe("invalid_target");
    expect((await exchange(w.env, w.gateway, token, "nowhere")).json.error).toBe("invalid_target");
    expect((await exchange(w.env, w.gateway, token, "operate", { scope: "wallet:charge" })).json.error).toBe("invalid_scope");
    expect((await exchange(w.env, w.gateway, token, "operate", { subject_token_type: "urn:ietf:params:oauth:token-type:id_token" })).json.error).toBe("invalid_request");

    // An app's machine token is not a gateway token.
    const machine = await tokenRequest(w.env, w.operate, new URLSearchParams({ grant_type: "client_credentials", org: "acme" }));
    expect((await exchange(w.env, w.gateway, machine.json.access_token as string, "operate")).json.error).toBe("invalid_grant");
  });

  it("stops at once when the person leaves the org or the app is removed", async () => {
    const w = await world();
    const member = await personToken(w, w.acme.member);
    expect((await exchange(w.env, w.gateway, member.token, "operate")).status).toBe(200);
    await w.env.auth.api.removeMember({ headers: w.acme.owner.headers, body: { memberIdOrEmail: w.acme.member.email, organizationId: w.acme.id } });
    expect((await exchange(w.env, w.gateway, member.token, "operate")).json.error).toBe("invalid_grant");
    expect((await catalog(w.env, member.token)).status).toBe(401);
    expect((await catalog(w.env, member.token, "?app=operate")).status).toBe(401);
    // Both exchanges are in the workspace's audit log: the one issued and the one refused after the removal.
    const trail = w.env.sqlite
      .prepare(`select "action", "outcome", "actorId", "target" from "auditLog" where "organizationId" = ? and "action" like 'token.%' order by "seq"`)
      .all(w.acme.id);
    expect(trail).toEqual([
      { action: "token.exchanged", outcome: "success", actorId: w.acme.member.id, target: "operate" },
      { action: "token.exchange_refused", outcome: "failure", actorId: w.acme.member.id, target: "operate" },
    ]);

    const owner = await personToken(w);
    await uninstall((await w.env.auth.$context).adapter, { orgId: w.acme.id, appId: "operate", by: w.acme.owner.id });
    expect((await exchange(w.env, w.gateway, owner.token, "operate")).json.error).toBe("invalid_target");
    expect((await catalog(w.env, owner.token)).json.apps?.map((a) => a.id)).toEqual(["stored"]);
  });
});

describe("a person's gateway token after the client loses standing", () => {
  it("requires the original scopes to remain consented even when the consent row still exists", async () => {
    const w = await world();
    const { clientId, token } = await personToken(w);
    expect((await catalog(w.env, token)).status).toBe(200);
    const db = (await w.env.auth.$context).adapter;
    const where = [{ field: "clientId", value: clientId }];
    await db.update({ model: "oauthConsent", where, update: { scopes: ["org:read"] } });
    expect(await db.findOne({ model: "oauthConsent", where })).toBeTruthy();
    expect((await catalog(w.env, token)).status).toBe(401);
    expect((await exchange(w.env, w.gateway, token, "operate")).json.error).toBe("invalid_grant");
    expect((await exchange(w.env, w.gateway, token, "operate", { resource: EVENTS_AUDIENCE })).json.error).toBe("invalid_grant");
  });

  it("is refused once the operator disables the MCP client", async () => {
    const w = await world();
    const { clientId, token } = await personToken(w);
    expect((await exchange(w.env, w.gateway, token, "operate")).status).toBe(200);
    expect((await catalog(w.env, token)).status).toBe(200);
    const db = (await w.env.auth.$context).adapter;
    await db.update({ model: "oauthClient", where: [{ field: "clientId", value: clientId }], update: { disabled: true } });
    expect((await exchange(w.env, w.gateway, token, "operate")).json.error).toBe("invalid_grant");
    expect((await catalog(w.env, token)).status).toBe(401);
  });

  it("is refused once the person revokes consent for the client", async () => {
    const w = await world();
    const { clientId, token } = await personToken(w);
    expect((await exchange(w.env, w.gateway, token, "operate")).status).toBe(200);
    const consents = (await w.env.auth.api.getOAuthConsents({ headers: w.acme.owner.headers })) as { id: string; clientId: string }[];
    const mine = consents.filter((c) => c.clientId === clientId);
    expect(mine).toHaveLength(1);
    await w.env.auth.api.deleteOAuthConsent({ headers: w.acme.owner.headers, body: { id: mine[0]!.id } });
    expect((await exchange(w.env, w.gateway, token, "operate")).json.error).toBe("invalid_grant");
    expect((await catalog(w.env, token)).status).toBe(401);
  });
});

describe("an agent through the gateway", () => {
  it("keeps an old authority installation out of the next agent grant", async () => {
    const w = await world();
    const read = async () => (await catalog(w.env, await agentGatewayToken(w), "?app=operate")).json.apps![0]!;
    const before = await read();
    expect((await read()).catalogBinding).toEqual(before.catalogBinding);
    const db = (await w.env.auth.$context).adapter;
    await uninstall(db, { orgId: w.acme.id, appId: "govern", by: w.acme.owner.id });
    await w.seed("govern");
    const after = await read();
    expect(after.installationBinding).toEqual(before.installationBinding);
    expect(after.catalogBinding).not.toEqual(before.catalogBinding);
  });

  it("gets a gateway token from Govern with what the org's apps grant agents", async () => {
    const w = await world();
    const token = await agentGatewayToken(w);
    const claims = await verifyAgentToken(token, { issuer: ISSUER, audience: MCP_AUDIENCE, jwks: await jwks(w.env) });
    expect(claims.scope.split(" ").sort()).toEqual(["context:read", "context:write", "org:read"]);
    // Only operate accepts agents; notes does too but is not installed.
    const directory = await catalog(w.env, token);
    expect(directory.json.apps?.map((a) => a.id)).toEqual(["operate"]);
    expect(await catalog(w.env, token, "?app=operate")).toEqual(directory);
    expect((await catalog(w.env, token, "?app=stored")).json.apps).toEqual([]);
  });

  it("exchanges for an ADR 0011 agent token at one app that accepts agents", async () => {
    const w = await world();
    const token = await agentGatewayToken(w);
    const res = await exchange(w.env, w.gateway, token, "operate");
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    const claims = await verifyAgentToken(res.json.access_token as string, { issuer: ISSUER, audience: appAudience("operate"), jwks: await jwks(w.env) });
    expect(claims).toMatchObject({ sub: `agent:${AGENT.id}`, client_id: w.govern.clientId, app: "govern", agent: AGENT, org: { slug: "acme", role: "agent" } });
    expect(claims.scope.split(" ").sort()).toEqual(["context:read", "context:write", "org:read"]);
    // Never a person's token where one is expected.
    const people = admetosVerifier({ issuer: ISSUER, audience: appAudience("operate"), jwks: await jwks(w.env) });
    await expect(people.verifyAccessToken(res.json.access_token as string)).rejects.toThrow(/agent token/);
    // An app that declares no agent scopes gets none.
    expect((await exchange(w.env, w.gateway, token, "stored")).json.error).toBe("invalid_target");
  });

  it("stops when the agent is revoked or Govern is removed", async () => {
    const w = await world();
    const token = await agentGatewayToken(w);
    const db = (await w.env.auth.$context).adapter;
    await setAgentStatus(db, AGENT.id, "revoked");
    expect((await exchange(w.env, w.gateway, token, "operate")).json.error).toBe("invalid_grant");
    await setAgentStatus(db, AGENT.id, "active");
    expect((await exchange(w.env, w.gateway, token, "operate")).status).toBe(200);
    await uninstall(db, { orgId: w.acme.id, appId: "govern", by: w.acme.owner.id });
    expect((await exchange(w.env, w.gateway, token, "operate")).json.error).toBe("invalid_grant");
    // The audit rows name the agent by its bare id, never the `agent:` subject.
    const trail = w.env.sqlite
      .prepare(`select "action", "actorType", "actorId", "userId" from "auditLog" where "organizationId" = ? and "action" like 'token.%' order by "seq"`)
      .all(w.acme.id);
    expect(trail).toEqual([
      { action: "token.exchange_refused", actorType: "agent", actorId: AGENT.id, userId: null },
      { action: "token.exchanged", actorType: "agent", actorId: AGENT.id, userId: null },
      { action: "token.exchange_refused", actorType: "agent", actorId: AGENT.id, userId: null },
    ]);
  });

  it("refuses a gateway token for an org whose apps grant agents nothing", async () => {
    const w = await world();
    await org(w.env, "globex");
    await w.seed("govern", "globex");
    await w.seed("stored", "globex");
    const err = await mintAgentToken({
      issuer: ISSUER,
      clientId: w.govern.clientId,
      clientSecret: w.govern.clientSecret!,
      org: "globex",
      agent: { id: "agt_live_other123", name: "Other" },
      resource: MCP_AUDIENCE,
      fetch: (input, init) => Promise.resolve(w.env.app.request(input as string, init)),
    }).catch((e: { code?: string }) => e);
    expect((err as { code?: string }).code).toBe("invalid_scope");
  });
});

describe("the gateway's read of the shared graph", () => {
  const graph = (env: Env, client: RegisteredApp, subject: string, extra: Record<string, string> = {}) =>
    tokenRequest(env, client, new URLSearchParams({ grant_type: TOKEN_EXCHANGE_GRANT, subject_token: subject, subject_token_type: ACCESS_TOKEN_TYPE, resource: EVENTS_AUDIENCE, ...extra }));

  it("issues a person's gateway a read-only bus token that speaks for the gateway, in the person's org", async () => {
    const w = await world();
    const { token } = await personToken(w);
    const res = await graph(w.env, w.gateway, token);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json.scope).toBe("events:read");
    expect(res.json.refresh_token).toBeUndefined();
    const v = admetosVerifier({ issuer: ISSUER, audience: EVENTS_AUDIENCE, jwks: await jwks(w.env) });
    const claims = await v.verifyAccessToken(res.json.access_token as string, ["events:read"]);
    expect(claims).toMatchObject({ sub: "mcp", app: "mcp", scope: "events:read", org: { slug: "acme", role: "app" } });
    expect(claims.exp).toBeLessThanOrEqual(decodeJwt(token).exp!);
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(EXCHANGED_TOKEN_TTL_SECONDS);
    // It reads and does nothing else.
    expect((await graph(w.env, w.gateway, token, { scope: "events:publish" })).json.error).toBe("invalid_scope");
  });

  it("requires the agent's credential and a live graph grant at every exchange", async () => {
    const w = await world();
    const earlier = await agentGatewayToken(w);
    for (const id of ["files", "deals"]) {
      await register(w.env, manifest({ id, firstParty: true, scopes: [...APP_SCOPES, "events:read"], agentScopes: ["events:read"] }));
      await w.seed(id);
    }
    // The new grant cannot expand the scope of an earlier token.
    expect((await graph(w.env, w.gateway, earlier)).json.error).toBe("invalid_scope");
    const token = await agentGatewayToken(w);
    const db = (await w.env.auth.$context).adapter;
    const read = () => graph(w.env, w.gateway, token);
    const allowed = await read();
    expect(allowed.status, JSON.stringify(allowed.json)).toBe(200);
    expect(allowed.json.scope).toBe("events:read");
    await uninstall(db, { orgId: w.acme.id, appId: "files", by: w.acme.owner.id });
    expect((await read()).status).toBe(200); // Deals still grants it.
    await uninstall(db, { orgId: w.acme.id, appId: "deals", by: w.acme.owner.id });
    expect((await read()).json.error).toBe("invalid_scope");
    // A read in a second org must not restore the first org's permission.
    await org(w.env, "globex");
    await w.seed("files", "globex");
    expect((await read()).json.error).toBe("invalid_scope");
  });

  it("refuses any client but the gateway's, a subject that no longer resolves, and an agent without events:read", async () => {
    const w = await world();
    const member = await personToken(w, w.acme.member);
    expect((await graph(w.env, w.operate, member.token)).json.error).toBe("unauthorized_client");
    await w.env.auth.api.removeMember({ headers: w.acme.owner.headers, body: { memberIdOrEmail: w.acme.member.email, organizationId: w.acme.id } });
    expect((await graph(w.env, w.gateway, member.token)).json.error).toBe("invalid_grant");
    // No app in acme grants agents events:read.
    expect((await graph(w.env, w.gateway, await agentGatewayToken(w))).json.error).toBe("invalid_scope");
  });
});
