import { beforeAll, describe, expect, it } from "vitest";
import { createLocalJWKSet, decodeJwt, type JSONWebKeySet } from "jose";
import { MCP_AUDIENCE, MCP_ORIGIN } from "@admetos/contracts";
import { CLIENT_PROFILES, checkMcpClient, type ClientProfileId, type McpClientProfile, type McpEndpoint } from "@admetos/conformance";
import { pkcePair } from "@admetos/sdk";
import { ISSUER, consent, follow, manifest, operatorBrowser, org, person, registerThroughPage, setup, type Browser } from "@admetos/accounts/test/helpers.js";
import { httpAccounts } from "@admetos/mcp/src/accounts.js";
import { createGateway, gatewayTokenVerifier } from "@admetos/mcp/src/gateway.js";
import { memoryPolicy } from "@admetos/mcp/src/policy.js";

/**
 * "Any AI connects once" (ADR 0058): every major client, as a profile, adds
 * the gateway as a remote connector against the real Accounts and the real
 * gateway, in process. For each one: the 401 and its resource metadata,
 * Accounts' two discovery documents, dynamic registration with the client's
 * own redirect URI, the code flow with PKCE S256 and `resource` (the person
 * accepting on the real consent page), the token's audience, and then
 * initialize, tools/list and one tool call as that client sends them
 * (`checkMcpClient`, the same check the conformance kit runs on a product's
 * own endpoint). Nothing leaves the process.
 */

type World = Awaited<ReturnType<typeof world>>;

async function world() {
  const env = await setup();
  const accountsFetch = ((input: RequestInfo | URL, init?: RequestInit) => Promise.resolve(env.app.request(String(input), init))) as typeof fetch;
  const jwks = createLocalJWKSet((await (await env.app.request(`${ISSUER}/.well-known/jwks.json`)).json()) as JSONWebKeySet);
  const operator = await operatorBrowser(env);
  const client = await registerThroughPage(env, { ...(manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }) as object), name: "Admetos MCP" }, { browser: operator });
  const acme = await org(env, "acme");
  const gateway = createGateway({
    origin: MCP_ORIGIN,
    issuer: ISSUER,
    verify: gatewayTokenVerifier({ issuer: ISSUER, jwks }),
    accounts: httpAccounts({ issuer: ISSUER, clientId: client.clientId, clientSecret: client.clientSecret!, fetch: accountsFetch }),
    fetch: (async (input: RequestInfo | URL) => {
      throw new TypeError(`no app at ${String(input)}`);
    }) as typeof fetch,
    resolve: async () => ["93.184.216.34"],
    policy: memoryPolicy(),
    log: () => undefined,
  });

  let clients = 0;
  /** The network a client sees: the gateway and Accounts, and the person on the consent page. Each client calls from its own address, as each would. */
  function network(browser: Browser, consented: string[]) {
    const address = `198.51.${++clients}.7`;
    let ip = 0;
    return async (req: Request): Promise<Response> => {
      const url = new URL(req.url);
      if (url.origin === MCP_ORIGIN) {
        const headers = new Headers(req.headers);
        headers.set("cf-connecting-ip", address);
        return gateway.fetch(new Request(req, { headers }));
      }
      if (url.origin !== ISSUER) throw new TypeError(`no route to ${req.url}`);
      if (url.pathname === "/oauth2/authorize" && req.method === "GET") {
        const step = await follow(browser, req.url);
        expect(new URL(step.url).pathname).toBe("/consent");
        const callback = await consent(browser, step.url);
        consented.push(callback);
        return new Response(null, { status: 302, headers: { location: callback } });
      }
      // Accounts counts registrations per address; each client here registers from its own.
      if (url.pathname === "/oauth2/register") {
        const headers = new Headers(req.headers);
        headers.set("cf-connecting-ip", `203.0.${clients}.${++ip}`);
        return env.app.request(new Request(req, { headers }));
      }
      return env.app.request(req);
    };
  }

  return { env, acme, network };
}

/**
 * What an OAuth client does once it has the 401: read the resource metadata,
 * the authorization server's metadata, register (RFC 7591), send the person
 * to authorize with PKCE and `resource`, and redeem the code. Resolves the
 * access token and what each step said.
 */
