import { gatewayRequest } from "../src/mcp-gateway-binding.js";
import { describe, expect, it, vi } from "vitest";
import { base64url, createLocalJWKSet, decodeJwt, decodeProtectedHeader, jwtVerify, type JSONWebKeySet } from "jose";
import {
  ACCESS_TOKEN_TYPE,
  EVENTS_AUDIENCE, MCP_GRAPH_AUDIENCE, MCP_GRAPH_TTL_SECONDS, mcpGraphPermit, mcpGraphRoute,
  EXCHANGED_TOKEN_TTL_SECONDS,
  MCP_ACCESS_KEY_GRANT,
  MCP_AUDIENCE,
  MCP_DISCOVERY_RESOURCE,
  MCP_DISCOVERY_TYPE,
  McpDiscoveryEnvelope,
  mcpPermit, mcpApprovedChangePermit, mcpLimitedChangePermit, mcpDigest,
  mcpIssuedPermit, mcpListRequest, mcpListCatalog, mcpChangeListRequest, mcpDefinitionDigest, MCP_DEFINITION_META, IDEMPOTENCY_META,
  type McpProduct,
  MCP_CLIENT_SCOPES,
  MCP_ORIGIN,
  MCP_STATELESS_VERSION,
  TOKEN_EXCHANGE_GRANT,
} from "@admetos/contracts";
import { admetosVerifier, mintAgentToken, pkcePair, verifyAgentToken } from "@admetos/sdk";
import type { CatalogEntry } from "../src/mcp-directory.js";
import { agentState } from "../src/mcp-identity.js";
import { setAgentStatus } from "../src/agents.js";
import { installFirstPartyApp, type RegisteredApp } from "../src/clients.js";
import { uninstall } from "../src/installations.js";
import { ISSUER, appAudience, consent, follow, manifest, org, person as newPerson, register, setup, tokenRequest, type Env } from "./helpers.js";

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

async function world(mcpOrigin: string = MCP_ORIGIN, publicRecheck: "read" | "compare" = "compare") {
  const env = await setup({ mcpOrigin, keyRecheck: "compare", publicRecheck });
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
  return { env, govern, gateway, operate, acme, seed, mcpOrigin };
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
    resource: `${w.mcpOrigin}/acme`,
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
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verifier, client_id: clientId, resource: `${w.mcpOrigin}/acme` }).toString(),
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

async function catalog(env: Env, token: string) {
  const res = await env.app.request(`${ISSUER}/mcp/apps`, { headers: { authorization: `Bearer ${token}` } });
  return { status: res.status, json: (await res.json()) as { apps?: { id: string; mcp: string; scopes: string[]; tools?: unknown[] }[]; org?: { slug: string } } };
}

function privateCatalog(env: Env, token: string, params = "app=operate&access=1") {
  const request = new Request(ISSUER + "/mcp/apps?" + params, { headers: { authorization: "Admetos-Subject " + token } });
  return gatewayRequest(request, ISSUER, async () => env.app.request(request));
}

