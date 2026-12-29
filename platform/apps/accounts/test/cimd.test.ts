import { describe, expect, it } from "vitest";
import { MCP_CLIENT_SCOPES, MCP_ORIGIN } from "@admetos/contracts";
import { pkcePair } from "@admetos/sdk";
import { CIMD_MAX_BYTES, isMetadataClientId, metadataFromDocument } from "../src/cimd.js";
import { ISSUER, consent, follow, manifest, org, register, setup, type Env } from "./helpers.js";

/**
 * Client ID metadata documents (ADR 0058): a client names itself by an https
 * URL and Accounts reads the document there, through the guarded fetch.
 */

const CLIENT_ID = "https://chatgpt.example.com/oauth/client.json";
const REDIRECT = "https://chatgpt.example.com/connector_platform_oauth_redirect";
const PUBLIC = "93.184.216.34";

interface Host {
  addresses: string[];
  answer?: (req: { headers: Headers }) => Response;
}

/** A network of named hosts; records every fetch and checks redirects are never followed. */
function network(hosts: Record<string, Host>) {
  const fetched: { url: string; headers: Headers }[] = [];
  return {
    fetched,
    fetcher: {
      resolve: async (host: string) => hosts[host]?.addresses ?? [],
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const headers = new Headers(init?.headers);
        fetched.push({ url: url.toString(), headers });
        expect(init?.redirect).toBe("manual");
        const answer = hosts[url.hostname]?.answer;
        if (!answer) throw new TypeError("unreachable");
        return answer({ headers });
      }) as typeof fetch,
    },
  };
}