async function signIn(fetch: (req: Request) => Promise<Response>, profile: McpClientProfile, resource: string) {
  const origin: Record<string, string> = profile.origin ? { origin: profile.origin } : {};
  const challenge = await fetch(new Request(resource, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...origin }, body: "{}" }));
  const prmUrl = /resource_metadata="([^"]+)"/.exec(challenge.headers.get("www-authenticate") ?? "")![1]!;
  const prm = (await (await fetch(new Request(prmUrl, { headers: origin }))).json()) as { resource: string; authorization_servers: string[] };
  const as = (await (await fetch(new Request(`${prm.authorization_servers[0]}/.well-known/oauth-authorization-server`, { headers: origin }))).json()) as Record<string, string>;
  const reg = await fetch(
    new Request(as.registration_endpoint!, {
      method: "POST",
      headers: { "content-type": "application/json", ...origin },
      body: JSON.stringify({ client_name: profile.name, redirect_uris: [profile.redirectUri], grant_types: ["authorization_code", "refresh_token"], token_endpoint_auth_method: "none" }),
    }),
  );
  expect(reg.status, `${profile.id} registration`).toBe(201);
  const { client_id } = (await reg.json()) as { client_id: string };
  const { verifier, challenge: codeChallenge } = await pkcePair();
  const authorize = new URL(as.authorization_endpoint!);
  authorize.search = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: profile.redirectUri!,
    scope: "openid offline_access org:read context:read",
    state: `st-${profile.id}`,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    resource: prm.resource,
  }).toString();
  const back = new URL((await fetch(new Request(authorize.toString()))).headers.get("location")!);
  expect(`${back.origin}${back.pathname}`, `${profile.id} redirect`).toBe(profile.redirectUri);
  expect(back.searchParams.get("state")).toBe(`st-${profile.id}`);
  expect(back.searchParams.get("iss"), "RFC 9207 iss on the redirect").toBe(ISSUER);
  const token = await fetch(
    new Request(as.token_endpoint!, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", ...origin },
      body: new URLSearchParams({ grant_type: "authorization_code", code: back.searchParams.get("code")!, redirect_uri: profile.redirectUri!, client_id, code_verifier: verifier, resource: prm.resource }).toString(),
    }),
  );
  if (profile.origin) expect(token.headers.get("access-control-allow-origin")).toBe(profile.origin);
  const body = (await token.json()) as { access_token?: string; refresh_token?: string };
  expect(body.access_token, `${profile.id} token: ${JSON.stringify(body)}`).toBeTruthy();
  return { accessToken: body.access_token!, refreshToken: body.refresh_token, clientId: client_id };
}

/** The gateway as one client meets it: signed in through OAuth, or with a token the person pasted. */
function endpoint(w: World, browser: Browser, url: string, pasted?: () => Promise<string>) {
  const consented: string[] = [];
  const fetch = w.network(browser, consented);
  const tokens: { accessToken: string; refreshToken?: string }[] = [];
  const ep: McpEndpoint = {
    url,
    fetch,
    authorizationServer: true,
    async token(profile) {
      if (profile.auth === "bearer") return pasted!();
      const t = await signIn(fetch, profile, url);
      tokens.push(t);
      return t.accessToken;
    },
  };
  return { ep, consented, tokens };
}

let w: World;
beforeAll(async () => {
  w = await world();
}, 120_000);

describe("any AI connects once: the client matrix against the gateway", () => {
  const ids = Object.keys(CLIENT_PROFILES) as ClientProfileId[];

  it.each(ids)("%s connects, signs in, lists and calls", { timeout: 60_000 }, async (id) => {
    const profile: McpClientProfile = CLIENT_PROFILES[id];
    // A pasted token is one the person got from an OAuth client of their own (ADR 0058: no long-lived keys yet).
    const pasted = async () => (await signIn(w.network(w.acme.owner.browser, []), CLIENT_PROFILES["claude-code"], `${MCP_ORIGIN}/acme`)).accessToken;
    const { ep, consented, tokens } = endpoint(w, w.acme.owner.browser, `${MCP_ORIGIN}/acme`, pasted);
    expect(await checkMcpClient(profile, ep)).toEqual([]);
    if (profile.auth === "oauth") {
      expect(consented).toHaveLength(1);
      const claims = decodeJwt(tokens[0]!.accessToken);
      expect(claims.aud === MCP_AUDIENCE || (Array.isArray(claims.aud) && claims.aud.includes(MCP_AUDIENCE))).toBe(true);
      expect((claims.org as { slug?: string }).slug).toBe("acme");
      expect(tokens[0]!.refreshToken, "offline_access gives a refresh token").toBeTruthy();
    }
  });

  it("also connects at /<slug>/all, every federated tool", { timeout: 60_000 }, async () => {
    const { ep } = endpoint(w, w.acme.owner.browser, `${MCP_ORIGIN}/acme/all`);
    expect(await checkMcpClient(CLIENT_PROFILES.chatgpt, ep)).toEqual([]);
  });

  it("connects a person with no company, at their personal space's address", { timeout: 60_000 }, async () => {
    const solo = await person(w.env, "solo@example.com");
    const row = w.env.sqlite
      .prepare(`select o.slug as slug from organization o join member m on m."organizationId" = o.id where m."userId" = ?`)
      .get(solo.id) as { slug: string } | undefined;
    expect(row?.slug, "every account has a personal space").toBeTruthy();
    const { ep, tokens } = endpoint(w, solo.browser, `${MCP_ORIGIN}/${row!.slug}`);
    expect(await checkMcpClient(CLIENT_PROFILES.claude, ep)).toEqual([]);
    expect((decodeJwt(tokens[0]!.accessToken).org as { slug?: string }).slug).toBe(row!.slug);
  });

  it("refuses one workspace's token at another's address", { timeout: 60_000 }, async () => {
    const globex = await org(w.env, "globex");
    const { ep } = endpoint(w, globex.owner.browser, `${MCP_ORIGIN}/globex`);
    const token = await ep.token(CLIENT_PROFILES.claude);
    const res = await ep.fetch(
      new Request(`${MCP_ORIGIN}/acme`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );
    expect(res.status).toBe(403);
  });
});
