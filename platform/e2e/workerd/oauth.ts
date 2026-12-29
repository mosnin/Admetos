import { connectGatewayOAuth } from "@admetos/sdk/mcp-oauth";
import { expect } from "vitest";
import { MCP_ORIGIN } from "@admetos/contracts";
import type { GatewayProofs } from "@admetos/sdk/mcp-client";
import { pkcePair } from "@admetos/sdk";
import { ISSUER, queryOf, type Browser } from "@admetos/accounts/test/helpers.js";
import type { start } from "./stack.mjs";

/** Test-only human review through the same script-free choices. */
export async function approveReadFields(
  fields: URLSearchParams, firstReads: string, submit: (fields: URLSearchParams) => Promise<Response>,
  inputs?: string, proofs = true, issueTogether?: true,
) {
  fields.set("readList", firstReads);
  fields.set("minutes", "15");
  fields.set("step", "preview");
  if (inputs) {
    fields.set("oncePerTool", "yes");
    fields.set("readInputs", inputs);
    if (issueTogether) fields.set("issueTogether", "yes");
  }
  const preview = await submit(fields);
  expect(preview.status).toBe(200);
  const page = await preview.text();
  if (firstReads.includes("drive:app")) expect(page).toContain("Some scopes can also cover actions");
  expect(page).toContain(proofs ? "proof of possession (DPoP)" : "This client uses bearer tokens");
  expect(page).not.toContain(">drive:write<");
  expect(page).not.toContain(">events:read<");
  const form = page.split('aria-label="Confirm read access">')[1]!.split("</form>")[0]!;
  if (inputs) {
    expect(page).toContain("One ticket per selected tool");
    expect(page.includes('name="issueTogether" value="yes"')).toBe(!!issueTogether);
    fields.delete("readInputs");
  }
  for (const key of ["start", "readReview", ...(inputs ? ["inputReview"] : [])]) {
    const value = new RegExp(`name="${key}" value="([^"]+)"`).exec(form)?.[1];
    expect(value).toBeTruthy();
    fields.set(key, value!.replaceAll("&quot;", '"').replaceAll("&amp;", "&"));
  }
  fields.set("confirm", "yes");
  fields.set("step", "approve");
}

/** A local OAuth host. Use the ephemeral member session for consent only.
 * Normal registration and token requests carry no browser cookies. Never
 * follow an authorization code to a listener or return it to the test. */
export async function oauthHost(
  stack: Pick<Awaited<ReturnType<typeof start>>, "send">, browser: Browser, slug: string, proofs?: GatewayProofs,
  firstReads?: string, inputs?: string, permission = "drive:read", issueTogether?: true,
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
      response_type: "code", client_id, redirect_uri: redirect, resource,
      scope: "openid offline_access " + permission + (firstReads && permission === "drive:read" ? " drive:app drive:write events:read" : ""),
      code_challenge: challenge, code_challenge_method: "S256", state: "worker-check", prompt: "consent",
      ...(proofs ? { dpop_jkt: proofs.thumbprint } : {}),
    }).toString();
    const callback = await approveScopes(stack, browser, url, redirect, scopes, !!proofs, firstReads, inputs, issueTogether);
    return () => token({
      grant_type: "authorization_code", code: callback.searchParams.get("code")!, redirect_uri: redirect,
      code_verifier: verifier,
    });
  }
  const choices = ["offline_access", permission];
  const first = await (await reviewScopes(choices))();
  const rotated = await renew(first);
  if (firstReads) return { current: rotated.access_token, previous: [], original: first.access_token, clientId: client_id };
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

export async function approveScopes(
  stack: Pick<Awaited<ReturnType<typeof start>>, "send">, browser: Browser, url: URL, redirect: string,
  scopes: readonly string[], proofs: boolean, firstReads?: string, inputs?: string, issueTogether?: true,
) {
  const form = "application/x-www-form-urlencoded";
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
      if (inputs) {
        expect(html).toContain("Choose one-time reads");
        if (html.includes("This workspace requires a separate ticket")) {
          expect(html).not.toContain('name="permission"');
          expect(html).toContain("Sign in only");
        }
      } else if (scopes[1]) expect(html).toContain(`name="permission" value="${scopes[1]}"`);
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
  const fields = new URLSearchParams({ oauth_query: queryOf(current.href), mcp_review: review });
  const submit = (body: URLSearchParams) => stack.send("accounts", ISSUER + (firstReads ? "/consent/reads" : "/consent"), {
    method: "POST", headers: { origin: ISSUER, cookie: browser.cookieHeader(), "content-type": form },
    body: body.toString(),
  });
  if (firstReads) {
    fields.set("stay", "yes");
    await approveReadFields(fields, firstReads, submit, inputs, proofs, issueTogether);
  } else {
    fields.set("accept", "true");
    for (const scope of scopes) fields.append("permission", scope);
  }
  const approve = await submit(fields);
  await approve.body?.cancel();
  expect(approve.status).toBe(303);
  const callback = new URL(approve.headers.get("location")!);
  expect(callback.origin + callback.pathname).toBe(redirect);
  expect(callback.searchParams.get("state")).toBe(url.searchParams.get("state"));
  return callback;
}

/** Run SDK discovery, registration, consent, PKCE, proof and refresh
 * against the local bundles. Alternate gateways after every MCP POST. */
export async function changeSession(
  stack: Pick<Awaited<ReturnType<typeof start>>, "send" | "replica">, browser: Browser, workspace: string,
) {
  const scopes = ["drive:read", "drive:write", "offline_access"] as const;
  let posts = 0;
  return connectGatewayOAuth({
    workspace, scopes, issuer: ISSUER, gatewayBase: MCP_ORIGIN, signal: AbortSignal.timeout(15_000),
    client: { name: "Local review", version: "1" }, redirectUri: "http://127.0.0.1:6274/oauth/callback",
    authorize: async ({ url, redirectUri }) => (await approveScopes(stack, browser, new URL(url), redirectUri, scopes, true)).href,
    fetch: async (input, init) => {
      const req = new Request(input, init);
      const origin = new URL(req.url).origin;
      if (req.headers.has("cookie") || req.credentials !== "omit" || req.redirect !== "manual") throw Error("Unsafe SDK request");
      if (origin !== ISSUER && origin !== MCP_ORIGIN) throw Error("Unexpected origin");
      // Local workerd transports accept a string payload. Do not pass
      // a live Node request stream across a Worker RPC boundary.
      const options = { method: req.method, headers: req.headers, body: req.body ? await req.text() : undefined };
      if (origin === MCP_ORIGIN && req.method === "POST") {
        if (!req.headers.has("dpop") || !req.headers.get("authorization")?.startsWith("DPoP ")) throw Error("Missing proof");
        if (++posts % 2 === 0) return stack.replica(req.url, options);
      }
      return stack.send(origin === MCP_ORIGIN ? "mcp" : "accounts", req.url, options);
    },
  });
}