function doc(overrides: Record<string, unknown> = {}) {
  return { client_id: CLIENT_ID, client_name: "ChatGPT", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", ...overrides };
}

function json(body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", ...headers } });
}

async function world(answer: Host["answer"], addresses = [PUBLIC]) {
  const net = network({ "chatgpt.example.com": { addresses, ...(answer ? { answer } : {}) } });
  const env = await setup({ clientMetadataFetcher: net.fetcher });
  await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
  const acme = await org(env, "acme");
  return { env, net, acme };
}

/** Start the code flow as the metadata document's client; where it lands. */
async function authorize(w: Awaited<ReturnType<typeof world>>, clientId = CLIENT_ID) {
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
  const step = await follow(w.acme.owner.browser, url.toString());
  return { step, verifier };
}

async function signIn(w: Awaited<ReturnType<typeof world>>) {
  const { step, verifier } = await authorize(w);
  expect(new URL(step.url).pathname).toBe("/consent");
  const callback = new URL(await consent(w.acme.owner.browser, step.url));
  expect(callback.origin + callback.pathname).toBe(REDIRECT);
  expect(callback.searchParams.get("iss")).toBe(ISSUER);
  const res = await w.env.app.request(`${ISSUER}/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: callback.searchParams.get("code")!,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
      client_id: CLIENT_ID,
      resource: `${MCP_ORIGIN}/acme`,
    }).toString(),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

function clients(env: Env) {
  return env.sqlite.prepare(`select "clientId", "clientDiscoveryId", "clientSecret", "tokenEndpointAuthMethod", "skipConsent", "scopes" from "oauthClient" where "clientId" = ?`).all(CLIENT_ID) as Record<string, unknown>[];
}

/** Where a refused client lands: an error page, or the issuer's error answer; never consent. */
async function refusedWith(w: Awaited<ReturnType<typeof world>>): Promise<string> {
  const { step } = await authorize(w);
  expect(new URL(step.url).pathname).not.toBe("/consent");
  const u = new URL(step.url);
  return (u.searchParams.get("error_description") ?? u.searchParams.get("error") ?? (await step.res.text())).toLowerCase();
}

describe("client ID metadata documents", () => {
  it("are advertised in both discovery documents, with issuer identification", async () => {
    const { env } = await world(undefined);
    for (const path of ["/.well-known/oauth-authorization-server", "/.well-known/openid-configuration"]) {
      const meta = (await (await env.app.request(`${ISSUER}${path}`)).json()) as Record<string, unknown>;
      expect(meta.client_id_metadata_document_supported, path).toBe(true);
      expect(meta.token_endpoint_auth_methods_supported, path).toContain("none");
      expect(meta.token_endpoint_auth_methods_supported, path).not.toContain("private_key_jwt");
      expect(meta.authorization_response_iss_parameter_supported, path).toBe(true);
    }
  });

  it("sign a person in through a client named by its document, which chooses only a name and redirects", async () => {
    const w = await world(() => json(doc({ scope: "openid org:admin", grant_types: ["authorization_code", "client_credentials"] }), { etag: '"v1"' }));
    const { step } = await authorize(w);
    expect(new URL(step.url).pathname).toBe("/consent");
    expect(await step.res.text()).toContain("ChatGPT");
    const row = clients(w.env)[0]!;
    expect(row.clientDiscoveryId).toBe("cimd");
    expect(row.clientSecret).toBeNull();
    expect(row.tokenEndpointAuthMethod).toBe("none");
    expect(Boolean(row.skipConsent)).toBe(false);
    expect(String(row.scopes)).not.toContain("org:admin");
    const out = await signIn(w);
    expect(out.status, JSON.stringify(out.json)).toBe(200);
    expect(typeof out.json.access_token).toBe("string");
    expect(w.net.fetched.every((f) => f.url === CLIENT_ID)).toBe(true);
  });

  it("negotiates public PKCE when a client offers it alongside a signed assertion preference", async () => {
    // The stable ChatGPT client document uses both fields. The provider's
    // other grants, issuer keys and optional methods stay outside Accounts.
    const w = await world(() => json(doc({
      token_endpoint_auth_method: "private_key_jwt",
      token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
      token_endpoint_auth_signing_alg: "RS256",
      grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"],
      response_types: ["code"],
      jwks_uri: "https://chatgpt.example.com/oauth/jwks.json",
    })));
    const out = await signIn(w);
    expect(out.status).toBe(200);
    expect(typeof out.json.access_token).toBe("string");
    const [client] = clients(w.env);
    expect(client?.tokenEndpointAuthMethod).toBe("none");
    expect(client?.clientSecret).toBeNull();
    expect(Boolean(client?.skipConsent)).toBe(false);
    expect(w.net.fetched.every((f) => f.url === CLIENT_ID)).toBe(true);
  });

  it("refuses malformed and incompatible offers even if the legacy field says none", async () => {
    for (const offered of [[], null, "none", ["none", false], ["none", ""], ["client_secret_basic", "none"], ["private_key_jwt"], ["client_secret_basic"]]) {
      expect(metadataFromDocument(doc({ token_endpoint_auth_methods_supported: offered }), CLIENT_ID)).toBeTypeOf("string");
    }
    const w = await world(() => json(doc({ token_endpoint_auth_methods_supported: ["private_key_jwt"] })));
    await refusedWith(w);
    expect(clients(w.env)).toHaveLength(0);
  });

  it("accepts only consistent offers and a common code flow", () => {
    for (const override of [
      { token_endpoint_auth_method: "private_key_jwt", token_endpoint_auth_methods_supported: ["none"] },
      { grant_types: [] }, { grant_types: ["client_credentials"] }, { grant_types: ["authorization_code", null] },
      { response_types: ["token"] }, { response_types: "code" },
    ]) expect(metadataFromDocument(doc(override), CLIENT_ID)).toBeTypeOf("string");
    expect(metadataFromDocument(doc({ grant_types: ["authorization_code", "client_credentials"] }), CLIENT_ID))
      .toMatchObject({ grant_types: ["authorization_code"], token_endpoint_auth_method: "none" });
  });

  it("are refused when the document names another client", async () => {
    const w = await world(() => json(doc({ client_id: "https://chatgpt.example.com/oauth/other.json" })));
    expect(await refusedWith(w)).toContain("invalid_client");
    expect(clients(w.env)).toHaveLength(0);
  });

  it("are refused when the document asks for a client secret", async () => {
    const w = await world(() => json(doc({ token_endpoint_auth_method: "client_secret_basic" })));
    await refusedWith(w);
    expect(clients(w.env)).toHaveLength(0);
  });

  it("are refused past the size cap, declared or not", async () => {
    const big = JSON.stringify(doc({ client_name: "x".repeat(CIMD_MAX_BYTES) }));
    const declared = await world(() => new Response(big, { status: 200, headers: { "content-type": "application/json", "content-length": String(big.length) } }));
    await refusedWith(declared);
    expect(clients(declared.env)).toHaveLength(0);
    const streamed = await world(() => new Response(new Blob([big]).stream(), { status: 200, headers: { "content-type": "application/json" } }));
    await refusedWith(streamed);
    expect(clients(streamed.env)).toHaveLength(0);
  });

  it("are never fetched from a private address, and a redirect is never followed", async () => {
    const internal = await world(() => json(doc()), ["10.0.0.7"]);
    await refusedWith(internal);
    expect(internal.net.fetched).toHaveLength(0);
    const moved = await world(() => new Response(null, { status: 302, headers: { location: "https://chatgpt.example.com/elsewhere.json" } }));
    await refusedWith(moved);
    expect(moved.net.fetched.map((f) => f.url)).toEqual([CLIENT_ID]);
  });

  it("are only https URLs with a path, nothing else", () => {
    expect(isMetadataClientId(CLIENT_ID)).toBe(true);
    for (const id of ["http://chatgpt.example.com/c.json", "https://chatgpt.example.com/", "https://chatgpt.example.com/a/../c.json", "https://u:p@chatgpt.example.com/c.json", "https://chatgpt.example.com/c.json#x", "mcp_client_1"]) {
      expect(isMetadataClientId(id), id).toBe(false);
    }
    expect(metadataFromDocument([], CLIENT_ID)).toBeTypeOf("string");
    expect(metadataFromDocument(doc({ redirect_uris: [] }), CLIENT_ID)).toBeTypeOf("string");
  });

  it("are cached and revalidated by ETag", async () => {
    const w = await world(({ headers }) => (headers.get("if-none-match") === '"v1"' ? new Response(null, { status: 304, headers: { etag: '"v1"' } }) : json(doc(), { etag: '"v1"', "cache-control": "max-age=300" })));
    await authorize(w);
    await authorize(w);
    // Fresh: read once for two sign-ins.
    expect(w.net.fetched).toHaveLength(1);
    // Stale: revalidated with the ETag, and a 304 keeps the client.
    w.env.sqlite.prepare(`update "clientMetadataCache" set "freshUntil" = 0`).run();
    const { step } = await authorize(w);
    expect(new URL(step.url).pathname).toBe("/consent");
    expect(w.net.fetched).toHaveLength(2);
    expect(w.net.fetched[1]!.headers.get("if-none-match")).toBe('"v1"');
  });
});
