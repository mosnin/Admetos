import { describe, expect, it } from "vitest";
import { createLocalJWKSet, type JSONWebKeySet } from "jose";
import { MCP_ORIGIN } from "@admetos/contracts";
import { checkMcpOAuth, formatMcpCheck } from "@admetos/mcp-check";
import { ISSUER, consent, follow, manifest, operatorBrowser, org, registerThroughPage, setup } from "@admetos/accounts/test/helpers.js";
import { httpAccounts } from "@admetos/mcp/src/accounts.js";
import { createGateway, gatewayTokenVerifier } from "@admetos/mcp/src/gateway.js";
import { memoryPolicy } from "@admetos/mcp/src/policy.js";

/**
 * MCPJam's OAuth conformance flow against the gateway and the real Accounts,
 * in process (docs/testing/mcp.md): the client finds the gateway's protected
 * resource metadata, Accounts' metadata, registers itself (RFC 7591), runs
 * the code flow with PKCE and `resource`, and calls the gateway with the
 * token it got. (MCPJam's optional tools/list verification dials the real
 * network, not the fetch given here, so it is left off.) The person who signs in and accepts is played by the Accounts test
 * browser: when MCPJam opens the authorization URL, the browser follows it
 * through the real consent page and hands back the redirect with the code.
 */

const REDIRECT = "http://127.0.0.1:6274/oauth/callback";

describe("the gateway's OAuth, under MCPJam", () => {
  it("passes every step from discovery to a tool list", { timeout: 120_000 }, async () => {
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

    const consented: string[] = [];
    const network = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      if (url.origin === MCP_ORIGIN) return gateway.fetch(req);
      if (url.origin !== ISSUER) throw new TypeError(`no route to ${req.url}`);
      if (url.pathname === "/oauth2/authorize" && req.method === "GET") {
        // The person: signed in, they accept on the consent page; the client sees the redirect back.
        const step = await follow(acme.owner.browser, req.url);
        expect(new URL(step.url).pathname).toBe("/consent");
        const callback = await consent(acme.owner.browser, step.url);
        consented.push(callback);
        return new Response(null, { status: 302, headers: { location: callback } });
      }
      // 127.0.0.1 is the address Accounts counts registrations by; the test is one client.
      if (url.pathname === "/oauth2/register") req.headers.set("cf-connecting-ip", "203.0.113.9");
      return env.app.request(req);
    }) as typeof fetch;

    const results = await checkMcpOAuth(
      { url: `${MCP_ORIGIN}/acme`, fetch: network },
      {
        config: {
          protocolVersion: "2025-11-25",
          registrationStrategy: "dcr",
          auth: { mode: "headless" },
          redirectUrl: REDIRECT,
          stepTimeout: 15_000,
        },
        mustPass: [
          "received_401_unauthorized",
          "received_resource_metadata",
          "received_authorization_server_metadata",
          "received_client_credentials",
          "received_authorization_code",
          "received_access_token",
          "authenticated_mcp_request",
          "complete",
        ],
      },
    );
    const failures = results.filter((r) => !r.ok);
    if (process.env.MCP_CHECK_VERBOSE === "1") console.log(formatMcpCheck({ ok: !failures.length, results, tools: [], failures: [] }));
    expect(failures, formatMcpCheck({ ok: false, results, tools: [], failures: [] })).toEqual([]);
    expect(consented).toHaveLength(1);
  });
});
