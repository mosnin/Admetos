import { expect } from "vitest";
import { MCP_ORIGIN } from "@admetos/contracts";
import type { GatewayProofs } from "@admetos/sdk/mcp-client";
import { pkcePair } from "@admetos/sdk";
import { ISSUER, queryOf, type Browser } from "@admetos/accounts/test/helpers.js";
import type { start } from "./stack.mjs";

/** A local OAuth host. Use the ephemeral member session for consent only.
 * Normal registration and token requests carry no browser cookies. Never
 * follow an authorization code to a listener or return it to the test. */
export async function oauthHost(
  stack: Pick<Awaited<ReturnType<typeof start>>, "send">, browser: Browser, slug: string, proofs?: GatewayProofs,
) {
  const resource = MCP_ORIGIN + "/" + slug;
  const redirect = "http://127.0.0.1:6274/oauth/callback";
  const client = await stack.send("accounts", ISSUER + "/oauth2/register", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Local OAuth host", redirect_uris: [redirect],
      ...(proofs ? { dpop_bound_access_tokens: true } : {}) }),
  });
  expect(client.ok).toBe(true);
  const { client_id } = await client.json() as { client_id: string };
  const form = "application/x-www-form-urlencoded";
  type Tokens = { access_token: string; token_type: string; refresh_token?: string; error?: string };
  async function token(params: Record<string, string>, status = 200) {
    const response = await stack.send("accounts", ISSUER + "/oauth2/token", {
      method: "POST", headers: { "content-type": form, ...(proofs ? { DPoP: await proofs.tokenProof() } : {}) },
      body: new URLSearchParams({ client_id, resource, ...params }).toString(),
    });
    const result = await response.json() as Tokens;
    expect(response.status, result.error).toBe(status);
    if (status === 200) {
      expect(typeof result.access_token).toBe("string");
      expect(result.token_type.toLowerCase()).toBe(proofs ? "dpop" : "bearer");
    } else expect(result.error).toBe("invalid_grant");
    return result;
  }
  function renew(tokens: Tokens, status = 200) {
    expect(typeof tokens.refresh_token).toBe("string");
    return token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token! }, status);
  }
  async function reviewScopes(scopes: readonly string[]) {
    const { verifier, challenge } = await pkcePair();
    const url = new URL(ISSUER + "/oauth2/authorize");
    url.search = new URLSearchParams({
      response_type: "code", client_id, redirect_uri: redirect, resource, scope: "openid offline_access drive:read",
      code_challenge: challenge, code_challenge_method: "S256", state: "worker-check", prompt: "consent",
      ...(proofs ? { dpop_jkt: proofs.thumbprint } : {}),
    }).toString();
    let current = url;
    let review = "";
    for (let i = 0; i < 8; i++) {
      const page = await stack.send("accounts", current.href, {
        headers: { cookie: browser.cookieHeader(), accept: "text/html" },
      });
      let location = page.headers.get("location");
      // Local dispatch may supply Sec-Fetch-Mode: cors. The provider then
      // serializes its redirect as JSON instead of using a Location header.
      if (!location && page.ok && page.headers.get("content-type")?.startsWith("application/json")) {
        const body = await page.json() as { redirect?: boolean; url?: string };
        expect(body.redirect).toBe(true);
        expect(typeof body.url).toBe("string");
        location = body.url!;
      } else if (!location && current.pathname === "/consent") {
        const html = await page.text();
        review = /name="mcp_review" value="([^"]+)"/.exec(html)?.[1] ?? "";
        expect(html).toContain('name="permission" value="drive:read"');
        expect(html).toContain(proofs ? "private key with every MCP request" : "This registration can use bearer tokens");
      } else await page.body?.cancel();
      if (!location) {
        expect(page.status).toBe(200);
        break;
      }
      current = new URL(location, ISSUER);
      expect(current.origin).toBe(ISSUER);
    }
    expect(current.pathname).toBe("/consent");
    expect(review).toBeTruthy();
    const fields = new URLSearchParams({ accept: "true", oauth_query: queryOf(current.href), mcp_review: review });
    for (const scope of scopes) fields.append("permission", scope);
    const approve = await stack.send("accounts", ISSUER + "/consent", {
      method: "POST", headers: { origin: ISSUER, cookie: browser.cookieHeader(), "content-type": form },
      body: fields.toString(),
    });
    await approve.body?.cancel();
    expect(approve.status).toBe(303);
    const callback = new URL(approve.headers.get("location")!);
    expect(callback.origin + callback.pathname).toBe(redirect);
    expect(callback.searchParams.get("state")).toBe("worker-check");
    return () => token({
      grant_type: "authorization_code", code: callback.searchParams.get("code")!, redirect_uri: redirect,
      code_verifier: verifier,
    });
  }
  const choices = ["offline_access", "drive:read"];
  const first = await (await reviewScopes(choices))();
  const rotated = await renew(first);
  const login = await (await reviewScopes([]))();
  expect(login.refresh_token).toBeUndefined();
  const restored = await (await reviewScopes(choices))();
  await renew(rotated, 400);
  // An old retired refresh must leave the new grant usable.
  const current = await renew(restored);
  return {
    current: current.access_token, previous: [first.access_token, rotated.access_token, login.access_token],
  };
}
