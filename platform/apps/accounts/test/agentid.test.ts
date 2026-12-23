import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { AGENTID_ISSUER as issuer } from "../src/agentid.js";
import { Browser, ISSUER, consent, exchange, follow, location, manifest, person, queryOf, register, setup, startAuthorize } from "./helpers.js";

afterEach(() => { vi.unstubAllGlobals(); });

// Real AgentMail helper and Better Auth OIDC verification. Only the remote
// endpoints are fixtures, including a separately signed ID token per exchange.
async function fixture() {
  const env = await setup({ agentId: true });
  const browser = new Browser(env);
  const key = await generateKeyPair("ES256");
  const jwk = { ...await exportJWK(key.publicKey), alg: "ES256", kid: "agent-key", use: "sig" };
  const profile = { sub: "agent-123", email: "agent@example.com", email_verified: true, owner_email: "owner@example.com" };
  const claims = { ...profile, aud: ISSUER, iss: issuer, exp: Math.floor(Date.now() / 1000) + 300 };
  const exchanges: Request[] = [];
  const userinfo: Request[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    switch (request.url) {
      case issuer + "/.well-known/openid-configuration":
        return Response.json({
          issuer, authorization_endpoint: issuer + "/v0/authorize", token_endpoint: issuer + "/v0/token",
          jwks_uri: issuer + "/v0/jwks.json", id_token_signing_alg_values_supported: ["ES256"],
        });
      case issuer + "/v0/jwks.json": return Response.json({ keys: [jwk] });
      case issuer + "/v0/token": {
        exchanges.push(request);
        const token = await new SignJWT(claims).setProtectedHeader({ alg: "ES256", kid: jwk.kid })
          .setIssuedAt().sign(key.privateKey);
        return Response.json({ token_type: "Bearer", access_token: "agent-access", id_token: token, expires_in: 300 });
      }
      case issuer + "/v0/userinfo":
        userinfo.push(request);
        return Response.json(profile);
      default: throw new Error("Unexpected network request");
    }
  });
  async function start(b = browser, query = "") {
    const res = await b.post("/login/agentid" + query, {});
    expect(res.status).toBe(303);
    const url = new URL(location(res));
    const callback = "/login/agentid/callback?state=" + url.searchParams.get("state") + "&code=once";
    return { url, callback };
  }
  return { env, browser, start, exchanges, userinfo, claims, profile };
}

describe("Continue with AgentID", () => {
  it("uses an open client with S256 and completes the requesting app's own code flow", async () => {
    const { env, browser, start, exchanges, userinfo } = await fixture();
    const app = await register(env, manifest());
    const pending = await startAuthorize(app);
    const login = await follow(browser, pending.url);
    expect(await login.res.text()).toContain("Continue with AgentID");
    // A restored form has the OAuth request only on its action.
    const { url, callback } = await start(browser, "?" + queryOf(login.url));
    expect(url.origin + url.pathname).toBe(issuer + "/v0/authorize");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: ISSUER, scope: "openid email", response_type: "code",
      redirect_uri: ISSUER + "/login/agentid/callback", code_challenge_method: "S256",
    });
    expect(url.href).not.toContain(pending.state);
    const back = await browser.fetch(callback);
    expect(back.status).toBe(303);
    expect(exchanges[0]!.headers.has("authorization")).toBe(false);
    const body = new URLSearchParams(await exchanges[0]!.text());
    expect(body.has("client_secret")).toBe(false);
    expect(body.get("client_id")).toBe(ISSUER);
    expect(body.get("redirect_uri")).toBe(url.searchParams.get("redirect_uri"));
    expect(createHash("sha256").update(body.get("code_verifier")!).digest("base64url")).toBe(url.searchParams.get("code_challenge"));
    expect(userinfo[0]!.headers.get("authorization")).toBe("Bearer agent-access");
    const next = new URL(location(back), ISSUER).searchParams.get("next")!;
    const welcome = await browser.post("/welcome", { name: "Assistant", next });
    const ask = await follow(browser, location(welcome));
    const result = new URL(await consent(browser, ask.url));
    expect(result.searchParams.get("state")).toBe(pending.state);
    expect((await exchange(env, app, result.searchParams.get("code")!, pending.verifier)).status).toBe(200);
    const rows = env.sqlite.prepare(`select email, accountId, accessToken, idToken from account join user on user.id=account.userId where providerId='agentid'`).all();
    expect(rows).toEqual([{ email: "agent@example.com", accountId: "agent-123", accessToken: null, idToken: null }]);
  });

  it("rejects mismatched browsers and replay without repeating the exchange, and keeps MFA on repeat login", async () => {
    const { env, browser, start, exchanges } = await fixture();
    const { callback } = await start();
    const cookie = browser.cookieHeader();
    expect((await new Browser(env).fetch(callback)).status).toBe(400);
    expect((await browser.fetch(callback)).status).toBe(303);
    expect((await env.app.request(ISSUER + callback, { headers: { cookie } })).status).toBe(400);
    expect(exchanges).toHaveLength(1);
    env.sqlite.prepare("update user set twoFactorEnabled=1 where email=?").run("agent@example.com");
    const fresh = new Browser(env);
    const mfa = await fresh.fetch((await start(fresh)).callback);
    expect(await mfa.text()).toContain("Two-step verification");
    expect(fresh.cookieHeader()).not.toContain("session_token=");
  });

  it("never links to an existing account by email", async () => {
    const { env, browser, start } = await fixture();
    await person(env, "agent@example.com");
    expect((await browser.fetch((await start()).callback)).status).toBe(400);
    expect(browser.cookieHeader()).not.toContain("session_token=");
    expect(env.sqlite.prepare("select id from account where providerId='agentid'").all()).toEqual([]);
  });

  it("rejects invalid tokens before userinfo and requires the same verified agent inbox and subject", async () => {
    const { browser, start, claims, profile, userinfo } = await fixture();
    const refuse = async () => expect((await browser.fetch((await start()).callback)).status).toBe(400);
    claims.aud = "https://another.example";
    await refuse();
    claims.aud = ISSUER;
    claims.iss = "https://another.example";
    await refuse();
    claims.iss = issuer;
    claims.exp -= 600;
    await refuse();
    expect(userinfo).toHaveLength(0);
    claims.exp += 600;
    profile.sub = "other";
    await refuse();
    profile.sub = claims.sub;
    profile.email_verified = false;
    await refuse();
    profile.email_verified = true;
    profile.email = "other@example.com";
    await refuse();
    expect(browser.cookieHeader()).not.toContain("session_token=");
  });

  it("keeps the requesting app on cancellation and rejects a cross-origin start", async () => {
    const { env, browser, start, exchanges } = await fixture();
    const denied = await env.app.request(ISSUER + "/login/agentid", {
      method: "POST", headers: { origin: "https://another.example" },
    });
    expect(denied.status).toBe(403);
    const pending = await startAuthorize(await register(env, manifest()));
    const login = await follow(browser, pending.url);
    const { callback } = await start(browser, "?" + queryOf(login.url));
    const retry = await browser.fetch(callback.replace("code=once", "error=access_denied"));
    expect(await retry.text()).toContain(pending.state);
    expect(exchanges).toHaveLength(0);
  });
});