function privateExchange(env: Env, gateway: RegisteredApp, token: string, app = "operate", binding?: string) {
  const request = new Request(ISSUER + "/oauth2/token", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization: "Basic " + btoa(gateway.clientId + ":" + gateway.clientSecret),
    },
    body: new URLSearchParams({
      grant_type: TOKEN_EXCHANGE_GRANT, subject_token: token, subject_token_type: ACCESS_TOKEN_TYPE, resource: appAudience(app),
      ...(binding && { admetos_mcp: binding }),
    }),
  });
  return gatewayRequest(request, ISSUER, async () => env.app.request(request));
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
      return { heading: /<h2[^>]* id="client-h">([^<]*)</.exec(html)?.[1]?.trim(), ringed: html.includes("data-on"), returnsTo: html.includes("Returns to 127.0.0.1") };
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
  it.each([MCP_ORIGIN, ISSUER + "/mcp/workspaces"])("signs in once and refreshes for the org at %s", async (base) => {
    const w = await world(base);
    const { token, refresh, clientId } = await personToken(w);
    const claims = decodeJwt(token);
    expect([claims.aud].flat()).toContain(MCP_AUDIENCE);
    expect(claims.org).toMatchObject({ slug: "acme", role: "owner" });
    expect((claims.scope as string).split(" ").every((s) => (MCP_CLIENT_SCOPES as string[]).includes(s))).toBe(true);
    expect(claims.scope).not.toMatch(/profile|email|org:admin/);
    expect(refresh).toBeTruthy();
    const { status, json } = await catalog(w.env, token);
    expect(status).toBe(200);
    expect(json.org?.slug).toBe("acme");
    // Refreshing, with the address as resource or none, keeps the gateway's audience.
    let current = refresh!;
    for (const resource of [`${w.mcpOrigin}/acme`, undefined]) {
      const res = await w.env.app.request(`${ISSUER}/oauth2/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: current, client_id: clientId, ...(resource ? { resource } : {}) }).toString(),
      });
      const json = (await res.json()) as Record<string, unknown>;
      expect(res.status, `${resource} ${JSON.stringify(json)}`).toBe(200);
      const rotated = decodeJwt(json.access_token as string);
      expect([rotated.aud].flat()).toContain(MCP_AUDIENCE);
      expect(rotated.org).toMatchObject({ slug: "acme", role: "owner" });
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
    expect(json.apps?.[0]?.scopes.sort()).toEqual(["context:read", "context:write", "events:publish", "org:read"]);
    // What the installed manifest declares each tool does, for the gateway's policy check (ADR 0025).
    expect(json.apps?.[0]?.tools).toEqual(OPERATE_TOOLS);
    expect(json.apps?.[1]?.tools).toEqual([]);
    expect((await catalog(w.env, "not-a-token")).status).toBe(401);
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
  it("gets a gateway token from Govern with what the org's apps grant agents", async () => {
    const w = await world();
    const token = await agentGatewayToken(w);
    const claims = await verifyAgentToken(token, { issuer: ISSUER, audience: MCP_AUDIENCE, jwks: await jwks(w.env) });
    expect(claims.scope.split(" ").sort()).toEqual(["context:read", "context:write", "org:read"]);
    // Only operate accepts agents; notes does too but is not installed.
    expect((await catalog(w.env, token)).json.apps?.map((a) => a.id)).toEqual(["operate"]);
  });

  it("agrees on eight independent authority inputs across warm and cold installation snapshots", async () => {
    const { saveBoundary } = await import("../src/mcp-boundaries.js");
    const { resolveAuthority } = await import("../src/mcp.js");
    const { mcpCatalog } = await import("../src/mcp-directory.js");
    const w = await world();
    const { env, acme } = w;
    const db = env.auth.security.db;
    const app = "reviews";
    const scope = "context:read";
    const tools = Array.from({ length: 8 }, (_, i) => ({
      name: "review_" + i, effect: "read", access: { scopes: [scope], principals: ["person", "agent"] },
    }));
    const base = manifest({ id: app, firstParty: true, scopes: APP_SCOPES, agentScopes: [scope] });
    await register(env, { ...base as object, mcp: {
      url: "https://reviews.example.org/mcp", protocolVersion: MCP_STATELESS_VERSION, tools,
    } });
    await w.seed(app);
    const token = await agentGatewayToken(w);
    const payload = await verifyAgentToken(token, { issuer: ISSUER, audience: MCP_AUDIENCE, jwks: await jwks(env) });
    const client = env.sqlite.prepare(`select metadata from "oauthClient" where "softwareId" = ? and "applicationType" = 'web'`)
      .get(app) as { metadata: string };
    const restricted = JSON.parse(client.metadata);
    restricted.admetos.mcpTools[0].access.principals = ["person"];
    const registration = [JSON.stringify(restricted), client.metadata];
    const pins = registration.map(v => JSON.stringify(JSON.parse(v).admetos.mcpTools));
    const grants = [[],[scope]].map(agents => JSON.stringify({
      agents, protocolVersion: MCP_STATELESS_VERSION, url: "https://reviews.example.org/mcp", v: 1,
    }));
    const updateClient = env.sqlite.prepare(`update "oauthClient" set disabled=?, scopes=?, metadata=?
      where "softwareId"=? and "applicationType"='web'`);
    const updateInstall = env.sqlite.prepare(`update "appInstallation" set status=?, scopes=?, "mcpGrant"=?, tools=?
      where "organizationId"=? and "appId"=?`);
    const fields = ["workspace","installation","registration","installationScope","registeredScope","agentGrant","pin","declaration"];
    const observations = [];
    for (const workspace of [0,1]) {
      expect(await saveBoundary(db, acme.id, acme.owner.id, { kind: "workspace" }, workspace,
        { version: 1, mode: workspace ? "inherit" : "off" })).toBe(true);
      for (let mask = 0; mask < 128; mask++) {
        const bits = [workspace, ...Array.from({ length: 7 }, (_, i) => (mask >> i) & 1)];
        const scopes = (i: number) => JSON.stringify(bits[i] ? [scope] : []);
        updateClient.run(1 - bits[2]!, scopes(4), registration[bits[7]!]!, app);
        updateInstall.run(bits[1] ? "active" : "removed", scopes(3), grants[bits[5]!]!, pins[bits[6]!]!, acme.id, app);
        const { subject, access, products } = await resolveAuthority(db, payload, env.auth.accessKeyCheck, [app]);
        const visible = products![0]?.tools.some(t => t.name === "review_0") ?? false;
        expect(visible).toBe(bits.every(Boolean));
        expect(products).toEqual(await mcpCatalog(db, subject, access, app));
        observations.push({ bits, visible });
      }
    }
    if (process.env.MCP_EVIDENCE === "1") console.log("MCP_SNAPSHOT " + JSON.stringify({ fields, observations }));
  }, 30_000);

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
    const report = () => w.acme.owner.browser.fetch("/mcp-permissions/current?org=acme&target=agent:" + AGENT.id);
    const snapshot = (viewer: string) => agentState(w.env.auth.security.db, w.acme.id, AGENT.id, { viewer });
    expect(await snapshot(w.acme.member.id)).toBeUndefined();
    expect(await snapshot(w.acme.owner.id)).toMatchObject({ identity: { status: "active" } });
    await setAgentStatus(db, AGENT.id, "revoked");
    expect((await report()).status).toBe(404);
    expect((await exchange(w.env, w.gateway, token, "operate")).json.error).toBe("invalid_grant");
    await setAgentStatus(db, AGENT.id, "active");
    expect((await exchange(w.env, w.gateway, token, "operate")).status).toBe(200);
    await uninstall(db, { orgId: w.acme.id, appId: "govern", by: w.acme.owner.id });
    expect((await exchange(w.env, w.gateway, token, "operate")).json.error).toBe("invalid_grant");
    expect(await (await report()).text()).toContain("active Govern installation");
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

const graphUrn = "urn:admetos:agenda:item:one";
const graphPermit = async () => JSON.stringify(await mcpGraphPermit({ tool: "admetos_object", urn: graphUrn }));

describe("the gateway's read of the shared graph", () => {
  const graph = async (env: Env, client: RegisteredApp, subject: string, extra: Record<string, string> = {}) =>
    tokenRequest(env, client, new URLSearchParams({ grant_type: TOKEN_EXCHANGE_GRANT, subject_token: subject, subject_token_type: ACCESS_TOKEN_TYPE, resource: MCP_GRAPH_AUDIENCE, admetos_mcp: await graphPermit(), ...extra }));

  it("issues a person's gateway a read-only bus token that speaks for the gateway, in the person's org", async () => {
    const w = await world();
    const { token } = await personToken(w);
    const res = await graph(w.env, w.gateway, token);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json.scope).toBe("events:read");
    expect(res.json.refresh_token).toBeUndefined();
    const keys = await jwks(w.env);
    const v = admetosVerifier({ issuer: ISSUER, audience: [EVENTS_AUDIENCE, MCP_GRAPH_AUDIENCE], jwks: keys });
    const path = mcpGraphRoute.object(graphUrn);
    const target = (route: string) => new Request("https://events.example.org" + route);
    const grant = String(res.json.access_token);
    const claims = await v.verifyAccessToken(grant, ["events:read"], target(path));
    expect(claims.aud).toBe(MCP_GRAPH_AUDIENCE);
    expect(claims.exp - claims.iat).toBe(MCP_GRAPH_TTL_SECONDS);
    expect(decodeJwt(grant).admetos_mcp).toEqual(JSON.parse(await graphPermit()));
    expect(JSON.stringify(decodeJwt(grant))).not.toContain(graphUrn);
    await expect(v.verifyAccessToken(grant)).rejects.toThrow();
    const bus = admetosVerifier({ issuer: ISSUER, audience: EVENTS_AUDIENCE, jwks: keys });
    await expect(bus.verifyAccessToken(grant, [], target(path))).rejects.toThrow();
    for (const other of [path + "-two", path + "?extra=1", "/v1/events", mcpGraphRoute.node(graphUrn)]) {
      await expect(v.verifyAccessToken(grant, ["events:read"], target(other))).rejects.toThrow();
    }
    for (const raw of ["", "{}", "[]", '{"v":1}', "x".repeat(513),
      (await graphPermit()).replace('"v":1', '"v":2,"v":1'), " " + await graphPermit(),
      JSON.stringify({ ...JSON.parse(await graphPermit()), app: "other" })]) {
      expect((await graph(w.env, w.gateway, token, { admetos_mcp: raw })).json.error).toBe("invalid_request");
    }
    expect((await graph(w.env, w.gateway, token, { audience: EVENTS_AUDIENCE })).json.error).toBe("invalid_request");
    expect((await graph(w.env, w.gateway, token, { resource: EVENTS_AUDIENCE })).json.error).toBe("invalid_target");
    expect(claims).toMatchObject({ sub: "mcp", app: "mcp", scope: "events:read", org: { slug: "acme", role: "app" } });
    expect(claims.exp).toBeLessThanOrEqual(decodeJwt(token).exp!);
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(EXCHANGED_TOKEN_TTL_SECONDS);
    // It reads and does nothing else.
    expect((await graph(w.env, w.gateway, token, { scope: "events:publish" })).json.error).toBe("invalid_scope");
    const trail = w.env.sqlite
      .prepare(`select "action", "actorId", "detail" from "auditLog" where "organizationId" = ? and "target" = ? order by "seq"`)
      .all(w.acme.id, MCP_GRAPH_AUDIENCE) as { action: string; actorId: string; detail: string }[];
    const common = { via: "mcp", purpose: "graph", tool: "admetos_object" };
    expect(trail.map(row => ({ ...row, detail: JSON.parse(row.detail) }))).toEqual([
      { action: "token.exchanged", actorId: w.acme.owner.id, detail: { ...common, scopes: "events:read" } },
      { action: "token.exchange_refused", actorId: w.acme.owner.id, detail: { ...common, reason: "invalid_scope" } },
    ]);
  });

  it("rechecks the live agent grant in the same snapshot as graph limits, even with a previously issued agent token", async () => {
    const w = await world();
    const { env, acme, gateway } = w;
    const db = (await env.auth.$context).adapter;
    const first = await agentGatewayToken(w);
    const current = async () => {
      const response = await acme.owner.browser.fetch("/mcp-permissions/current?org=acme&target=agent:" + AGENT.id);
      expect(response.status).toBe(200);
      return response.text();
    };
    const hasRead = async (expected: boolean) => {
      const html = await current();
      expect(html.includes("Graph reads ·")).toBe(expected);
      expect(html.includes("does not have the events:read scope")).toBe(!expected);
    };
    await hasRead(false);
    const agentApp = (id: string) => manifest({
      id, firstParty: true, scopes: [...APP_SCOPES, "events:read"], agentScopes: ["events:read"],
    });
    await register(env, withMcp(agentApp("agenda"), "https://agenda.example.com/mcp"));
    await w.seed("agenda");
    const token = await agentGatewayToken(w);
    expect(String(decodeJwt(token).scope).split(" ")).toContain("events:read");
    await hasRead(true);
    // A new installation cannot widen an already issued subject token.
    expect((await graph(env, gateway, first)).json.error).toBe("invalid_scope");
    expect((await graph(env, gateway, token)).status).toBe(200);
    const mutate = (column: "scopes" | "mcpGrant", value: string) => env.sqlite
      .prepare(`update appInstallation set "${column}" = ? where "organizationId" = ? and "appId" = 'agenda'`)
      .run(value, acme.id);
    const row = env.sqlite.prepare(`select scopes, "mcpGrant" from appInstallation where "organizationId" = ? and "appId" = 'agenda'`)
      .get(acme.id) as { scopes: string; mcpGrant: string };
    for (const [field, value] of [
      ["scopes", "[]"], ["scopes", "invalid"], ["mcpGrant", "invalid"], ["mcpGrant", " " + row.mcpGrant],
      ["mcpGrant", JSON.stringify({ ...JSON.parse(row.mcpGrant), url: "https://changed.example.com/mcp" })],
    ] as const) {
      mutate(field, value);
      expect((await graph(env, gateway, token)).json.error).toBe("invalid_scope");
      mutate(field, row[field]);
    }
    env.sqlite.prepare(`update oauthClient set disabled = 1 where "softwareId" = 'agenda'`).run();
    expect((await graph(env, gateway, token)).json.error).toBe("invalid_scope");
    env.sqlite.prepare(`update oauthClient set disabled = 0 where "softwareId" = 'agenda'`).run();
    // A second source without an MCP route grants this same bus scope.
    await register(env, agentApp("roster"));
    await w.seed("roster");
    mutate("mcpGrant", " " + row.mcpGrant);
    expect((await graph(env, gateway, token)).status).toBe(200);
    await hasRead(true);
    await uninstall(db, { orgId: acme.id, appId: "agenda", by: acme.owner.id });
    expect((await graph(env, gateway, token)).status).toBe(200);
    const form = new URLSearchParams({ org: "acme", target: "agent:" + AGENT.id, preset: "custom", revision: "0", graph: "admetos_object" });
    const save = await acme.owner.browser.fetch("/mcp-permissions", { method: "POST",
      headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" }, body: form.toString() });
    expect(save.status).toBe(200);
    expect(await current()).toContain("Graph reads · Record cards");
    const other = await mcpGraphPermit({ tool: "admetos_brief", urn: graphUrn });
    expect((await graph(env, gateway, token, { admetos_mcp: JSON.stringify(other) })).json.error).toBe("invalid_scope");
    expect((await graph(env, gateway, token)).status).toBe(200);
    await uninstall(db, { orgId: acme.id, appId: "roster", by: acme.owner.id });
    expect((await graph(env, gateway, token)).json.error).toBe("invalid_scope");
    await hasRead(false);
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
describe("workspace, person and connection MCP permissions", () => {
  type W = Awaited<ReturnType<typeof world>>;
  type Browser = W["acme"]["owner"]["browser"];
  const view = async (browser: Browser, target = "me") => browser.fetch("/mcp-permissions?org=acme&target=" + encodeURIComponent(target));
  const save = (browser: Browser, target: string, preset: string, extras: Record<string, string> = {}, revision = 0, origin = ISSUER) =>
    browser.fetch("/mcp-permissions", { method: "POST", headers: { origin, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ org: "acme", target, preset, revision: String(revision), ...extras }).toString() });
  const aware = async (w: W, token: string, app?: string) => {
    const res = await w.env.app.request(`${ISSUER}/mcp/apps?access=1` + (app ? "&app=" + app : ""), { headers: { authorization: "Bearer " + token } });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    return (await res.json()) as { accessVersion: number; apps: CatalogEntry[] };
  };
  const discovery = (w: W, token: string, entries: unknown, overrides: Record<string, string> = {}, client = w.gateway) =>
    tokenRequest(w.env, client, new URLSearchParams({
      grant_type: TOKEN_EXCHANGE_GRANT, subject_token: token, subject_token_type: ACCESS_TOKEN_TYPE,
      resource: MCP_DISCOVERY_RESOURCE, requested_token_type: MCP_DISCOVERY_TYPE, admetos_mcp: JSON.stringify(entries), ...overrides,
    }));
  function envelope(json: Record<string, unknown>) {
    expect(json.issued_token_type).toBe(MCP_DISCOVERY_TYPE);
    expect(json.token_type).toBe("N_A");
    expect(json.refresh_token).toBeUndefined();
    const wire = new TextDecoder().decode(base64url.decode(String(json.access_token)));
    return McpDiscoveryEnvelope.parse(JSON.parse(wire)).entries;
  }

  it("explains live connection ceilings with the same scope, team and installation results as the signed directory", async () => {
    const { connectionLimits } = await import("../src/mcp-effective.js");
    const { saveBoundary } = await import("../src/mcp-boundaries.js");
    const { permissionEditor } = await import("../src/mcp-permissions.js");
    const { mintAccessKey } = await import("../src/access-keys.js");
    const { addTeamMember, createTeam } = await import("../src/teams.js");
    const w = await world();
    const { env, acme } = w;
    const { member, owner, id } = acme;
    const { db, audit } = env.auth.security;
    const adapter = (await env.auth.$context).adapter;
    const workspace = { id, slug: "acme", name: "Acme", personal: false };
    const team = await createTeam(env.auth.security, workspace, "Current access group", owner.id);
    if (!("id" in team)) throw Error();
    await addTeamMember(env.auth.security, workspace, team.id, member.id, owner.id);
    const agenda = {
      ...(manifest({ id: "agenda", firstParty: true, scopes: APP_SCOPES, agentScopes: ["context:read"] }) as object),
      mcp: { url: "https://agenda.example.com/mcp", protocolVersion: MCP_STATELESS_VERSION, tools: [
        { name: "list.items", effect: "read", access: { scopes: ["context:read"], principals: ["person", "agent"] } },
        { name: "send_notice", effect: "external", access: { scopes: ["context:write"], principals: ["person"] } },
      ] },
    };
    await register(env, agenda);
    await w.seed("agenda");
    const oauth = await personToken(w, member);
    const agent = await agentGatewayToken(w);
    const { key, record } = await mintAccessKey(db, adapter, audit, {
      name: "Workspace reader", userId: member.id, organizationId: id, days: 1,
      scopes: ["context:read", "events:read"], requiresSelection: false,
    });
    const traded = await tokenRequest(env, w.gateway, new URLSearchParams({ grant_type: MCP_ACCESS_KEY_GRANT, access_key: key }));
    const keyToken = traded.json.access_token as string;
    const clientId = (env.sqlite.prepare("select id from oauthConsent where clientId = ?").get(oauth.clientId) as { id: string }).id;
    const client = "client:" + clientId, keyTarget = "key:" + record.id, robot = "agent:" + AGENT.id;
    const visible = async (target: string, token: string, userId = member.id) => {
      const result = await connectionLimits(adapter, db, userId, "acme", target);
      const directory = (await aware(w, token)).apps.filter(a => a.id === "agenda");
      expect(result?.apps).toEqual(directory.map(({ id, name, tools }) => ({
        id, name, tools: tools.map(({ name, effect, access, credential, areas, irreversible }) => ({
          name, effect, scopes: access!.scopes, credential, areas, irreversible,
        })),
      })));
      return result;
    };
    const page = (browser: Browser, target: string) => browser.fetch("/mcp-permissions/current?org=acme&target=" + encodeURIComponent(target));
    const keyUses = () => env.sqlite.prepare("select * from mcpAccessKey where id=?").get(record.id);
    const before = keyUses();
    const profile = await visible(keyTarget, keyToken);
    expect(profile).toMatchObject({ graph: true, kind: "key", apps: [{ id: "agenda", tools: [{ name: "list.items" }] }] });
    expect(profile?.summaries.map(l => l.label)).toEqual(["Workspace", "Team · Current access group", "Personal limits", "This connection"]);
    expect(profile?.keyEnd).toBeGreaterThan(Math.floor(Date.now() / 1000));
    const response = await page(member.browser, keyTarget);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    const html = await response.text();
    expect(html).toContain("agenda_list.items");
    expect(html).toContain("Native name");
    expect(html).toContain("Graph access can include records");
    expect(html).not.toMatch(/agenda_send_notice|operate_list_tasks|method="post"/);
    expect(html).not.toContain(key);
    expect(keyUses()).toEqual(before);
    expect((await visible(client, oauth.token))?.apps[0]?.tools.map(t => t.name)).toEqual(["list.items", "send_notice"]);
    expect((await visible(robot, agent, owner.id))?.apps[0]?.tools.map(t => t.name)).toEqual(["list.items"]);
    const editor = await permissionEditor(adapter, db, member.id, "acme", client);
    const binding = editor!.apps.find(a => a.id === "agenda")!.binding;
    const expiry = Math.floor(Date.now() / 1000) + 180;
    const limit = { version: 1 as const, mode: "custom" as const, graph: false, expiresAt: expiry,
      apps: [{ app: "agenda", binding, tools: ["list.items"], scopes: ["context:read" as const] }] };
    expect(await saveBoundary(db, id, owner.id, { kind: "team", teamId: team.id }, 0, limit)).toBe(true);
    expect(await visible(client, oauth.token)).toMatchObject({ graph: false, end: expiry, apps: [
      { id: "agenda", tools: [{ name: "list.items" }] },
    ] });
    expect((await visible(keyTarget, keyToken))?.graph).toBe(false);
    expect(await saveBoundary(db, id, member.id, { kind: "person", userId: member.id }, 0,
      { version: 1, mode: "inherit", requireSelection: true })).toBe(true);
    expect(await visible(keyTarget, keyToken)).toMatchObject({ missingSelection: true, apps: [] });
    expect(await visible(client, oauth.token)).toMatchObject({ missingSelection: true, apps: [] });
    expect(await saveBoundary(db, id, member.id, { kind: "client", userId: member.id, clientId: oauth.clientId }, 0, limit)).toBe(true);
    expect(await visible(client, oauth.token)).toMatchObject({ missingSelection: false, apps: [{ id: "agenda" }] });
    expect(await saveBoundary(db, id, owner.id, { kind: "workspace" }, 0, { version: 1, mode: "inherit",
      clients: { oauth: "approved", approved: [], agents: false, specialists: false, keys: false } })).toBe(true);
    expect(await visible(client, oauth.token)).toMatchObject({ clientBlocked: true, apps: [], graph: false });
    expect(await visible(robot, agent, owner.id)).toMatchObject({ clientBlocked: true, apps: [], graph: false });
    const denied = await (await page(member.browser, client)).text();
    expect(denied).toContain("Workspace client rules block this connection");
    expect(denied).not.toMatch(/agenda_list|agenda_send|https:\/\/agenda|approvalFingerprint/);
    for (const target of [keyTarget, client]) expect((await page(owner.browser, target)).status).toBe(404);
    for (const target of [robot, "me", "workspace", "team:" + team.id]) expect((await page(member.browser, target)).status).toBe(404);
    for (const query of ["target=" + keyTarget, "org=acme", "actorId=other"]) {
      expect((await member.browser.fetch("/mcp-permissions/current?org=acme&target=" + keyTarget + "&" + query)).status).toBe(400);
    }
    env.sqlite.prepare("update mcpAccessKey set revokedAt=? where id=?").run(Date.now(), record.id);
    env.sqlite.prepare("delete from oauthConsent where id=?").run(clientId);
    expect((await page(member.browser, keyTarget)).status).toBe(404);
    expect((await page(member.browser, client)).status).toBe(404);
  }, 30_000);

  async function batchFixture() {
    const w = await world();
    const { env, gateway } = w;
    const ids = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"];
    const scopes = ["context:read"];
    for (const id of ids) {
      await register(env, {
        ...(manifest({ id, firstParty: true, scopes: APP_SCOPES, agentScopes: scopes }) as object),
        mcp: { url: "https://" + id + ".example.com/mcp", protocolVersion: MCP_STATELESS_VERSION, tools: [
          { name: "summary", effect: "read", access: { scopes, principals: ["person", "agent"] } },
          { name: "private", effect: "read", access: { scopes, principals: ["person"] } },
        ] },
      });
      await w.seed(id);
    }
    const verify = await jwks(env);
    const count = env.sqlite.prepare("select count(*) as n from auditLog where action='token.exchanged'");
    const send = async (token: string, entries: unknown[], delegated = true) => {
      const req = new Request(ISSUER + "/oauth2/token", {
        method: "POST", headers: {
          "content-type": "application/x-www-form-urlencoded",
          authorization: "Basic " + btoa(gateway.clientId + ":" + gateway.clientSecret),
        },
        body: new URLSearchParams({ grant_type: TOKEN_EXCHANGE_GRANT, subject_token: token,
          subject_token_type: ACCESS_TOKEN_TYPE, resource: MCP_DISCOVERY_RESOURCE,
          requested_token_type: MCP_DISCOVERY_TYPE, admetos_mcp: JSON.stringify(entries) }),
      });
      return delegated ? gatewayRequest(req, ISSUER, async () => env.app.request(req)) : env.app.request(req);
    };
    const privateBatch = async (token: string, entries: unknown[]) => {
      const reply = await send(token, entries);
      if (reply.status !== 200) throw Error("List exchange failed " + reply.status);
      return await reply.json() as Record<string, unknown>;
    };

    return { w, env, ids, verify, count, privateBatch, send };
  }

  it("resolves exact selected products in one identity snapshot with whole per-caller grants", async () => {
    const { w, env, ids, count } = await batchFixture();
    const catalog = (token: string, suffix: string) => env.app.request(ISSUER + "/mcp/apps?" + suffix, {
      headers: { authorization: "Bearer " + token },
    });
    const query = (apps: string[]) => "access=1&selection=1&" + apps.map(app => "app=" + app).join("&");
    for (const token of [await agentGatewayToken(w), (await personToken(w)).token]) {
      const allowed = (await aware(w, token)).apps.filter(a => ids.includes(a.id));
      expect(allowed).toHaveLength(6);
      const prior = count.get();
      for (let n = 1; n <= ids.length; n++) {
        const targets = ids.slice(0, n);
        const statements = vi.spyOn(env.sqlite, "prepare");
        try {
          const response = await catalog(token, query(targets));
          expect(response.status).toBe(200);
          expect(response.headers.get("cache-control")).toContain("no-store");
          expect(await response.json()).toMatchObject({ selection: 1, targets, apps: allowed.slice(0, n) });
          const products = statements.mock.calls.map(([text]) => text).filter(s => s.includes('"appInstallation"'));
          expect(products).toHaveLength(1);
          expect(products[0]).toContain('"mcpBoundary"');
          expect(products[0]).toContain("principal as materialized");
        } finally { statements.mockRestore(); }
      }
      const targets = [ids[0]!, "hidden"];
      expect(await (await catalog(token, query(targets))).json()).toMatchObject({ selection: 1, targets, apps: allowed.slice(0, 1) });
      expect(count.get()).toEqual(prior);
    }
    const token = (await personToken(w)).token;
    for (const input of [
      "selection=1&app=alpha", "access=1&selection=1", "access=1&selection=2&app=alpha",
      query([...ids, "last"]), query(["admetos"]), query(["x"]), query(["alpha", "alpha"]), query(["bravo", "alpha"]),
      ...["view=read", "page=1", "after=one", "selection=1", "access=1", "extra=1"].map(k => query(ids) + "&" + k),
    ]) expect((await catalog(token, input)).status).toBe(400);
    expect((await catalog("unknown-token", query(ids))).status).toBe(401);
  }, 30_000);

  it("binds a reviewed change definition only to a current declared non-credential action", async () => {
    const w = await world();
    const { env } = w;
    const access = { scopes: ["context:write"], principals: ["person", "agent"] };
    const current = "actions";
    await register(env, {
      ...manifest({ id: current, firstParty: true, scopes: APP_SCOPES, agentScopes: access.scopes }) as object,
      mcp: { url: "https://actions.example.org/mcp", protocolVersion: MCP_STATELESS_VERSION, tools: [
        { name: "save", effect: "write", access, compensation: { tool: "undo", arguments: {} } },
        { name: "undo", effect: "write", access },
        { name: "issue", effect: "write", access, credential: true },
      ] },
    });
    await w.seed(current);
    const verify = await jwks(env);
    const definition = await mcpDefinitionDigest({ name: "save", inputSchema: { type: "object" } });
    const tokens = [(await personToken(w)).token, await agentGatewayToken(w)];
    for (const token of tokens) {
      const app = (await aware(w, token)).apps.find(a => a.id === current)!;
      const params = { name: "save", arguments: {}, _meta: { [MCP_DEFINITION_META]: definition, [IDEMPOTENCY_META]: "task-1" } };
      const permit = await mcpPermit(app, { params, definition, receipt: "test-1" });
      const ask = (binding: unknown) => exchange(env, w.gateway, token, current, { admetos_mcp: JSON.stringify(binding) });
      const sent = await ask(permit);
      expect(sent.status).toBe(200);
      const { payload } = await jwtVerify(String(sent.json.access_token), verify, { issuer: ISSUER, audience: appAudience(current) });
      expect(payload.admetos_mcp).toEqual(permit);
      expect(payload.scope).toBe("context:write");
      const list = mcpListCatalog(current, ["save", "undo", "issue"]);
      for (const [action, eligible] of [["save", ["save", "undo"]], ["undo", ["undo"]]] as const) {
        const only = await mcpChangeListRequest(app, action);
        const response = await ask(only);
        expect(response.status).toBe(200);
        const { payload: listed } = await jwtVerify(String(response.json.access_token), verify, { issuer: ISSUER, audience: appAudience(current) });
        expect(listed.admetos_mcp).toEqual(mcpIssuedPermit(only));
        expect(listed.admetos_mcp).not.toHaveProperty("onlyChange");
        expect(listed.scope).toBe("context:write");
        expect(await list.open(listed.admetos_mcp_selection)).toEqual(new Set(eligible));
        for (const invalid of [mcpIssuedPermit(only), { ...only, onlyReads: ["save"] },
          { ...only, onlyChange: action === "save" ? "undo" : "save" }]) expect((await ask(invalid)).status).toBe(400);
      }
      const issue = await mcpPermit(app, { params: { name: "issue" } });
      for (const invalid of [
        await mcpChangeListRequest(app, "issue"), await mcpChangeListRequest(app, "unknown"),
        { ...issue, definition }, { ...permit, definition: "invalid" }, { ...permit, effect: "read" },
        { ...permit, singleUse: true }, { ...permit, tool: "issue" }, { ...await mcpPermit(app), definition },
      ]) expect((await ask(invalid)).status).toBe(400);
    }
    const prior = await Promise.all(tokens.map(async token => (await aware(w, token, current)).apps[0]!));
    const browser = w.acme.owner.browser;
    const reviewed = await browser.post("/mcp-safety", {
      org: "acme", target: "workspace", revision: "0", step: "review", changeReview: "require",
    });
    const form = Object.fromEntries([...(await reviewed.text()).matchAll(/type="hidden" name="([^"]+)" value="([^"]+)"/g)]
      .map(m => [m[1]!, m[2]!]));
    expect((await browser.post("/mcp-safety", form)).status).toBe(200);
    for (const [i, token] of tokens.entries()) {
      const app = (await aware(w, token, current)).apps[0]!;
      expect(app).toMatchObject({ id: current, requireChangeReview: true, restricted: true });
      expect(app.tools.map(t => t.name)).toEqual(["save", "undo"]);
      const params = { name: "save", arguments: {}, _meta: { [MCP_DEFINITION_META]: definition, [IDEMPOTENCY_META]: "task-2" } };
      const call = { params, definition, receipt: "test-2" };
      const request = await mcpPermit(app, call);
      const ask = (binding: unknown) => exchange(env, w.gateway, token, current, { admetos_mcp: JSON.stringify(binding) });
      expect((await exchange(env, w.gateway, token, current)).status).toBe(400);
      const older = { ...app, requireChangeReview: undefined };
      const before = await mcpPermit(older, call);
      expect(request.authority).not.toBe(before.authority);
      for (const invalid of [
        await mcpPermit(prior[i]!, call), await mcpPermit(prior[i]!, { params: { name: "issue" } }),
        before, await mcpChangeListRequest(older, "save"), await mcpPermit(older),
        { ...request, definition: undefined }, { ...request, definition: undefined, effect: "read" },
      ]) expect((await ask(invalid)).status).toBe(400);
      for (const valid of [request, await mcpChangeListRequest(app, "save"), await mcpPermit(app)]) {
        const result = await ask(valid);
        expect(result.status).toBe(200);
        const { payload } = await jwtVerify(String(result.json.access_token), verify, { issuer: ISSUER, audience: appAudience(current) });
        expect(payload.admetos_mcp).toEqual(mcpIssuedPermit(valid));
      }
    }
    env.sqlite.close();
  });


  it("keeps the live input limits on the private directory, checks ordinals before mint and omits them from the product", async () => {
    const w = await world();
    const { env, gateway, acme } = w, browser = acme.owner.browser;
    const app = "restricted", scopes = ["context:write"];
    await register(env, {
      ...manifest({ id: app, firstParty: true, scopes: APP_SCOPES, agentScopes: scopes }) as object,
      mcp: { url: "https://restricted.example.org/mcp", protocolVersion: MCP_STATELESS_VERSION, tools: [
        { name: "publish", effect: "write", access: { scopes, principals: ["person", "agent"] }, facts: [
          { name: "cost", argument: "amount", type: "amount" },
          { name: "recipient", argument: "domain", type: "domain" },
        ] },
      ] },
    });
    await w.seed(app);
    const identity = await personToken(w);
    const page = await (await browser.fetch("/mcp-inputs?org=acme&target=workspace&app=" + app)).text();
    const binding = /name="binding" value="([^"]+)"/.exec(page)![1]!;
    const set = async (revision: number, values: Record<string, string>) => {
      const response = await browser.post("/mcp-inputs", {
        org: "acme", target: "workspace", revision: String(revision), step: "review", page: "1", action: "set",
        app, binding, tool: "publish", ...values,
      });
      const form = Object.fromEntries([...(await response.text()).matchAll(/type="hidden" name="([^"]+)" value="([^"]+)"/g)]
        .map(m => [m[1]!, m[2]!]));
      expect(form.step).toBe("apply");
      expect((await browser.post("/mcp-inputs", form)).status).toBe(200);
    };
    await set(0, { fact: "recipient", domains: "private.example, selected.example" });
    await set(1, { fact: "cost", max: "5601" });
    const definition = await mcpDefinitionDigest({ name: "publish", inputSchema: { type: "object" } });
    const params = { name: "publish", arguments: { domain: "selected.example", amount: 5307 },
      _meta: { [MCP_DEFINITION_META]: definition, [IDEMPOTENCY_META]: "publish-1" } };
    const call = { params, definition, receipt: "test-1" };
    const verify = await jwks(env);
    let earlier = "";
    for (const token of [identity.token, await agentGatewayToken(w)]) {
      const direct = (tail: string, scheme = "Bearer") => env.app.request(ISSUER + "/mcp/apps?" + tail,
        { headers: { authorization: scheme + " " + token } });
      expect((await direct("access=1", "Admetos-Subject")).status).toBe(401);
      for (const tail of ["", "access=1", "access=1&app=restricted", "access=1&selection=1&app=restricted",
        "access=1&page=1", "access=1&page=1&view=browse", "access=1&page=1&view=write"]) {
        const response = await direct(tail);
        expect(response.status).toBe(200);
        expect(await response.text()).not.toMatch(/inputLimits|private\.example|selected\.example|"id":"restricted"/);
      }
      const lookup = await privateCatalog(env, token, "access=1&app=" + app);
      const entry = (await lookup.json() as { apps: CatalogEntry[] }).apps[0]!;
      expect(entry).toMatchObject({ id: app, requireChangeReview: true, restricted: true, inputLimits: [
        { name: "cost", max: 5601 }, { name: "recipient", allow: ["private.example", "selected.example"] },
      ] });
      const request = await mcpLimitedChangePermit(entry, call);
      if (!("selection" in request)) throw Error("Missing projection");
      expect(request.selection).toEqual([5307, 1]);
      const permit = mcpIssuedPermit(request);
      const send = (value: unknown) => privateExchange(env, gateway, token, app, typeof value === "string" ? value : JSON.stringify(value));
      const wire = JSON.stringify(request);
      if (token === identity.token) earlier = wire;
      expect((await exchange(env, gateway, token, app, { admetos_mcp: wire })).status).toBe(400);
      expect((await exchange(env, gateway, token, app, { admetos_mcp: JSON.stringify(await mcpListRequest(entry)) })).status).toBe(400);
      for (const altered of [
        permit, await mcpPermit({ ...entry, inputLimits: undefined }, call), " " + wire, '{"selection":[0,0],' + wire.slice(1),
        { ...request, selection: [5307, 0] }, { ...request, selection: [5307, 2] }, { ...request, selection: [5602, 1] },
        { ...request, inputs: { ...request.inputs, fields: ["amount", "private"] } }, { ...request, inputs: undefined },
      ]) {
        const denied = await send(altered);
        expect(denied.status).toBe(400);
        expect(await denied.text()).not.toMatch(/access_token|private\.example|selected\.example|5601/);
      }
      const issued = await send(wire);
      const body = await issued.json() as Record<string, unknown>;
      expect(issued.status, String(body.error_description)).toBe(200);
      const { payload } = await jwtVerify(String(body.access_token), verify, { issuer: ISSUER, audience: appAudience(app) });
      expect(payload.admetos_mcp).toEqual(permit);
      expect(payload.scope).toBe("context:write");
      expect(JSON.stringify(payload)).not.toMatch(/private\.example|selected\.example|"selection":|"allow":|"max":/);
    }
    await set(2, { fact: "cost", max: "5307" });
    expect((await privateExchange(env, gateway, identity.token, app, earlier)).status).toBe(400);
    const audit = env.sqlite.prepare(`select detail from auditLog where action='token.exchanged' and target=?`).pluck().all(app);
    expect(JSON.stringify(audit)).not.toMatch(/selected\.example|private\.example|inputLimits|selection|:5307|:5601/);
  });

  it("requires live independent approvers on the private binding and withholds their identities from product tokens and audit", async () => {
    const w = await world();
    const { env, gateway, acme } = w;
    const id = "signed";
    const scopes = ["context:write"];
    await register(env, {
      ...manifest({ id, firstParty: true, scopes: APP_SCOPES, agentScopes: scopes }) as object,
      mcp: { url: "https://signed.example.org/mcp", protocolVersion: MCP_STATELESS_VERSION, tools: [
        { name: "save", effect: "write", access: { scopes, principals: ["person", "agent"] } },
      ] },
    });
    await w.seed(id);
    const admin = await newPerson(env, "reviewer@acme.example");
    await env.auth.api.addMember({ body: { userId: admin.id, organizationId: acme.id, role: "admin" } });
    const users = [admin.id, acme.member.id];
    const { browser } = acme.owner;
    const response = await browser.post("/mcp-safety", {
      org: "acme", target: "workspace", revision: "0", step: "review",
      changePeople: "2", changeAdmins: "1", irreversiblePeople: "3", irreversibleAdmins: "2",
    });
    const form = Object.fromEntries([...(await response.text()).matchAll(/type="hidden" name="([^"]+)" value="([^"]+)"/g)]
      .map(m => [m[1]!, m[2]!]));
    expect((await browser.post("/mcp-safety", form)).status).toBe(200);

    const definition = await mcpDefinitionDigest({ name: "save", inputSchema: { type: "object" } });
    const params = { name: "save", arguments: {}, _meta: { [MCP_DEFINITION_META]: definition, [IDEMPOTENCY_META]: "task-1" } };
    const call = { params, definition, receipt: "test-1" };
    const verify = await jwks(env);
    const now = Math.floor(Date.now() / 1000);
    const baseWitness = { reference: await mcpDigest("deleted"), expiresAt: now + 35, people: users, admins: 1 };
    const successes = () => env.sqlite.prepare(`select detail from auditLog where target='signed' and action='token.exchanged'
      and json_extract(detail,'$.purpose')='call' order by seq`).pluck().all().map(r => JSON.parse(r as string));
    const identity = await personToken(w);
    for (const token of [identity.token, await agentGatewayToken(w)]) {
      const witness = { ...baseWitness, reference: await mcpDigest(token === identity.token ? "person" : "agent") };
      const app = (await aware(w, token, id)).apps[0]!;
      expect(app.changeApproval).toEqual({ changes: { people: 2, admins: 1 }, irreversible: { people: 3, admins: 2 } });
      const req = await mcpApprovedChangePermit(app, call, witness);
      const permit = mcpIssuedPermit(req);
      const send = (value: unknown) => privateExchange(env, gateway, token, id, typeof value === "string" ? value : JSON.stringify(value));
      const invalid = async (value: unknown) => {
        const result = await send(value);
        expect(result.status).toBe(400);
        const body = await result.text();
        expect(body).not.toContain('"access_token"');
        expect(body).not.toContain(witness.reference);
        for (const user of users) expect(body).not.toContain(user);
      };
      const previous = successes().length;
      // Confidential client credentials at the public endpoint are insufficient.
      expect((await exchange(env, gateway, token, id, { admetos_mcp: JSON.stringify(req) })).status).toBe(400);
      await invalid(permit);
      await invalid(await mcpPermit({ ...app, changeApproval: undefined }, call));
      await invalid({ ...req, approval: { ...witness, expiresAt: witness.expiresAt + 1 } });
      await invalid({ ...req, approval: { ...witness, admins: 0 } });
      await invalid({ ...req, approval: { ...witness, people: [admin.id, admin.id] } });
      await invalid(" " + JSON.stringify(req));
      await invalid('{"approval":null,' + JSON.stringify(req).slice(1));
      for (const change of [
        { expiresAt: now }, { expiresAt: now + 90000 }, { people: [...users].reverse() },
        { people: [admin.id, "usr_missing"] }, { people: [admin.id, "a".repeat(200)] },
        ...(token === identity.token ? [{ people: [acme.owner.id, admin.id] }] : []),
      ]) await invalid(await mcpApprovedChangePermit(app, call, { ...witness, ...change }));

      const role = env.sqlite.prepare("update member set role=? where userId=? and organizationId=?");
      role.run("member", admin.id, acme.id);
      await invalid(req);
      role.run("member,ad min", admin.id, acme.id);
      await invalid(req);
      role.run("member, admin", admin.id, acme.id);
      const address = env.sqlite.prepare("update user set emailVerified=? where id=?");
      address.run(0, acme.member.id);
      await invalid(req);
      address.run(1, acme.member.id);
      env.sqlite.exec(`create temp trigger missing before insert on auditLog when new.action='token.exchanged' begin select raise(ignore); end`);
      await invalid(req);
      env.sqlite.exec("drop trigger missing");
      expect(successes()).toHaveLength(previous);

      const rush = await Promise.all(Array.from({ length: 4 }, () => send(req)));
      expect(rush.map(r => r.status).sort()).toEqual([200, 400, 400, 400]);
      await invalid(req);
      const sent = rush.find(r => r.status === 200)!;
      const body = await sent.json() as Record<string, unknown>;
      expect(sent.status, String(body.error)).toBe(200);
      const { payload } = await jwtVerify(String(body.access_token), verify, { issuer: ISSUER, audience: appAudience(id) });
      expect(payload.exp).toBe(witness.expiresAt);
      expect(payload.admetos_mcp).toEqual(permit);
      expect(payload.scope).toBe("context:write");
      expect(JSON.stringify(payload)).not.toContain(witness.reference);
      expect(successes()).toHaveLength(previous + 1);
      expect(successes().at(-1)).toMatchObject({ approvalPeople: 2, approvalAdmins: 1,
        approvalReference: witness.reference, authority: req.authority });
      for (const user of users) expect(JSON.stringify([payload, successes()])).not.toContain(user);
      role.run("admin", admin.id, acme.id);
    }
    const app = (await aware(w, identity.token, id)).apps[0]!;
    const req = await mcpApprovedChangePermit(app, call, baseWitness);
    env.sqlite.prepare("delete from member where userId=? and organizationId=?").run(acme.member.id, acme.id);
    expect((await privateExchange(env, gateway, identity.token, id, JSON.stringify(req))).status).toBe(400);
    expect(successes()).toHaveLength(2);
    env.sqlite.close();
  }, 30_000);

  it("signs only the exact eligible read names for both single and grouped exchanges", async () => {
    const { w, env, ids, verify, privateBatch, send } = await batchFixture();
    const person = (await personToken(w)).token;
    const apps = (await aware(w, person)).apps.filter(a => ids.includes(a.id));
    const first = apps[0]!;
    const request = await mcpListRequest(first, ["summary"]);
    const single = (permit: unknown, extra: Record<string, string> = {}) =>
      exchange(env, w.gateway, person, first.id, { admetos_mcp: JSON.stringify(permit), ...extra });
    const only = await single(request);
    expect(only.status).toBe(200);
    const inspect = async (token: string, app: string, expected: string[]) => {
      const { payload } = await jwtVerify(token, verify, { issuer: ISSUER, audience: appAudience(app), algorithms: ["ES256"] });
      const current = await mcpListRequest(apps.find(p => p.id === app)!, expected);
      expect(payload.admetos_mcp).toEqual(mcpIssuedPermit(current));
      expect(payload.admetos_mcp).not.toHaveProperty("onlyReads");
      expect(payload.scope).toBe("context:read");
      const list = mcpListCatalog(app, ["summary", "private"]);
      expect(await list.open(payload.admetos_mcp_selection)).toEqual(new Set(expected));
    };
    await inspect(String(only.json.access_token), first.id, ["summary"]);
    expect((await single(mcpIssuedPermit(request))).status).toBe(400);
    expect((await single(request, { scope: "drive:read" })).status).toBe(400);
    for (const onlyReads of [[], ["other"], ["private"], ["private", "summary"], ["summary", "private"],
      ["summary", "summary"], ["summary", null], ["summary", "second", "third", "fourth", "five", "six", "seven"]]) {
      expect((await single({ ...request, onlyReads })).status).toBe(400);
    }
    expect((await single(await mcpListRequest(first, ["other"]))).status).toBe(400);
    const group = await Promise.all(apps.map(async app => ({ app: app.id, permit: await mcpListRequest(app, ["summary"]) })));
    const batch = envelope(await privateBatch(person, group));
    expect(batch.map(t => t.app)).toEqual(ids);
    for (const row of batch) await inspect(row.access_token, row.app, ["summary"]);
    const pair = { app: first.id, permit: await mcpListRequest(first, ["private", "summary"]) };
    expect((await send(person, [pair, ...group.slice(1)])).status).toBe(400);
    expect((await send(person, [pair, { app: apps[1]!.id, permit: await mcpPermit(apps[1]!) }])).status).toBe(400);
    const mixed = envelope(await privateBatch(person, [pair, ...group.slice(1, 3)]));
    await inspect(mixed[0]!.access_token, first.id, ["private", "summary"]);
    const bad = { app: first.id, permit: await mcpListRequest(first, ["other"]) };
    expect(envelope(await privateBatch(person, [bad, ...group.slice(1)])).map(t => t.app)).toEqual(ids.slice(1));
    const agent = await agentGatewayToken(w);
    const agentApp = (await aware(w, agent)).apps.find(p => p.id === first.id)!;
    const forbidden = await mcpListRequest(agentApp, ["private"]);
    expect((await exchange(env, w.gateway, agent, first.id, { admetos_mcp: JSON.stringify(forbidden) })).status).toBe(400);
  }, 20_000);

  it("counts signing lookups and committed decisions for two to six products", async () => {
    const { w, env, ids, verify, count, privateBatch } = await batchFixture();
    const samples = process.env.MCP_LIST_BENCH === "1" ? 32 : 0;
    for (const [kind, token] of [["agent", await agentGatewayToken(w)], ["person", (await personToken(w)).token]] as const) {
      const apps = (await aware(w, token)).apps.filter(app => ids.includes(app.id));
      const entries = await Promise.all(apps.map(async p => ({ app: p.id, permit: await mcpPermit(p) })));
      expect(entries.map(x => x.app)).toEqual(ids);
      expect((await privateCatalog(env, token, "app=alpha&access=1")).status).toBe(200);
      const outcomes: { size: number; statements: number; auditWrites: number; signReads: number; bytes: number; ms: number[] }[] = [];
      const initial = Number((count.get() as { n: number }).n);
      for (const size of [2, 3, 4, 5, 6]) {
        const group = entries.slice(0, size);
        const spy = vi.spyOn(env.sqlite, "prepare");
        const statements: string[] = [];
        const result = await privateBatch(token, group).finally(() => {
          statements.push(...spy.mock.calls.map(([q]) => q));
          spy.mockRestore();
        });
        const rows = envelope(result);
        expect(rows.map(x => x.app)).toEqual(ids.slice(0, size));
        const unique = new Set();
        for (const { app, access_token } of rows) {
          const { payload } = await jwtVerify(access_token, verify,
            { issuer: ISSUER, audience: appAudience(app), typ: "at+jwt", algorithms: ["ES256"] });
          expect(payload.admetos_mcp_selection).toMatchObject({ count: 2, bits: kind === "person" ? "Aw" : "Ag" });
          expect(payload.admetos_mcp).toEqual(group.find(x => x.app === app)!.permit);
          unique.add(payload.jti);
        }
        expect(unique.size).toBe(size);
        const auditWrites = statements.filter(q => /insert into "auditLog"/i.test(q)).length;
        const signReads = statements.filter(q => /from "jwks"/i.test(q) && !q.includes("mcpPublicKey")).length;
        const ms: number[] = [];
        for (let i = -3; samples && i < samples; i++) {
          const start = performance.now();
          const batch = await privateBatch(token, group);
          const elapsed = performance.now() - start;
          if (i >= 0) ms.push(Number(elapsed.toFixed(4)));
          expect(envelope(batch)).toHaveLength(size);
        }
        outcomes.push({ size, statements: statements.length, auditWrites, signReads, bytes: String(result.access_token).length, ms });
      }
      expect(Number((count.get() as { n: number }).n) - initial).toBe(20 * (samples ? samples + 4 : 1));
      if (process.env.MCP_EVIDENCE || samples) console.log("MCP_BATCH_WORK " + JSON.stringify({ kind, outcomes }));
      // Credentials and rows grow with product count. Repeated SQL requests must not.
      for (const row of outcomes) expect(row).toMatchObject({ auditWrites: 1, signReads: 1, statements: 4 });
    }
  }, 90_000);

  it("keeps every current subset under the same six delegated discovery requests", async () => {
    const { w, env, ids, privateBatch } = await batchFixture();
    const token = await agentGatewayToken(w);
    const apps = (await aware(w, token)).apps.filter(app => ids.includes(app.id));
    const entries = await Promise.all(apps.map(async p => ({ app: p.id, permit: await mcpPermit(p) })));
    const set = env.sqlite.prepare('update oauthClient set disabled=? where "softwareId"=?');
    const last = env.sqlite.prepare(`select id, target, organizationId, userId, actorType, actorId, outcome, detail
      from auditLog where action like 'token.exchange%' order by seq desc limit 6`);
    await privateCatalog(env, token);
    const observed = [];
    for (let mask = 0; mask < 64; mask++) {
      const selected = ids.filter((_, i) => mask & (1 << i));
      for (const app of ids) set.run(selected.includes(app) ? 0 : 1, app);
      const spy = vi.spyOn(env.sqlite, "prepare");
      const statements: string[] = [];
      const issued = envelope(await privateBatch(token, entries).finally(() => {
        statements.push(...spy.mock.calls.map(([q]) => q));
        spy.mockRestore();
      }));
      expect(issued.map(t => t.app)).toEqual(selected);
      const audit = last.all().reverse() as { id: string; target: string; outcome: string; detail: string }[];
      expect(new Set(audit.map(e => e.id)).size).toBe(6);
      expect(audit.map(e => e.target)).toEqual(ids);
      const successful = audit.filter(e => e.outcome === "success").map(e => e.target);
      expect(successful).toEqual(selected);
      for (const event of audit) {
        expect(event).toMatchObject({ actorType: "agent", actorId: AGENT.id, userId: null, organizationId: w.acme.id });
        expect(JSON.parse(event.detail)).toEqual({ via: "mcp", purpose: "list", ...(event.outcome === "success"
          ? { scopes: "context:read" } : { reason: "invalid_target" }) });
      }
      expect(statements).toHaveLength(mask ? 4 : 3);
      const bits = (set: string[]) => set.reduce((acc, app) => acc | (1 << ids.indexOf(app)), 0);
      observed.push([bits(issued.map(x => x.app)), bits(successful), statements.length]);
    }
    if (process.env.MCP_EVIDENCE) console.log("MCP_BATCH_SUBSETS " + JSON.stringify(observed));
  }, 30_000);

  it("rotates between groups, prevents a failed audit from producing a grant and checks time after storage", async () => {
    const { rotateSigningKey } = await import("../src/keys.js");
    const { w, env, ids, count, privateBatch, send } = await batchFixture();
    const { token } = await personToken(w);
    const products = (await aware(w, token)).apps.filter(app => ids.includes(app.id));
    const entries = await Promise.all(products.map(async p => ({ app: p.id, permit: await mcpPermit(p) })));
    const group = async () => new Set(envelope(await privateBatch(token, entries))
      .map(({ access_token }) => decodeProtectedHeader(access_token).kid));
    const active = decodeProtectedHeader(token).kid;
    expect(await group()).toEqual(new Set([active]));
    const security = env.auth.security;
    const changed = await rotateSigningKey(await env.auth.$context, security, "test-operator");
    expect(changed.previous).toContain(active);
    expect(await group()).toEqual(new Set([changed.current]));
    // On the ordinary endpoint there is an explicit public key read
    // before the snapshot and a separate signing lookup after it.
    const prepare = env.sqlite.prepare.bind(env.sqlite);
    for (const phase of ["verification", "issuance"]) {
      let snapshotted = false, interrupted = 0;
      const events = env.sqlite.prepare(`select target, outcome, json_extract(detail,'$.reason') reason
        from auditLog where action like 'token.exchange%' order by seq desc`);
      const prior = events.all();
      const db = vi.spyOn(env.sqlite, "prepare").mockImplementation(query => {
        if (query.includes('"mcpBoundary"')) snapshotted = true;
        if (/from "jwks"/i.test(query) && !query.includes("mcpPublicKey") && snapshotted === (phase === "issuance")) {
          interrupted++;
          throw Error("Fixture issuer unavailable");
        }
        return prepare(query);
      });
      try {
        const failed = await send(token, entries, false);
        expect(failed.ok).toBe(false);
        expect(await failed.text()).not.toMatch(/access_token|eyJ[A-Za-z0-9_.-]{80}/);
        expect(interrupted).toBe(1);
        const rows = events.all();
        if (phase === "verification") expect(rows).toEqual(prior);
        else {
          expect(rows.length - prior.length).toBe(6);
          expect(rows.slice(0, 6).reverse()).toEqual(ids.map(target => ({ target, outcome: "failure", reason: "issuance_failed" })));
        }
      } finally { db.mockRestore(); }
    }
    // Abort in the middle of the INSERT. Neither the prior nor the later
    // decisions in the same statement may be committed.
    const before = count.get();
    env.sqlite.exec(`create trigger reject_middle before insert on "auditLog" when new.target='delta'
      and new.action='token.exchanged' begin select raise(abort,'local fixture'); end;`);
    const failed = await send(token, entries);
    expect(failed.ok).toBe(false);
    expect(await failed.text()).not.toMatch(/access_token|eyJ[A-Za-z0-9_.-]{80}/);
    expect(count.get()).toEqual(before);
    env.sqlite.exec("drop trigger reject_middle");
    // A long audit wait cannot release an expired token.
    const now = vi.spyOn(Date, "now");
    const record = security.audit.recordBatch.bind(security.audit);
    const delayed = vi.spyOn(security.audit, "recordBatch").mockImplementationOnce(async events => {
      await record(events);
      now.mockReturnValue(Date.now() + 301_000);
    });
    try {
      const expired = await send(token, entries);
      expect(expired.status).toBe(400);
      expect(await expired.json()).toMatchObject({ error: "invalid_grant" });
    } finally { now.mockRestore(); delayed.mockRestore(); }
  }, 30_000);

  it("batches only independent, list-only app grants, identical to ordinary exchange", async () => {
    const w = await world();
    await register(w.env, {
      ...(manifest({ id: "agenda", firstParty: true, scopes: APP_SCOPES, agentScopes: ["context:read", "context:write"] }) as object),
      mcp: { url: "https://agenda.example.com/mcp", protocolVersion: MCP_STATELESS_VERSION, tools: [
        { name: "private_view", effect: "read", access: { scopes: ["context:read"], principals: ["person"] } },
        { name: "list_items", effect: "read", access: { scopes: ["context:read"], principals: ["person", "agent"] } },
      ] },
    });
    await w.seed("agenda");
    const keys = await jwks(w.env);
    const person = (await personToken(w)).token;
    const agent = await agentGatewayToken(w);
    for (const token of [person, agent]) {
      const apps = (await aware(w, token)).apps as unknown as McpProduct[];
      const requested = await Promise.all(apps.filter(a => a.tools.length).map(async a => ({ app: a.id, permit: await mcpPermit(a) })));
      expect(requested.map(e => e.app)).toEqual(["agenda", "operate"]);
      if (token === agent) expect(JSON.stringify(apps)).not.toContain("private_view");
      const result = await discovery(w, token, requested);
      expect(result.status).toBe(200);
      const rows = envelope(result.json);
      expect(rows.map(e => e.app)).toEqual(["agenda", "operate"]);
      expect(rows[0]!.scope).toBe("context:read");
      for (const { app, access_token, scope } of rows) {
        const permit = requested.find(e => e.app === app)!.permit;
        const { payload } = await jwtVerify(access_token, keys, { issuer: ISSUER, audience: appAudience(app), typ: "at+jwt", algorithms: ["ES256"] });
        const caller = decodeJwt(token);
        expect(payload).toMatchObject({ sub: caller.sub, client_id: caller.client_id, aud: appAudience(app), admetos_mcp: permit, scope });
        expect(payload.exp!).toBeLessThanOrEqual(caller.exp!);
        if (app === "agenda") {
          expect(payload.admetos_mcp_selection).toEqual({
            v: 1, count: 2, bits: token === person ? "Aw" : "AQ", catalog: expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
          });
        } else expect(payload.admetos_mcp_selection).toBeUndefined();
        expect(payload.exp! - payload.iat!).toBe(result.json.expires_in);
        expect(payload.exp! - payload.iat!).toBeLessThanOrEqual(EXCHANGED_TOKEN_TTL_SECONDS);
        const single = await exchange(w.env, w.gateway, token, app, { admetos_mcp: JSON.stringify(permit) });
        expect(single.status).toBe(200);
        const { jti, iat, exp, ...stable } = decodeJwt(String(single.json.access_token));
        expect(jti).not.toBe(payload.jti);
        expect(payload).toMatchObject(stable);
      }
    }
    // Between directory and exchange, only the surviving app receives a JWT.
    const apps = (await aware(w, agent)).apps as unknown as McpProduct[];
    const requested = await Promise.all(apps.map(async a => ({ app: a.id, permit: await mcpPermit(a) })));
    await uninstall((await w.env.auth.$context).adapter, { orgId: w.acme.id, appId: "operate", by: w.acme.owner.id });
    expect(envelope((await discovery(w, agent, requested)).json).map(r => r.app)).toEqual(["agenda"]);
    const rows = w.env.sqlite.prepare("select target, outcome from auditLog where action like 'token.%' order by seq desc limit 2").all();
    expect(rows).toEqual(expect.arrayContaining([{ target: "agenda", outcome: "success" }, { target: "operate", outcome: "failure" }]));
    expect((await save(w.acme.owner.browser, "workspace", "off")).status).toBe(200);
    expect(envelope((await discovery(w, agent, requested)).json)).toEqual([]);
  });

  it("refuses mixed purposes, alternate targets and out-of-bounds discovery sets", async () => {
    const w = await world();
    const token = await agentGatewayToken(w);
    const [app] = (await aware(w, token)).apps as unknown as McpProduct[];
    const a = { app: app!.id, permit: await mcpPermit(app!) };
    const b = { ...a, app: "agenda" };
    const call = { app: app!.id, permit: await mcpPermit(app!, { params: { name: "list_tasks" } }) };
    for (const entries of [[], [a], [a, a], [b, call], [a, { ...b, scope: "context:write" }], [a, b, ...["aa","bb","cc","dd","ee"].map(app => ({ ...a, app }))]]) {
      expect((await discovery(w, token, entries)).json.error).toBe("invalid_request");
    }
    for (const field of ["audience", "resource", "scope"]) {
      expect((await discovery(w, token, [a,b], { [field]: "context:read" })).json.error).toBe("invalid_target");
    }
    expect((await discovery(w, token, [a,b], {}, w.govern)).json.error).toBe("unauthorized_client");
    expect((await discovery(w, token, [a,b], { subject_token: "invalid" })).json.error).toBe("invalid_grant");
  });

  const graph = async (w: W, token: string) => tokenRequest(w.env, w.gateway, new URLSearchParams({
    grant_type: TOKEN_EXCHANGE_GRANT, subject_token: token, subject_token_type: ACCESS_TOKEN_TYPE,
    resource: MCP_GRAPH_AUDIENCE, admetos_mcp: await graphPermit(),
  }));
  const read = async (browser: Browser, target = "me") => {
    const res = await view(browser, target);
    expect(res.status).toBe(200);
    const html = await res.text();
    const binding = /name="binding\.operate" value="(sha256:[a-f0-9]{64})"/.exec(html)?.[1];
    expect(binding).toBeTruthy();
    expect(html).toContain('value="operate_list_tasks"');
    expect(html).toContain('value="operate/context:read"');
    return { "binding.operate": binding!, tool: "operate_list_tasks", scope: "operate/context:read" };
  };

  const changeRules = async (browser: Browser, values: Record<string, string>, origin = ISSUER) =>
    browser.fetch("/mcp-clients", {
      method: "POST", headers: { origin, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ org: "acme", list: "connected", intent: "preview", revision: "0", ...values }).toString(),
    });
  const verifyChange = async (browser: Browser, values: Record<string, string>) => {
    const res = await changeRules(browser, values);
    expect(res.status).toBe(200);
    const preview = await res.text();
    expect(preview).toContain("Not saved");
    const confirmation = /name="confirmation" value="(sha256:[a-f0-9]{64})"/.exec(preview)?.[1];
    expect(confirmation).toBeTruthy();
    return { ...values, intent: "save", confirmation: confirmation! };
  };
  const closedClients = { action: "settings", oauth: "approved", keys: "off", specialists: "off", agents: "off" };

  it("admits only the reviewed OAuth registration across catalog, batch, tool and graph grants", async () => {
    const w = await world();
    const { env, acme, gateway } = w;
    const db = env.sqlite;
    const { browser } = acme.owner;
    const { token, clientId } = await personToken(w, acme.member);
    const sameName = await personToken(w, acme.member);
    const agent = await agentGatewayToken(w);
    const { mintAccessKey } = await import("../src/access-keys.js");
    const security = env.auth.security;
    const { key } = await mintAccessKey(security.db, (await env.auth.$context).adapter, security.audit, {
      name: "Test", userId: acme.member.id, organizationId: acme.id, scopes: ["context:read"], days: 1, requiresSelection: false,
    });
    const fromKey = String((await tokenRequest(env, gateway, new URLSearchParams({
      grant_type: MCP_ACCESS_KEY_GRANT, access_key: key,
    }))).json.access_token);
    const visible = async (bearer: string) => (await aware(w, bearer)).apps.flatMap(a => a.tools.map(t => t.name));
    for (const bearer of [token, sameName.token, agent, fromKey]) expect(await visible(bearer)).toContain("list_tasks");
    const [app] = (await aware(w, token, "operate")).apps as unknown as McpProduct[];
    const installed = { app: app!.id, permit: await mcpPermit(app!) };
    const requested = [installed, { ...installed, app: "notes" }]; // Also ask for an uninstalled app.
    const call = await mcpPermit(app!, { params: { name: "list_tasks" } });
    const dispatch = () => exchange(env, gateway, token, "operate", { admetos_mcp: JSON.stringify(call) });
    expect((await dispatch()).status).toBe(200);
    expect((await graph(w, token)).status).toBe(200);
    const id = (db.prepare("select id from oauthClient where clientId=?").get(clientId) as { id: string }).id;
    const consentId = (db.prepare("select id from oauthConsent where clientId=?").get(clientId) as { id: string }).id;
    const target = "client:" + consentId;
    expect((await acme.member.browser.fetch("/mcp-clients?org=acme")).status).toBe(404);
    expect((await changeRules(acme.member.browser, closedClients)).status).toBe(404);
    expect((await changeRules(browser, closedClients, "https://other.invalid")).status).toBe(403);
    expect((await changeRules(browser, { ...closedClients, keys: "unknown" })).status).toBe(400);
    expect((await changeRules(browser, { ...closedClients, intent: "save" })).status).toBe(409);
    const confirm = await verifyChange(browser, closedClients);
    expect((await changeRules(browser, { ...confirm, keys: "on" })).status).toBe(409);
    expect(await visible(token)).toContain("list_tasks");
    expect((await changeRules(browser, confirm)).status).toBe(200);
    expect((await changeRules(browser, confirm)).status).toBe(409);
    for (const bearer of [token, sameName.token, agent, fromKey]) expect(await visible(bearer)).toEqual([]);
    expect((await dispatch()).json.error).toBe("invalid_target");
    expect(envelope((await discovery(w, token, requested)).json)).toEqual([]);
    expect((await graph(w, token)).status).toBe(400);
    const member = await (await view(acme.member.browser, target)).text();
    expect(member).toContain("Workspace client rules block");
    const binding = /Compare this fingerprint[^<]*<\/p>\s*<p><code>(sha256:[a-f0-9]{64})/.exec(member)?.[1];
    expect(binding).toBeTruthy();
    const admin = await (await browser.fetch("/mcp-clients?org=acme")).text();
    expect(admin).toContain(binding);
    expect(admin).not.toContain(acme.member.id);
    expect(admin).not.toContain(clientId);
    expect(admin).toContain("http://127.0.0.1");
    expect(admin).not.toContain(REDIRECT);
    const approve = { action: "approve", revision: "1", id, binding: binding! };
    expect((await changeRules(browser, { ...approve, id: "missing" })).status).toBe(400);
    expect((await changeRules(browser, { ...approve, binding: "sha256:" + "0".repeat(64) })).status).toBe(400);
    const confirmed = await verifyChange(browser, approve);
    expect((await changeRules(browser, confirmed)).status).toBe(200);
    expect(await visible(token)).toContain("list_tasks");
    expect((await dispatch()).status).toBe(200);
    expect(envelope((await discovery(w, token, requested)).json)).toHaveLength(1);
    expect((await graph(w, token)).status).toBe(200);
    expect((await catalog(env, token)).json.apps).toEqual([]);
    for (const bearer of [sameName.token, agent, fromKey]) expect(await visible(bearer)).toEqual([]);
    // Pinned identity survives a change to display text and nothing else.
    db.prepare("update oauthClient set name=? where id=?").run("<b>unchecked</b>", id);
    expect(await visible(token)).toContain("list_tasks");
    expect(await (await browser.fetch("/mcp-clients?org=acme&list=approved")).text()).not.toContain("<b>unchecked");
    const reset = await verifyChange(browser, { ...closedClients, revision: "2", keys: "on", agents: "on" });
    expect((await save(browser, "workspace", "inherit", {}, 2)).status).toBe(200);
    expect((await changeRules(browser, reset)).status).toBe(409);
    expect(await visible(fromKey)).toEqual([]);
    expect(await visible(token)).toContain("list_tasks");
    const update = db.prepare("update oauthClient set redirectUris=? where id=?");
    update.run(JSON.stringify(["https://replacement.invalid/callback?private=hide"]), id);
    expect(await visible(token)).toEqual([]);
    const moved = await (await browser.fetch("/mcp-clients?org=acme")).text();
    expect(moved).toContain("Review inactive");
    expect(moved).not.toContain("private=hide");
    update.run(JSON.stringify([REDIRECT]), id);
    expect(await visible(token)).toEqual([]);
    expect((await changeRules(browser, { ...approve, revision: "3" })).status).toBe(400);
    const open = await verifyChange(browser, { ...closedClients, revision: "3", keys: "on", agents: "on" });
    expect((await changeRules(browser, open)).status).toBe(200);
    expect(await visible(agent)).toContain("list_tasks");
    expect(await visible(fromKey)).toContain("list_tasks");
    expect(await visible(token)).toEqual([]);
    db.prepare("delete from oauthConsent where clientId=?").run(clientId);
    const remove = await verifyChange(browser, { ...approve, action: "remove", list: "approved", revision: "4" });
    expect((await changeRules(browser, remove)).status).toBe(200);
    const logs = db.prepare("select detail from auditLog where action='mcp_clients.changed' order by seq").all() as { detail: string }[];
    expect(logs.map(l => JSON.parse(l.detail).approved)).toEqual([0, 1, 1, 0]);
    for (const sensitive of [clientId, id, binding, REDIRECT, key]) expect(JSON.stringify(logs)).not.toContain(sensitive);
  }, 30000);

  it("caps every delegated JWT at the first deadline and blocks the same session once it passes", async () => {
    const w = await world();
    await register(w.env, withMcp(manifest({ id: "agenda", firstParty: true, scopes: APP_SCOPES }),
      "https://agenda.example.com/mcp", [
        { name: "list_items", effect: "read", access: { scopes: ["context:read"], principals: ["person"] } },
      ]));
    await w.seed("agenda");
    const { token } = await personToken(w);
    const browser = w.acme.owner.browser;
    const now = Math.floor(Date.now() / 1000);
    const deadline = now + 20;
    expect((await save(browser, "workspace", "inherit", { expiresAt: String(now + 120) })).status).toBe(200);
    expect((await save(browser, "me", "inherit", { expiresAt: String(deadline) })).status).toBe(200);
    expect(await (await view(browser)).text()).toContain("A higher level ends access by");
    const apps = (await aware(w, token)).apps as unknown as McpProduct[];
    const requested = await Promise.all(apps.filter(a => a.tools.length).map(async a => ({ app: a.id, permit: await mcpPermit(a) })));
    expect(requested.map(a => a.app)).toEqual(["agenda", "operate"]);
    const call = await mcpPermit(apps.find(a => a.id === "operate")!, { params: { name: "list_tasks" } });
    const issue = (permit: unknown) => exchange(w.env, w.gateway, token, "operate", { admetos_mcp: JSON.stringify(permit) });
    const batch = await discovery(w, token, requested);
    expect(batch.status).toBe(200);
    const rows = envelope(batch.json);
    expect(rows).toHaveLength(2);
    const tokens = rows.map(row => row.access_token);
    for (const result of [await issue(requested[1]!.permit), await issue(call), await graph(w, token)]) {
      expect(result.status).toBe(200);
      tokens.push(String(result.json.access_token));
    }
    const keys = await jwks(w.env);
    for (const value of tokens) {
      expect((await jwtVerify(value, keys, { issuer: ISSUER, typ: "at+jwt", algorithms: ["ES256"] })).payload.exp).toBe(deadline);
    }
    // Inject the post-deadline state without sleeping or changing the issuer's clock.
    const { saveBoundary } = await import("../src/mcp-boundaries.js");
    expect(await saveBoundary(w.env.auth.security.db, w.acme.id, w.acme.owner.id,
      { kind: "person", userId: w.acme.owner.id }, 1, { version: 1, mode: "inherit", expiresAt: now })).toBe(true);
    expect((await aware(w, token)).apps).toEqual([]);
    expect((await aware(w, token, "operate")).apps).toEqual([]);
    expect((await issue(call)).json.error).toBe("invalid_target");
    expect((await issue(requested[1]!.permit)).json.error).toBe("invalid_target");
    expect((await discovery(w, token, requested)).json.error).toBe("invalid_grant");
    expect((await graph(w, token)).json.error).toBe("invalid_scope");
    expect(await (await view(browser)).text()).toContain("This selection has expired");
    expect((await save(browser, "me", "inherit", {}, 2)).status).toBe(200);
    expect((await aware(w, token)).apps).toEqual([]);
    expect((await save(browser, "me", "inherit", { expiresAt: "none" }, 3)).status).toBe(200);
    expect((await aware(w, token)).apps).toHaveLength(2);
    const grant = decodeJwt(String((await graph(w, token)).json.access_token));
    expect(grant.exp).toBe(grant.iat! + MCP_GRAPH_TTL_SECONDS);
    expect(grant.exp).toBeLessThanOrEqual(now + 120);
    const log = w.env.sqlite.prepare("select detail from auditLog where action = 'mcp_permissions.changed' and target = 'person' order by seq")
      .all() as { detail: string }[];
    const audit = log.map(r => JSON.parse(r.detail));
    expect(audit).toMatchObject([
      { revision: 1, expiresAt: deadline }, { revision: 2, expiresAt: now, previousExpiresAt: deadline },
      { revision: 3, expiresAt: now, previousExpiresAt: now }, { revision: 4, previousExpiresAt: now },
    ]);
    expect(audit[3]).not.toHaveProperty("expiresAt");
  });

  it("keeps deadlines absolute through preview, scope edits, older forms and explicit resets", async () => {
    const w = await world();
    const browser = w.acme.owner.browser;
    const now = Math.floor(Date.now() / 1000);
    for (const bad of ["", "0", "-1", "1.5", "1e11", "00002", "tomorrow", String(now), String(now + 31 * 86400)]) {
      expect((await save(browser, "me", "inherit", { expiresAt: bad })).status).toBe(400);
    }
    expect((await browser.fetch("/mcp-permissions", { method: "POST", headers: {
      origin: ISSUER, "content-type": "application/x-www-form-urlencoded",
    }, body: `org=acme&target=me&revision=0&preset=inherit&expiresAt=none&expiresAt=${now + 900}` })).status).toBe(400);
    const expiresAt = String(now + 86400);
    const form = await read(browser);
    const preview = await save(browser, "me", "custom", { ...form, intent: "preview", expiresAt });
    expect(preview.status).toBe(200);
    expect(await preview.text()).toContain(`value="${expiresAt}" selected`);
    expect((await save(browser, "me", "custom", { ...form, expiresAt })).status).toBe(200);
    for (const [revision, mode] of ["read", "inherit", "custom"].entries()) {
      const kept = await save(browser, "me", mode, form, revision + 1);
      expect(kept.status).toBe(200);
      expect(await kept.text()).toContain(`value="${expiresAt}" selected`);
    }
    const remove = await save(browser, "me", "custom", { ...form, intent: "preview", expiresAt: "none" }, 4);
    expect(await remove.text()).toContain("This extends access across all pages");
    const disabled = await save(browser, "me", "off", { expiresAt }, 4);
    expect(disabled.status).toBe(200);
    expect(await disabled.text()).toContain('value="none" selected');
    expect(JSON.parse((w.env.sqlite.prepare("select boundary from mcpBoundary where kind = 'person'").get() as { boundary: string }).boundary))
      .toEqual({ mode: "off", version: 1 });
  });

  it("derives only required scopes, accounts for every selected tool and never saves a scope preview", async () => {
    const w = await world();
    await register(w.env, {
      ...(manifest({ id: "agenda", firstParty: true, scopes: APP_SCOPES, agentScopes: ["context:read"] }) as object),
      mcp: { url: "https://agenda.example.com/mcp", protocolVersion: MCP_STATELESS_VERSION, tools: [
        { name: "list_items", effect: "read", access: { scopes: ["context:read"], principals: ["person"] } },
        { name: "mark_done", effect: "write", access: { scopes: ["context:read", "context:write"], principals: ["person"] } },
        { name: "internal", effect: "read", access: { scopes: ["context:read"], principals: ["agent"] } },
      ] },
    });
    await w.seed("agenda");
    const { env, acme } = w;
    const { token } = await personToken(w);
    const browser = acme.owner.browser;
    const page = await (await view(browser)).text();
    const seen = /name="binding\.agenda" value="(sha256:[a-f0-9]{64})"/.exec(page)![1]!;
    const expiresAt = String(Math.floor(Date.now() / 1000) + 3600);
    const selected = { "binding.agenda": seen, intent: "minimum", app: "agenda", tool: "agenda_list_items", expiresAt };
    const submit = (...extra: [string, string][]) => {
      const form = new URLSearchParams({ ...selected, org: "acme", target: "me", revision: "0", preset: "custom" });
      for (const [key, value] of extra) form.append(key, value);
      return browser.fetch("/mcp-permissions", { method: "POST", headers: {
        origin: ISSUER, "content-type": "application/x-www-form-urlencoded",
      }, body: form.toString() });
    };
    const before = await aware(w, token);
    const preview = await submit(["tool", "agenda_mark_done"], ["scope", "agenda/org:read"], ["graph", "admetos_related"]);
    expect(preview.status).toBe(200);
    const html = await preview.text();
    expect(html).toContain("Not saved");
    expect(html).toContain("Required by <code>agenda_list_items</code> and 1 other tool");
    expect(html).toContain("Required by <code>agenda_mark_done</code>");
    expect(html).toContain("Unused scopes left unchecked · <code>org:read</code>");
    expect(html).toContain('value="agenda/context:read" checked');
    expect(html).toContain('value="agenda/context:write" checked');
    expect(html).not.toContain('value="agenda/org:read" checked');
    expect(html).toContain('value="admetos_related" checked');
    expect(html).toContain(`value="${expiresAt}" selected`);
    expect(html).not.toContain("agenda_internal");
    for (const extra of [
      [["intent", "save"]], [["binding.agenda", seen]], [["scope", "agenda/org:read"], ["scope", "agenda/org:read"]],
      [["tool", selected.tool]], [["tool", "agenda_internal"]], [["scope", "agenda/cards:pay"]], [["redirect", "bad"]],
      [["scope", "other/context:read"]], [["readList", ""]], [["binding.other", seen]], [["remove", "outside"]],
      [["graph", "on"]], [["graph", "admetos_related"], ["graph", "admetos_related"]],
    ] as [string, string][][]) expect((await submit(...extra)).status).toBe(400);
    expect((await save(browser, "me", "custom", { ...selected, "binding.agenda": "old" })).status).toBe(400);
    expect((await save(browser, "me", "custom", { ...selected, tool: "" })).status).toBe(400);
    expect((await save(browser, "me", "custom", { ...await read(browser), intent: "minimum" })).status).toBe(400);
    expect((await save(browser, "me", "inherit", selected)).status).toBe(400);
    expect((await save(browser, "me", "custom", { ...selected, intent: "save" })).status).toBe(400);
    expect(await aware(w, token)).toEqual(before);
    expect(env.sqlite.prepare('select * from "mcpBoundary"').all()).toHaveLength(0);
    expect(env.sqlite.prepare(`select * from "auditLog" where action = 'mcp_permissions.changed'`).all()).toHaveLength(0);
    expect((await save(browser, "me", "custom", { ...selected, scope: "agenda/context:read", intent: "save" })).status).toBe(200);
    expect((await submit()).status).toBe(409);
    const expected = [{ id: "agenda", scopes: ["context:read"], tools: [{ name: "list_items" }] }];
    expect((await aware(w, token)).apps).toMatchObject(expected);
    // The automatic read preset must also omit other available read
    // scopes on modern products. Legacy presets have separate coverage.
    expect((await save(browser, "me", "read", { "binding.agenda": seen }, 1)).status).toBe(200);
    expect((await aware(w, token)).apps).toMatchObject(expected);
  });

  it("previews a change with the runtime evaluator without granting access or creating a revision", async () => {
    const w = await world();
    const browser = w.acme.owner.browser;
    const { token } = await personToken(w);
    const page = await read(browser);
    const before = await aware(w, token);
    const proposal = await save(browser, "me", "custom", { ...page, intent: "preview" });
    expect(proposal.status).toBe(200);
    const html = await proposal.text();
    expect(html).toContain("Not saved");
    expect(html).toContain("operate_delete_task (destructive)");
    expect(html).toContain("Workspace graph · On → Off");
    expect(html).toContain('value="operate_list_tasks" checked');
    expect(html).toContain('value="custom" checked');
    expect(await aware(w, token)).toEqual(before);
    expect(w.env.sqlite.prepare('select * from "mcpBoundary"').all()).toHaveLength(0);
    expect(w.env.sqlite.prepare(`select * from "auditLog" where action = 'mcp_permissions.changed'`).all()).toHaveLength(0);
    expect((await save(browser, "me", "custom", { ...page, intent: "save" })).status).toBe(200);
    expect((await save(browser, "me", "inherit", { intent: "preview" })).status).toBe(409);
    const inherit = await save(browser, "me", "inherit", { intent: "preview" }, 1);
    const widened = await inherit.text();
    expect(widened).toContain("Workspace graph · Off → On");
    expect(widened).toContain("Review new actions");
    expect(widened).toContain("Inherit removes this restriction");
    expect((await save(browser, "me", "inherit", { intent: "other" }, 1)).status).toBe(400);
    expect((await aware(w, token)).apps[0]?.tools).toEqual([{ name: "list_tasks", effect: "read" }]);
  });

  it("enforces the same ceiling at lookup and exchange, including graph and old clients", async () => {
    const w = await world();
    const { token } = await personToken(w);
    const browser = w.acme.owner.browser;
    expect((await aware(w, token, "operate")).apps.map((a) => a.id)).toEqual(["operate"]);
    expect((await aware(w, token, "notes")).apps).toEqual([]);
    const form = await read(browser);
    expect((await save(browser, "me", "custom", form)).status).toBe(200);
    expect((await catalog(w.env, token)).json.apps).toEqual([]);
    expect(await aware(w, token)).toMatchObject({ accessVersion: 1, apps: [
      { id: "operate", restricted: true, scopes: ["context:read"], tools: [{ name: "list_tasks", effect: "read" }] },
    ] });
    const [product] = (await aware(w, token)).apps as unknown as McpProduct[];
    expect((await exchange(w.env, w.gateway, token, "operate")).json.error).toBe("invalid_request");
    const permit = await mcpPermit(product!, { params: { name: "list_tasks" } });
    const ex = await exchange(w.env, w.gateway, token, "operate", { admetos_mcp: JSON.stringify(permit) });
    expect(ex.status).toBe(200);
    expect(decodeJwt(ex.json.access_token as string)).toMatchObject({ scope: "context:read", admetos_mcp: permit });
    const refused = await mcpPermit(product!, { params: { name: "delete_task" } });
    expect((await exchange(w.env, w.gateway, token, "operate", { admetos_mcp: JSON.stringify(refused) })).json.error).toBe("invalid_target");
    expect((await exchange(w.env, w.gateway, token, "operate", { scope: "context:write" })).json.error).toBe("invalid_scope");
    expect((await exchange(w.env, w.gateway, token, "stored")).json.error).toBe("invalid_target");
    expect((await graph(w, token)).json.error).toBe("invalid_scope");
    expect((await save(browser, "me", "custom", { graph: "on" }, 1)).status).toBe(200);
    expect((await aware(w, token)).apps).toEqual([]);
    expect((await graph(w, token)).status).toBe(200);
  });

  it("can start every OAuth client closed before its first request and reopen just one approved selection", async () => {
    const w = await world();
    const browser = w.acme.owner.browser;
    const before = await personToken(w);
    const agent = await agentGatewayToken(w);
    const preview = await save(browser, "me", "inherit", { enrollment: "require", intent: "preview" });
    const proposal = await preview.text();
    expect(proposal).toContain("Existing and future connections");
    expect(proposal).toContain("Current connection settings");
    expect(proposal).toMatch(/OAuth clients<\/strong> · 1 total\s+· 1 inherit · 0 custom · 0 off or expired/);
    expect((await aware(w, before.token)).apps).toHaveLength(2);
    expect((await save(browser, "me", "inherit", { enrollment: "require" })).status).toBe(200);
    const first = await personToken(w);
    for (const { token } of [before, first]) {
      expect((await aware(w, token)).apps).toEqual([]);
      expect((await exchange(w.env, w.gateway, token, "operate")).json.error).toBe("invalid_target");
      expect((await graph(w, token)).json.error).toBe("invalid_scope");
    }
    // A member's own settings are independent of the workspace's agents.
    expect((await aware(w, agent)).apps).toHaveLength(1);
    const row = w.env.sqlite.prepare('select id from "oauthConsent" where "clientId" = ?').get(first.clientId) as { id: string };
    const target = "client:" + row.id;
    const form = await read(browser, target);
    expect((await save(browser, target, "custom", { ...form, enrollment: "allow" })).status).toBe(400);
    const previewOnly = await save(browser, target, "inherit", { intent: "preview" });
    const individual = await previewOnly.text();
    expect(individual).toContain("Inherit is blocked here");
    expect(individual).not.toContain("Current connection settings");
    expect((await save(browser, target, "custom", form)).status).toBe(200);
    expect((await aware(w, first.token)).apps).toMatchObject([{ id: "operate", tools: [{ name: "list_tasks" }] }]);
    expect((await aware(w, before.token)).apps).toHaveLength(0);
    expect((await graph(w, first.token)).json.error).toBe("invalid_scope");
    // Mode-only updates preserve a requirement. Going back to inherit at
    // the leaf is a block until an authorized parent lifts that requirement.
    expect((await save(browser, "me", "inherit", {}, 1)).status).toBe(200);
    expect((await save(browser, target, "inherit", {}, 1)).status).toBe(200);
    expect((await aware(w, first.token)).apps).toHaveLength(0);
    expect((await save(browser, "me", "inherit", { enrollment: "allow" }, 2)).status).toBe(200);
    expect((await aware(w, first.token)).apps).toHaveLength(2);
    const logs = w.env.sqlite.prepare('select detail from "auditLog" where action = ? and target = ? order by seq')
      .all("mcp_permissions.changed", "person") as { detail: string }[];
    expect(logs.map(r => JSON.parse(r.detail).requireSelection)).toEqual([1, 1, 0]);
    expect(JSON.parse(logs.at(-1)!.detail).previousRequireSelection).toBe(1);
  });

  it("applies a workspace selection requirement to agents and clients even when a person chose broad limits", async () => {
    const w = await world();
    const browser = w.acme.owner.browser;
    const token = (await personToken(w)).token;
    const agent = await agentGatewayToken(w);
    expect((await save(browser, "workspace", "custom", { ...await read(browser, "workspace"), enrollment: "require" })).status).toBe(200);
    expect((await save(browser, "me", "custom", { ...await read(browser), enrollment: "allow" })).status).toBe(200);
    expect((await aware(w, token)).apps).toEqual([]);
    expect((await aware(w, agent)).apps).toEqual([]);
    const target = "agent:" + AGENT.id;
    expect((await save(browser, target, "custom", await read(browser, target))).status).toBe(200);
    expect((await aware(w, agent)).apps).toMatchObject([{ id: "operate", tools: [{ name: "list_tasks" }] }]);
    expect((await aware(w, token)).apps).toEqual([]);
    expect((await save(browser, "workspace", "off", {}, 1)).status).toBe(200);
    expect((await aware(w, agent)).apps).toEqual([]);
  });

  it("keeps one OAuth client apart from another, nested under the person and workspace", async () => {
    const w = await world();
    const first = await personToken(w);
    const other = await personToken(w);
    const browser = w.acme.owner.browser;
    const row = w.env.sqlite.prepare('select id from "oauthConsent" where "clientId" = ?').get(first.clientId) as { id: string };
    const client = "client:" + row.id;
    const form = await read(browser, client);
    expect((await save(browser, client, "custom", form)).status).toBe(200);
    expect((await aware(w, first.token)).apps).toHaveLength(1);
    expect((await aware(w, other.token)).apps).toHaveLength(2);
    expect((await view(w.acme.member.browser, client)).status).toBe(404);
    expect((await save(browser, "me", "off")).status).toBe(200);
    expect((await aware(w, first.token)).apps).toHaveLength(0);
    expect((await aware(w, other.token)).apps).toHaveLength(0);
    expect((await save(browser, client, "custom", form, 1)).status).toBe(400);
    expect((await save(browser, "me", "inherit", {}, 1)).status).toBe(200);
    expect((await aware(w, first.token)).apps).toHaveLength(1);
    expect((await save(browser, "workspace", "off")).status).toBe(200);
    expect((await aware(w, first.token)).apps).toHaveLength(0);
    expect((await aware(w, other.token)).apps).toHaveLength(0);
  });

  it("keeps an agent deadline, replaces off-page apps and copies only exact current read selections", async () => {
    const w = await world();
    await register(w.env, {
      ...(manifest({ id: "agenda", firstParty: true, scopes: APP_SCOPES, agentScopes: ["context:read", "context:write"] }) as object),
      mcp: { url: "https://agenda.example.com/mcp", protocolVersion: MCP_STATELESS_VERSION, tools: [
        { name: "list_items", effect: "read", access: { scopes: ["context:read"], principals: ["person", "agent"] } },
        { name: "mark_done", effect: "write", access: { scopes: ["context:write"], principals: ["agent"] } },
      ] },
    });
    await w.seed("agenda");
    const agent = await agentGatewayToken(w);
    const target = "agent:" + AGENT.id;
    const browser = w.acme.owner.browser;
    const expiresAt = String(Math.floor(Date.now() / 1000) + 3600);
    expect((await save(browser, target, "custom", { ...await read(browser, target), expiresAt })).status).toBe(200);
    const path = "/mcp-permissions";
    const original = await (await view(browser, target)).text();
    expect(original).not.toContain('id="savedReads"');
    const binding = /name="seen\.agenda" value="([^"]+)"/.exec(original)?.[1];
    const legacy = /name="seen\.operate" value="([^"]+)"/.exec(original)?.[1];
    expect(binding).toBeTruthy();
    expect(legacy).toBeTruthy();
    const scopeForm = { intent: "minimum", app: "agenda", "binding.agenda": binding!, tool: "agenda_list_items" };
    const draft = await save(browser, target, "custom", scopeForm, 1);
    expect(draft.status).toBe(200);
    const draftHtml = await draft.text();
    expect(draftHtml).toContain(`value="${expiresAt}" selected`);
    expect(draftHtml).toContain('value="agenda/context:read" checked');
    expect(draftHtml).toContain('name="remove" value="operate"');
    expect(draftHtml).not.toContain('name="remove" value="operate" checked');
    expect(draftHtml).not.toContain("Forget saved selections on other pages");
    expect((await aware(w, agent)).apps.map(a => a.id)).toEqual(["operate"]);
    const readList = "admetos.read-list/v1 agent\nagenda_list_items context:read\n";
    const review = (changes: Record<string, string> = {}) => browser.fetch(path, {
      method: "POST", headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ org: "acme", target, revision: "1", intent: "read-list", app: "agenda",
        "seen.agenda": binding!, readList, ...changes }).toString(),
    });
    // Legacy tools lack the stateless contract even when a tool is called a read.
    expect((await review({ app: "", "seen.operate": legacy!, readList: readList + "operate_list_tasks context:read" })).status).toBe(400);
    expect((await review({ readList: readList + "agenda_mark_done context:write" })).status).toBe(400);
    expect((await review({ readList: readList.replace("agent", "person") })).status).toBe(400);
    expect((await review({ readList: readList.trim() + " context:write" })).status).toBe(400);
    const proposed = await review();
    expect(proposed.status).toBe(200);
    const html = await proposed.text();
    expect(html).toContain(`value="${expiresAt}" selected`);
    expect(html).toContain("Forget saved selections on other pages · operate");
    expect(html).toContain('value="operate" checked');
    expect((await aware(w, agent)).apps.map(a => a.id)).toEqual(["operate"]);
    const selected = { app: "agenda", "binding.agenda": binding!, tool: "agenda_list_items", scope: "agenda/context:read" };
    const saved = await save(browser, target, "custom", { ...selected, remove: "operate" }, 1);
    expect(saved.status).toBe(200);
    const result = await saved.text();
    expect(result).toContain('id="savedReads"');
    expect(result).toContain(readList + "</textarea>");
    expect(result).toContain(`value="${expiresAt}" selected`);
    expect((await aware(w, agent)).apps).toMatchObject([{ id: "agenda", scopes: ["context:read"], tools: [{ name: "list_items" }] }]);
    expect((await review()).status).toBe(409);
    expect((await save(browser, "workspace", "off")).status).toBe(200);
    const blocked = await (await view(browser, target)).text();
    expect(blocked).not.toContain('id="savedReads"');
    expect(blocked).not.toContain("agenda_list_items");
    expect((await review({ revision: "2" })).status).toBe(400);
    const staleScopes = await save(browser, target, "custom", scopeForm, 2);
    expect(staleScopes.status).toBe(400);
    expect(await staleScopes.text()).not.toContain("agenda_list_items");
    expect((await save(browser, target, "custom", selected, 2)).status).toBe(400);
    expect((await aware(w, agent)).apps).toEqual([]);
  });

  it("applies to agents independently of the administrator's personal access", async () => {
    const w = await world();
    const token = await agentGatewayToken(w);
    const browser = w.acme.owner.browser;
    const target = "agent:" + AGENT.id;
    expect((await save(browser, "me", "off")).status).toBe(200);
    expect((await aware(w, token)).apps).toHaveLength(1);
    const form = await read(browser, target);
    expect((await save(browser, target, "custom", form)).status).toBe(200);
    expect((await aware(w, token)).apps[0]?.tools.map((t) => t.name)).toEqual(["list_tasks"]);
    expect((await save(w.acme.member.browser, target, "inherit", {}, 1)).status).toBe(404);
    expect((await save(browser, "workspace", "off")).status).toBe(200);
    expect((await aware(w, token)).apps).toHaveLength(0);
    expect((await exchange(w.env, w.gateway, token, "operate")).json.error).toBe("invalid_target");
  });

  it("rejects stale, cross-origin, unrecognized, unauthorized and duplicate edits and audits each successful revision", async () => {
    const w = await world();
    const browser = w.acme.owner.browser;
    const form = await read(browser);
    for (const origin of ["https://other.example", "null", ""]) {
      expect((await save(browser, "me", "off", {}, 0, origin)).status).toBe(403);
    }
    expect((await save(w.acme.member.browser, "workspace", "off")).status).toBe(404);
    for (const patch of [{ tool: "operate_missing" }, { scope: "operate/unknown" }, { "binding.operate": "" }]) {
      expect((await save(browser, "me", "custom", { ...form, ...patch })).status).toBe(400);
    }
    expect((await save(browser, "me", "off", {}, 57)).status).toBe(409);
    const attempts = await Promise.all(["off", "custom"].map((mode) => save(browser, "me", mode, form)));
    expect(attempts.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await save(browser, "me", "inherit", {}, 1)).status).toBe(200);
    expect((await save(browser, "me", "off")).status).toBe(409);
    const rows = w.env.sqlite.prepare('select target, detail from "auditLog" where action = ? order by seq').all("mcp_permissions.changed") as { target: string; detail: string }[];
    expect(rows.map((r) => [r.target, JSON.parse(r.detail).revision])).toEqual([["person", 1], ["person", 2]]);
    expect(JSON.stringify(rows)).not.toContain("operate");
    const { exportBoundaries } = await import("../src/mcp-boundaries.js");
    expect(await exportBoundaries(w.env.auth.security.db, w.acme.owner.id)).toMatchObject([{ revision: 2, boundary: { mode: "inherit" } }]);
    expect(await exportBoundaries(w.env.auth.security.db, w.acme.member.id)).toEqual([]);
  });

  it("requires fresh review when the pinned declaration changes", async () => {
    const w = await world();
    const { token } = await personToken(w);
    const browser = w.acme.owner.browser;
    const form = await read(browser);
    expect((await save(browser, "me", "custom", form)).status).toBe(200);
    w.env.sqlite.prepare('update "appInstallation" set tools = ? where "appId" = ?').run(JSON.stringify([{ name: "list_tasks", effect: "destructive" }]), "operate");
    expect((await aware(w, token)).apps).toEqual([]);
    expect(await (await view(browser)).text()).toContain("old selection is inactive");
    expect((await save(browser, "me", "custom", form, 1)).status).toBe(400);
  });

  it("pages beyond the adapter limit without mixing connection owners or allowing retired choices", async () => {
    const w = await world();
    const { owner, member, id: org } = w.acme;
    const { permissionConnections } = await import("../src/mcp-connections.js");
    const { listUserOrgs } = await import("../src/org.js");
    const { currentMembershipVersion } = await import("../src/security.js");
    const db = (await w.env.auth.$context).adapter;
    const store = w.env.auth.security.db;
    const sql = w.env.sqlite;
    await personToken(w, member);
    const version = await currentMembershipVersion(store, org, owner.id);
    const workspace = sql.prepare("insert into organization (id,name,slug,createdAt) values (?,?,?,?)");
    const join = sql.prepare("insert into member (id,organizationId,userId,role,createdAt) values (?,?,?,'member',?)");
    const agent = sql.prepare("insert into agentPrincipal values (?,?,?,?,'active','govern',?,?)");
    const key = sql.prepare(`insert into mcpAccessKey
      (id,userId,organizationId,name,scopes,keyHash,hint,membershipVersion,createdAt,expiresAt,revokedAt,lastUsedAt,requiresSelection)
      values (?,?,?,?,'["context:read"]',?,?,?,?,?,null,null,0)`);
    const client = sql.prepare("insert into oauthClient (id,clientId,name,redirectUris) values (?,?,?,'[]')");
    const resource = sql.prepare("insert into oauthClientResource (id,clientId,resourceId) values (?,?,?)");
    const consent = sql.prepare("insert into oauthConsent (id,clientId,userId,referenceId,scopes,createdAt,updatedAt) values (?,?,?,?,'[\"context:read\"]',?,?)");
    const now = Date.now();
    const n = 273;
    for (let i = 1; i <= n; i++) {
      const id = String(i).padStart(8, "0");
      const orgId = "org_zz" + id;
      workspace.run(orgId, "Studio " + i, "studio-" + i, now);
      join.run("m" + i, orgId, owner.id, now);
      agent.run("a" + i, "agt_" + id, org, "Research " + i, now, now);
      key.run("mak_" + id, owner.id, org, "Build " + i, "test-" + id, id.slice(-4), version ?? null, now, now + 3600000);
      client.run("app" + i, "test" + i, "Editor " + i);
      resource.run("r" + i, "test" + i, MCP_AUDIENCE);
      consent.run("c" + id, "test" + i, owner.id, org, now, now);
    }
    expect((await listUserOrgs(db, owner.id)).filter(r => r.slug.startsWith("studio-"))).toHaveLength(n);
    expect((await owner.browser.fetch("/mcp-permissions?org=studio-173")).status).toBe(200);
    const directory = (more?: string) => permissionConnections(db, store, org, owner.id, true, "me", { more });
    for (const kind of ["agent", "client", "key"]) {
      const values = new Set<string>();
      let more: string | undefined;
      do {
        const page = (await directory(more))!;
        const matches = page.options.filter(o => o.target.kind === kind);
        expect(matches.length).toBeLessThanOrEqual(12);
        for (const option of matches) {
          expect(values.has(option.value)).toBe(false);
          values.add(option.value);
        }
        more = page.connections.next.find(o => o.value.startsWith(kind + ":"))?.value;
      } while (more);
      expect(values.size).toBe(n);
    }
    const final = "agent:agt_00000173";
    const page = await (await owner.browser.fetch("/mcp-permissions?org=acme&q=research+173")).text();
    expect(page).toContain('value="' + final + '"');
    expect(page).not.toContain("Research 172");
    expect((await save(owner.browser, final, "custom", await read(owner.browser, final))).status).toBe(200);
    expect((await view(member.browser, final)).status).toBe(404);
    expect((await view(member.browser, "client:c00000173")).status).toBe(404);
    expect((await view(member.browser, "key:mak_00000173")).status).toBe(404);
    expect((await view(owner.browser, "key:mak_00000173")).status).toBe(200);
    expect((await view(owner.browser, "client:c00000173")).status).toBe(200);
    expect((await save(owner.browser, "key:mak_00000173", "off")).status).toBe(200);
    expect((await save(owner.browser, "client:c00000173", "custom", await read(owner.browser, "client:c00000173"))).status).toBe(200);
    sql.exec(`update mcpBoundary set boundary=json_set(boundary,'$.expiresAt',1) where kind='client'`);
    // Duplicate consents identify one connection. An unrelated person's
    // consent must be counted by the workspace only.
    consent.run("cdup", "test1", owner.id, org, now, now);
    const { exportAccount } = await import("../src/rights.js");
    const mine = (await exportAccount(db, w.env.auth.security, owner.id))!;
    expect(mine.memberships.filter(m => m.slug.startsWith("studio-"))).toHaveLength(n);
    expect(mine.connectedApps.filter(a => a.clientId.startsWith("test"))).toHaveLength(n);
    expect(mine.connectedApps.find(a => a.name === "Editor 273")).toMatchObject({
      clientId: "test273", organizationId: org, scopes: ["context:read"], consentedAt: new Date(now).toISOString(),
    });
    expect(mine.mcpKeys).toHaveLength(n);
    expect(mine.mcpKeys.find(k => k.id === "mak_00000173")).toMatchObject({ scopes: ["context:read"], name: "Build 173" });
    expect(mine.mcpPermissions).toHaveLength(2);
    expect(JSON.stringify(mine.mcpKeys)).not.toMatch(/"hint"|"keyHash"|test-0000/);
    const theirs = (await exportAccount(db, w.env.auth.security, member.id))!;
    expect(theirs.mcpKeys).toEqual([]);
    expect(theirs.mcpPermissions).toEqual([]);
    expect(theirs.connectedApps.some(a => a.name === "Editor 173")).toBe(false);
    expect(await (await directory())!.coverage()).toEqual([
      { label: "OAuth clients", total: n, inheriting: n - 1, custom: 0, blocked: 1, more: false },
      { label: "access keys", total: n, inheriting: n - 1, custom: 0, blocked: 1, more: false },
    ]);
    const all = (await permissionConnections(db, store, org, owner.id, true, "workspace", {}))!;
    expect(await all.coverage()).toMatchObject([
      { total: n + 1, inheriting: n, custom: 0, blocked: 1 },
      { total: n, inheriting: n - 1, custom: 0, blocked: 1 },
      { total: n, inheriting: n - 1, custom: 1, blocked: 0 },
    ]);
    sql.exec(`update agentPrincipal set status='revoked' where agentId='agt_00000173';
      update mcpAccessKey set membershipVersion=987654 where id='mak_00000173';
      update oauthClient set disabled=1 where clientId='test173';`);
    for (const retired of [final, "client:c00000173", "key:mak_00000173"]) {
      expect((await view(owner.browser, retired)).status).toBe(404);
    }
    expect(await all.coverage()).toMatchObject([
      { total: n, inheriting: n },
      { total: n - 1, inheriting: n - 1 },
      { total: n - 1, inheriting: n - 1 },
    ]);
    for (let i = n + 1; i <= 1002; i++) agent.run("a" + i, "agt_" + i, org, "Research " + i, now, now);
    expect((await all.coverage()).at(-1)).toMatchObject({ total: 1000, inheriting: 1000, more: true });
    const preview = await save(owner.browser, "workspace", "inherit", { enrollment: "require", intent: "preview" });
    expect(await preview.text()).toContain("First 1000 only");
    sql.prepare("update member set role='member' where userId=? and organizationId=?").run(owner.id, org);
    expect(await all.coverage()).toEqual([]);
    expect((await owner.browser.fetch("/mcp-permissions?org=acme&more=unknown")).status).toBe(404);
    expect((await owner.browser.fetch("/mcp-permissions?org=acme&q=" + "a".repeat(81))).status).toBe(404);
  }, 30_000);

  it("intersects current teams for people and keys without assigning the member's teams to an agent", async () => {
    const w = await world();
    const { owner, member, id } = w.acme;
    const { env } = w;
    const { createTeam, addTeamMember, deleteTeam } = await import("../src/teams.js");
    const { mintAccessKey } = await import("../src/access-keys.js");
    const { saveBoundary } = await import("../src/mcp-boundaries.js");
    const security = env.auth.security;
    const setup = { id, slug: "acme", name: "Acme", personal: false };
    const before = await personToken(w, member);
    async function add(name: string) {
      const team = await createTeam(security, setup, name, owner.id);
      if (!("id" in team)) throw Error("No fixture team");
      expect(await addTeamMember(security, setup, team.id, member.id, owner.id)).toBeUndefined();
      return team.id;
    }
    const first = await add("Design");
    const second = await add("Enterprise");
    const a = "team:" + first;
    const b = "team:" + second;
    const target = { kind: "team" as const, teamId: first };
    expect((await catalog(env, before.token)).status).toBe(401);
    const person = await personToken(w, member);
    const other = await personToken(w, owner);
    const agent = await agentGatewayToken(w);
    const adapter = (await env.auth.$context).adapter;
    const { key } = await mintAccessKey(security.db, adapter, security.audit, {
      name: "Test", userId: member.id, organizationId: id, scopes: ["context:read", "context:write"], days: 1, requiresSelection: false,
    });
    const redeemed = await tokenRequest(env, w.gateway, new URLSearchParams({ grant_type: MCP_ACCESS_KEY_GRANT, access_key: key }));
    const fromKey = String(redeemed.json.access_token);
    expect((await view(member.browser, a)).status).toBe(404);
    expect((await save(member.browser, a, "off")).status).toBe(404);
    expect(await saveBoundary(security.db, id, member.id, target, 0, { version: 1, mode: "off" })).toBe(false);
    expect(await (await owner.browser.fetch("/orgs/acme")).text()).toContain("Review MCP limits for Design");
    const select = await read(owner.browser, a);
    const preview = await save(owner.browser, a, "custom", { ...select, intent: "preview" });
    const html = await preview.text();
    expect(html).toMatch(/OAuth clients<\/strong> · 2 total\s+· 2 inherit/);
    expect(html).toMatch(/access keys<\/strong> · 1 total\s+· 1 inherit/);
    expect(html).not.toContain("<strong>agents</strong>");
    expect((await save(owner.browser, a, "custom", select)).status).toBe(200);
    const visible = async (token: string) => (await aware(w, token)).apps.flatMap(a => a.tools.map(t => t.name));
    for (const token of [person.token, fromKey]) {
      expect(await visible(token)).toEqual(["list_tasks"]);
      expect((await graph(w, token)).json.error).toBe("invalid_scope");
      expect((await exchange(env, w.gateway, token, "operate", { scope: "context:write" })).json.error).toBe("invalid_scope");
    }
    expect((await aware(w, other.token)).apps).toHaveLength(2);
    expect(await visible(agent)).toContain("delete_task");
    expect(await (await view(member.browser)).text()).toContain("Your team limits also apply · Design");
    expect((await save(owner.browser, b, "inherit", { enrollment: "require" })).status).toBe(200);
    expect((await save(member.browser, "me", "inherit", { enrollment: "allow" })).status).toBe(200);
    for (const token of [person.token, fromKey]) expect(await visible(token)).toEqual([]);
    const row = env.sqlite.prepare("select id from oauthConsent where clientId=?").get(person.clientId) as { id: string };
    const individual = "client:" + row.id;
    expect((await save(member.browser, individual, "custom", await read(member.browser, individual))).status).toBe(200);
    expect(await visible(person.token)).toEqual(["list_tasks"]);
    expect(await visible(fromKey)).toEqual([]);
    expect((await save(owner.browser, b, "off", {}, 1)).status).toBe(200);
    expect(await visible(person.token)).toEqual([]);
    expect(await visible(agent)).toContain("delete_task");
    expect(await deleteTeam(security, setup, second, owner.id)).toBeUndefined();
    expect(env.sqlite.prepare("select count(*) as n from mcpBoundary where teamId=?").get(second)).toEqual({ n: 0 });
    expect((await view(owner.browser, b)).status).toBe(404);
    expect(await saveBoundary(security.db, id, owner.id, { kind: "team", teamId: second }, 0, { version: 1, mode: "off" })).toBe(false);
    for (const token of [person.token, fromKey]) expect((await catalog(env, token)).status).toBe(401);
    expect(await visible((await personToken(w, member)).token)).toEqual(["list_tasks"]);
  }, 30_000);

  it("binds team edits to their workspace and loads the 32-team maximum in one permission query", async () => {
    const w = await world();
    const { owner, member, id } = w.acme;
    const { sqlite, auth } = w.env;
    const { fitsBoundary, saveBoundary } = await import("../src/mcp-boundaries.js");
    const { resolveAuthority } = await import("../src/mcp.js");
    const insert = sqlite.prepare("insert into orgTeam values (?,?,?,?,?)");
    const add = sqlite.prepare("insert into orgTeamMember values (?,?,?,?)");
    const team = (i: number) => "tem_" + String(i).padStart(26, "0");
    const now = Date.now();
    for (let i = 0; i < 32; i++) {
      insert.run(team(i), id, "Group " + i, now, now);
      add.run(team(i), id, member.id, now);
    }
    const target = { kind: "team" as const, teamId: team(31) };
    expect(fitsBoundary(target, "💡".repeat(16384))).toBe(true);
    expect(fitsBoundary(target, "💡".repeat(16384) + "x")).toBe(false);
    const store = auth.security.db;
    const request = await owner.browser.fetch("/mcp-permissions?org=acme&q=Group+31");
    expect(await request.text()).toContain('value="team:' + team(31) + '"');
    const fake = "elsewhere";
    sqlite.prepare("insert into organization (id,name,slug,createdAt) values (?,?,?,?)").run(fake, fake, fake, now);
    insert.run(team(32), fake, "Elsewhere", now, now);
    expect(await saveBoundary(store, id, owner.id, { ...target, teamId: team(32) }, 0, { mode: "off", version: 1 })).toBe(false);
    expect((await view(owner.browser, "team:" + team(32))).status).toBe(404);
    expect(await saveBoundary(store, id, owner.id, target, 0, { mode: "off", version: 1 })).toBe(true);
    const { token } = await personToken(w, member);
    const reads = vi.spyOn(sqlite, "prepare");
    try {
      const { subject: who, access: combined, products } =
        await resolveAuthority(store, decodeJwt(token), auth.accessKeyCheck, ["operate", "stored", "notes"]);
      expect(products).toEqual([]);
      expect(who.org.teams).toHaveLength(32);
      expect(reads).toHaveBeenCalledTimes(1);
      expect(combined.candidates).toEqual([]);
      expect(combined.graph).toBe(false);
    } finally { reads.mockRestore(); }
    expect((await aware(w, token)).apps).toHaveLength(0);
  });

  it("a failing audit write cannot commit the edit and corrupt settings cannot inherit", async () => {
    const w = await world();
    const { saveBoundary, readBoundaries } = await import("../src/mcp-boundaries.js");
    const db = w.env.auth.security.db;
    const target = { kind: "person" as const, userId: w.acme.owner.id };
    expect(await saveBoundary(db, w.acme.id, w.acme.member.id, target, 0, { mode: "off", version: 1 })).toBe(false);
    expect(await saveBoundary(db, w.acme.id, w.acme.member.id, { kind: "workspace" }, 0, { mode: "off", version: 1 })).toBe(false);
    w.env.sqlite.exec(`create trigger test_audit_failure before insert on "auditLog" when new.action = 'mcp_permissions.changed' begin select raise(abort, 'unavailable'); end;`);
    await expect(saveBoundary(db, w.acme.id, target.userId, target, 0, { mode: "off", version: 1 })).rejects.toThrow();
    expect((await readBoundaries(db, w.acme.id, [target]))[0]?.revision).toBe(0);
    w.env.sqlite.exec("drop trigger test_audit_failure");
    expect(await saveBoundary(db, w.acme.id, target.userId, target, 0, { mode: "off", version: 1 })).toBe(true);
    w.env.sqlite.prepare('update "mcpBoundary" set boundary = ?').run('{"version":17,"mode":"inherit"}');
    await expect(readBoundaries(db, w.acme.id, [target])).rejects.toThrow();
  });
});
it.each(["compare", "read"] as const)("rechecks the issuer key after rotation and immediate retirement in %s mode", async mode => {
  const { rotateSigningKey, retireSigningKey } = await import("../src/keys.js");
  const w = await world(MCP_ORIGIN, mode);
  const { env, gateway } = w;
  const { token } = await personToken(w);
  const kid = decodeProtectedHeader(token).kid!;
  const request = () => privateCatalog(env, token);
  const attempt = () => privateExchange(env, gateway, token);
  expect((await request()).status).toBe(200);
  expect((await attempt()).status).toBe(200);
  const context = await env.auth.$context;
  const security = env.auth.security;
  const by = "test-operator";
  const rotation = await rotateSigningKey(context, security, by);
  expect(rotation.previous).toContain(kid);
  // A routine rotation stops signing with the old key. The live JWKS
  // still publishes it through the normal retention interval.
  expect((await request()).status).toBe(200);
  const signed = await attempt();
  expect(signed.status).toBe(200);
  expect(decodeProtectedHeader((await signed.json() as { access_token: string }).access_token).kid).toBe(rotation.current);
  const retired = await retireSigningKey(context.adapter, security, { kid, by, reason: "Local retirement test" });
  expect(retired.retired).toBe(true);
  const auditCount = () => env.sqlite.prepare('select count(*) n from "auditLog" where action like ?').get("token.exchange%");
  const count = auditCount();
  // Try exchange first. An unconfirmed token must not even choose which
  // tenant gets an audit row.
  const denied = await attempt();
  expect(denied.status).toBe(400);
  expect(await denied.json()).toMatchObject({ error: "invalid_grant" });
  expect((await request()).status).toBe(401);
  expect(auditCount()).toEqual(count);
  const next = await agentGatewayToken(w);
  expect(decodeProtectedHeader(next).kid).toBe(rotation.current);
  expect((await privateCatalog(env, next)).status).toBe(200);
  expect((await privateExchange(env, gateway, next)).status).toBe(200);
});

it("keeps the private signature check separate from every live access decision", async () => {
  const w = await world();
  const { env } = w;
  const { token, clientId } = await personToken(w);
  const request = () => privateCatalog(env, token);
  const response = await request();
  expect(response.status).toBe(200);
  env.sqlite.prepare('update "oauthConsent" set scopes = ? where "clientId" = ?').run('["context:read"]', clientId);
  const page = await request();
  expect((await page.json() as { apps: { scopes: string[] }[] }).apps[0]!.scopes).toEqual(["context:read"]);
  const admin = await agentGatewayToken(w);
  const { bumpMembershipVersion } = await import("../src/security.js");
  await bumpMembershipVersion(env.auth.security.db, w.acme.id, w.acme.owner.id);
  const statuses = await Promise.all([request(), privateCatalog(env, admin), request(), privateCatalog(env, admin)]);
  expect(statuses.map(r => r.status)).toEqual([401, 200, 401, 200]);
  const failed = await privateExchange(env, w.gateway, token);
  expect(failed.status).toBe(400);
  expect(await failed.json()).toMatchObject({ error: "invalid_grant" });
  const failures = env.sqlite.prepare('select count(*) n from "auditLog" where action = ? and "organizationId" = ?')
    .get("token.exchange_refused", w.acme.id) as { n: number };
  expect(failures.n).toBe(1);
});

it("honors narrower consent and stops a pre-change membership token before its expiry", async () => {
  const w = await world();
  const { clientId, token } = await personToken(w);
  w.env.sqlite.prepare('update "oauthConsent" set scopes = ? where "clientId" = ?').run('["context:read"]', clientId);
  expect((await catalog(w.env, token)).json.apps?.find((a) => a.id === "operate")?.scopes).toEqual(["context:read"]);
  expect((await exchange(w.env, w.gateway, token, "operate", { scope: "context:write" })).json.error).toBe("invalid_scope");
  const { bumpMembershipVersion } = await import("../src/security.js");
  await bumpMembershipVersion(w.env.auth.security.db, w.acme.id, w.acme.owner.id);
  expect((await catalog(w.env, token)).status).toBe(401);
  expect((await exchange(w.env, w.gateway, token, "operate")).json.error).toBe("invalid_grant");
});
it("turns the read preset into an exact snapshot and never includes a newly installed product", async () => {
  const w = await world();
  const { token } = await personToken(w);
  const browser = w.acme.owner.browser;
  const html = await (await browser.fetch("/mcp-permissions?org=acme")).text();
  const binding = /name="binding\.operate" value="(sha256:[a-f0-9]{64})"/.exec(html)![1]!;
  await w.seed("notes");
  const res = await browser.fetch("/mcp-permissions", { method: "POST", headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ target: "me", org: "acme", preset: "read", revision: "0", "binding.operate": binding }).toString() });
  expect(res.status).toBe(200);
  expect(await res.text()).toContain('value="custom" checked');
  const body = await w.env.app.request(ISSUER + "/mcp/apps?access=1", { headers: { authorization: "Bearer " + token } });
  expect(await body.json()).toMatchObject({ apps: [{ id: "operate", scopes: ["org:read", "context:read"], tools: [{ name: "list_tasks" }] }] });
});
it("resolves each live identity from the current authority and measures SQL work without logging inputs", async () => {
  const { mintAccessKey } = await import("../src/access-keys.js");
  const { resolveAuthority } = await import("../src/mcp.js");
  const w = await world();
  const { env, gateway, acme } = w;
  const db = (await env.auth.$context).adapter;
  const { db: rules, audit } = env.auth.security;
  const { key } = await mintAccessKey(rules, db, audit, {
    userId: acme.owner.id, organizationId: acme.id, name: "Disposable", scopes: ["context:read"], days: 1, requiresSelection: false,
  });
  const tokens = { oauth: (await personToken(w)).token, agent: await agentGatewayToken(w), key: "" };
  const statements: Record<string, number> = {};
  const prepared = vi.spyOn(env.sqlite, "prepare");
  async function observe<T>(label: string, run: () => Promise<T>) {
    prepared.mockClear();
    const value = await run();
    statements[label] = prepared.mock.calls.length;
    return value;
  }
  try {
    const out = await observe("redeem", () => tokenRequest(env, gateway,
      new URLSearchParams({ grant_type: MCP_ACCESS_KEY_GRANT, access_key: key })));
    expect(out.status).toBe(200);
    tokens.key = String(out.json.access_token);
    const warm = await observe("redeemComparison", () => tokenRequest(env, gateway,
      new URLSearchParams({ grant_type: MCP_ACCESS_KEY_GRANT, access_key: key })));
    expect(warm.status).toBe(200);
    expect(decodeJwt(String(warm.json.access_token)).jti).not.toBe(decodeJwt(tokens.key).jti);
    for (const [kind, token] of Object.entries(tokens)) {
      const payload = decodeJwt(token);
      const { subject: who } = await observe(kind, () => resolveAuthority(rules, payload, env.auth.accessKeyCheck));
      expect(who.org.id).toBe(acme.id);
      expect(who.kind).toBe(kind === "agent" ? "agent" : "person");
      // Explain the exact generated query with synthetic parameters. This
      // must be an indexed lookup per requested selector, not an org scan.
      const statement = prepared.mock.calls[0]![0];
      expect(statement).toContain("mcpBoundary");
      const parameters = Array.from({ length: statement.match(/\?/g)?.length ?? 0 }, () => "fixture");
      const plan = env.sqlite.prepare("explain query plan " + statement).all(...parameters) as { detail: string }[];
      const scan = plan.map(step => step.detail).join("\n");
      expect(scan).toMatch(/SEARCH b USING INDEX .*mcpBoundary.*\(organizationId=\? AND selector=\?\)/);
      expect(scan).not.toMatch(/SCAN b\b/);
      const targets = ["operate", "stored", "notes", "absent", "missing", "extra"];
      const snapshot = await observe(kind + "Products", () =>
        resolveAuthority(rules, payload, env.auth.accessKeyCheck, targets));
      const joined = prepared.mock.calls[0]![0];
      expect(joined).toContain("mcpBoundary");
      expect(joined).toContain("appInstallation");
      expect(joined).not.toMatch(/clientSecret|keyHash|redirectUris.*product/);
      const inputs = Array.from({ length: joined.match(/\?/g)?.length ?? 0 }, () => "fixture");
      const details = env.sqlite.prepare("explain query plan " + joined).all(...inputs) as { detail: string }[];
      const explain = details.map(step => step.detail).join("\n");
      expect(explain).toMatch(/SEARCH i USING INDEX .*appInstallation.*organizationId=.*appId=/);
      expect(explain).toContain("oauthClient_softwareId_applicationType_idx");
      expect(explain).not.toMatch(/SCAN (b|i|c|r)\b/);
      const { mcpCatalog } = await import("../src/mcp-directory.js");
      expect(snapshot.products).toEqual(await mcpCatalog(rules, snapshot.subject, snapshot.access));
      const selected = await observe(kind + "Target", async () => env.app.request(ISSUER + "/mcp/apps?app=operate&access=1",
        { headers: { authorization: "Bearer " + token } }));
      expect(selected.status).toBe(200);
      const expectedWire = JSON.parse(JSON.stringify(snapshot.products!.filter(p => p.id === "operate")));
      expect((await selected.json() as { apps: unknown }).apps).toStrictEqual(expectedWire);
      expect((await observe(kind + "Catalog", () => catalog(env, token))).status).toBe(200);
      expect((await observe(kind + "Exchange", () => exchange(env, gateway, token, "operate"))).status).toBe(200);
      // Only McpIssuer requests may use the live key comparison. The
      // ordinary public endpoint must continue to use the current JWKS.
      if (kind === "oauth") expect((await observe("privateCold", () => privateCatalog(env, token))).status).toBe(200);
      const target = await observe(kind + "PrivateTarget", () => privateCatalog(env, token));
      expect(target.status).toBe(200);
      expect((await target.json() as { apps: unknown }).apps).toStrictEqual(expectedWire);
      const probe = prepared.mock.calls.at(-1)![0];
      expect(probe).toContain("mcpPublicKey");
      expect(probe).not.toMatch(/privateKey|clientSecret|keyHash/);
      const planRows = env.sqlite.prepare("explain query plan " + probe)
        .all(...Array.from({ length: probe.match(/\?/g)?.length ?? 0 }, () => "fixture")) as { detail: string }[];
      expect(planRows.map(r => r.detail).join("\n")).toMatch(/SEARCH j USING INDEX .*jwks.*\(id=\?\)/);
      expect((await observe(kind + "PrivateCatalog", () => privateCatalog(env, token, "access=1"))).status).toBe(200);
      expect((await observe(kind + "PrivateExchange", () => privateExchange(env, gateway, token))).status).toBe(200);
    }
    if (process.env.MCP_BENCH) console.log("MCP_AUTHORITY", JSON.stringify(statements));
    expect(statements).toMatchObject({ oauth: 1, agent: 1, key: 1 });
    // Prevent re-introducing per-claim reads when issuing the app token.
    for (const kind of Object.keys(tokens)) {
      expect(statements[kind + "Catalog"]).toBeLessThanOrEqual(3);
      expect(statements[kind + "Products"]).toBe(1);
      expect(statements[kind + "Target"]).toBeLessThanOrEqual(2);
      expect(statements[kind + "Exchange"]).toBeLessThanOrEqual(5);
      expect(statements[kind + "PrivateTarget"]).toBe(1);
      expect(statements[kind + "PrivateCatalog"]).toBeLessThanOrEqual(2);
      expect(statements[kind + "PrivateExchange"]).toBeLessThanOrEqual(4);
    }
    expect(statements.privateCold).toBe(2);
    expect(statements.redeem).toBeLessThanOrEqual(4);
    expect(statements.redeemComparison).toBeLessThanOrEqual(3);
  } finally {
    prepared.mockRestore();
  }
});
it("uses a single current membership for key and OAuth team claims and follows narrower live key limits", async () => {
  const w = await world();
  const { env, acme, gateway } = w;
  const { db, audit } = env.auth.security;
  const adapter = (await env.auth.$context).adapter;
  const { mintAccessKey } = await import("../src/access-keys.js");
  const { addTeamMember, createTeam, removeTeamMember } = await import("../src/teams.js");
  const workspace = { id: acme.id, slug: "acme", name: "Acme", personal: false };
  const teams: string[] = [];
  for (const name of ["Engineering", "Delivery"]) {
    const team = await createTeam(env.auth.security, workspace, name, acme.owner.id);
    if (!("id" in team)) throw Error("Could not create fixture team");
    expect(await addTeamMember(env.auth.security, workspace, team.id, acme.member.id, acme.owner.id)).toBeUndefined();
    teams.push(team.id);
  }
  const { key, record } = await mintAccessKey(db, adapter, audit, {
    userId: acme.member.id, organizationId: acme.id, name: "Test", scopes: ["context:read", "context:write"], days: 1, requiresSelection: false,
  });
  const redeem = () => tokenRequest(env, gateway, new URLSearchParams({ grant_type: MCP_ACCESS_KEY_GRANT, access_key: key }));
  const fromKey = (await redeem()).json.access_token as string;
  const oauth = (await personToken(w, acme.member)).token;
  const expected = { teams: [...teams].sort(), role: "member" };
  for (const token of [oauth, fromKey]) {
    const original = decodeJwt(token).org;
    expect(original).toMatchObject(expected);
    const app = await exchange(env, gateway, token, "operate");
    expect(app.status).toBe(200);
    expect(decodeJwt(String(app.json.access_token)).org).toEqual(original);
  }
  const deadline = Math.floor(Date.now() / 1000) + 52;
  env.sqlite.prepare("update mcpAccessKey set scopes=?, expiresAt=? where id=?")
    .run('["context:read"]', deadline * 1000, record.id);
  const renewed = await exchange(env, gateway, fromKey, "operate");
  expect(renewed.status).toBe(200);
  expect(decodeJwt(String(renewed.json.access_token))).toMatchObject({ exp: deadline, scope: "context:read" });
  expect((await exchange(env, gateway, fromKey, "operate", { scope: "context:write" })).json.error).toBe("invalid_scope");
  expect(await removeTeamMember(env.auth.security, workspace, teams[0]!, acme.member.id, acme.owner.id)).toBeUndefined();
  expect((await redeem()).status).toBe(400);
  for (const token of [oauth, fromKey]) {
    expect((await catalog(env, token)).status).toBe(401);
    expect((await exchange(env, gateway, token, "operate")).json.error).toBe("invalid_grant");
  }
});

it("refuses duplicate grant ownership, ambiguous consent, disabled clients and unverified accounts", async () => {
  const w = await world();
  const { token, clientId } = await personToken(w);
  const { sqlite } = w.env;
  const visible = async () => (await catalog(w.env, token)).status;
  sqlite.prepare(`insert into oauthConsent(id,clientId,userId,referenceId,scopes,createdAt,updatedAt)
    select 'duplicate',clientId,userId,referenceId,scopes,createdAt,updatedAt from oauthConsent where clientId=?`).run(clientId);
  // A second consent row has no matching authorization, even when its
  // current scopes are identical. Refuse rather than guessing an owner.
  expect(await visible()).toBe(401);
  sqlite.prepare("update oauthConsent set scopes='context:read' where id='duplicate'").run();
  expect(await visible()).toBe(401);
  sqlite.prepare("delete from oauthConsent where id='duplicate'").run();
  expect(await visible()).toBe(200);
  sqlite.prepare("update oauthClient set disabled=1 where clientId=?").run(clientId);
  expect(await visible()).toBe(401);
  sqlite.prepare("update oauthClient set disabled=0 where clientId=?").run(clientId);
  sqlite.prepare("update user set emailVerified=0 where id=?").run(w.acme.owner.id);
  expect(await visible()).toBe(401);
});
