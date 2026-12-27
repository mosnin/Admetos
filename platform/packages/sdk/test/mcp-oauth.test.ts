import { describe, expect, it } from "vitest";
import { connectGatewayOAuth, registerGatewayOAuth, type GatewayOAuthOptions } from "../src/mcp-oauth.js";

const issuer = "https://accounts.example.invalid";
const gatewayBase = "https://gateway.example.invalid/platform/mcp";
const endpoint = gatewayBase + "/acme/all";
const redirectUri = "http://127.0.0.1:62591/return";
const start = () => AbortSignal.timeout(5000);
const settings = (): GatewayOAuthOptions => ({
  client: { name: "Reader", version: "1" }, redirectUri, issuer, gatewayBase, workspace: "acme", surface: "all",
  scopes: ["drive:read"], signal: start(), authorize: async () => { throw Error("Unexpected sign-in"); },
  fetch: async () => { throw Error("Unexpected network request"); },
});

function fixture() {
  const requests: Request[] = [];
  const auth = issuer + "/.well-known/oauth-authorization-server";
  const resource = "https://gateway.example.invalid/.well-known/oauth-protected-resource/platform/mcp/acme/all";
  const register = issuer + "/oauth2/register";
  const network: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    requests.push(req);
    if (req.url === resource) return Response.json({
      resource: endpoint, authorization_servers: [issuer], scopes_supported: ["openid", "offline_access", "drive:read"],
      dpop_signing_alg_values_supported: ["ES256"],
    });
    if (req.url === auth) return Response.json({
      issuer, authorization_endpoint: issuer + "/oauth2/authorize", token_endpoint: issuer + "/oauth2/token",
      registration_endpoint: register, revocation_endpoint: issuer + "/oauth2/revoke",
      jwks_uri: issuer + "/.well-known/jwks.json", authorization_response_iss_parameter_supported: true,
      code_challenge_methods_supported: ["S256"], dpop_signing_alg_values_supported: ["ES256"],
    });
    if (req.url === register) return Response.json({
      client_id: "public-id", dpop_bound_access_tokens: true, token_endpoint_auth_method: "none", redirect_uris: [redirectUri],
    }, { status: 201 });
    throw Error("Unexpected destination");
  };
  return { requests, network, auth, resource, register };
}

describe("hosted sign-in", () => {
  it("pins both authorities and the public client before opening the browser", async () => {
    const w = fixture();
    const registered = await registerGatewayOAuth({ ...settings(), fetch: w.network });
    expect(registered).toEqual({ clientId: "public-id", url: endpoint, redirectUri });
    expect(w.requests.slice(0, 2).map(req => req.url).sort()).toEqual([w.auth, w.resource].sort());
    const registration = w.requests[2]!;
    expect(registration.url).toBe(w.register);
    expect(registration.method).toBe("POST");
    expect(await registration.json()).toEqual({
      client_name: "Reader", redirect_uris: [redirectUri], token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], dpop_bound_access_tokens: true,
    });
    const urls: URL[] = [];
    for (let i = 0; i < 2; i++) {
      await expect(connectGatewayOAuth({
        ...settings(), clientId: registered.clientId, fetch: w.network, authorize: async ({ url }) => {
          urls.push(new URL(url));
          throw new Error("Private browser data");
        },
      })).rejects.toMatchObject({ name: "GatewayOAuthError", stage: "authorization" });
    }
    expect(w.requests).toHaveLength(7);
    for (const req of w.requests) {
      expect(req.redirect).toBe("manual");
      expect(req.credentials).toBe("omit");
      expect(req.cache).toBe("no-store");
      expect(req.referrerPolicy).toBe("no-referrer");
      expect(req.headers.has("cookie") || req.headers.has("authorization")).toBe(false);
    }
    for (const url of urls) {
      expect(url.origin + url.pathname).toBe(issuer + "/oauth2/authorize");
      const p = url.searchParams;
      expect(Object.fromEntries(p)).toMatchObject({
        client_id: "public-id", redirect_uri: redirectUri, scope: "openid drive:read", response_type: "code",
        code_challenge_method: "S256", prompt: "consent", resource: endpoint,
      });
      expect(p.has("code_verifier")).toBe(false);
    }
    for (const field of ["code_challenge", "state", "nonce", "dpop_jkt"]) {
      const values = urls.map(url => url.searchParams.get(field));
      expect(values.every(value => value && value.length >= 32)).toBe(true);
      expect(new Set(values).size).toBe(2);
    }
  });

  it("rejects configuration before registration, discovery or sign-in", async () => {
    const w = fixture();
    const bad: Partial<GatewayOAuthOptions>[] = [
      { gatewayBase: "http://gateway.example.invalid" }, { issuer: issuer + "/auth" }, { issuer: issuer + "/" },
      { gatewayBase: gatewayBase + "/../other" }, { workspace: "acme/all" },
      { clientId: "invalid id" }, { client: { name: "\nClient", version: "1" } },
      { expected: { subject: "", organizationId: "test" } },
      ...["http://localhost:8888/callback", "http://127.0.0.1/callback", "file:///tmp/return", redirectUri + "?state=1",
        "https://user@host.example/callback", "https://host.example/callback#fragment"].map(redirectUri => ({ redirectUri })),
    ];
    for (const value of bad) {
      await expect(connectGatewayOAuth({ ...settings(), fetch: w.network, ...value })).rejects.toMatchObject({ stage: "configuration" });
    }
    await expect(registerGatewayOAuth({ ...settings(), fetch: w.network, signal: AbortSignal.abort() }))
      .rejects.toMatchObject({ stage: "cancelled" });
    expect(w.requests).toEqual([]);
  });

  it("stops on redirects, non-JSON, invalid text, large bodies and refused metadata", async () => {
    const w = fixture();
    const headers = { "content-type": "application/json" };
    let cancelled = 0;
    for (const response of [
      () => Response.redirect("https://other.invalid/"),
      () => new Response("invalid", { headers }),
      () => new Response(new Uint8Array([0xff]), { headers }),
      () => Response.json({ message: "private" }, { status: 429 }),
      ...[true, false].map(large => () => new Response(new ReadableStream<Uint8Array>({
        start(controller) { if (large) controller.enqueue(new Uint8Array(128 * 1024 + 1)); },
        cancel() { cancelled++; },
      }), { headers: large ? headers : { "content-type": "text/plain" } })),
    ]) {
      await expect(registerGatewayOAuth({ ...settings(), fetch: async (input, init) =>
        String(input) === w.resource ? response() : w.network(input, init) })).rejects.toMatchObject({ stage: "discovery" });
    }
    expect(w.requests.every(req => req.url === w.auth)).toBe(true);
    expect(cancelled).toBe(2);
  });

  it("cancels even when an injected network or browser does not respond", async () => {
    for (const browser of [false, true]) {
      const c = new AbortController();
      const w = fixture();
      let waiting!: () => void;
      const started = new Promise<void>(resolve => { waiting = resolve; });
      const hang = async () => { waiting(); return new Promise<never>(() => {}); };
      const task = connectGatewayOAuth({
        ...settings(), clientId: "public-id", signal: c.signal, fetch: browser ? w.network : hang, authorize: hang,
      });
      await started;
      c.abort();
      await expect(task).rejects.toMatchObject({ stage: "cancelled" });
      expect(w.requests).toHaveLength(browser ? 2 : 0);
    }
  });
});
