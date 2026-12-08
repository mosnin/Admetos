import { describe, expect, it } from "vitest";
import { Browser, ISSUER, consent, exchange, manifest, register, setup, signUpThroughPages, startAuthorize, tokenRequest } from "./helpers.js";

// ADR 0062 at /oauth2/token: failing grants are counted per client and grant type, never per address, so the
// gateway (which trades for everyone from a few addresses) can never lock itself out, and a valid grant is
// always served whatever the client's failures have spent.

describe("failing grants at /oauth2/token", () => {
  it("answers 429 with Retry-After past 120 a minute per client and grant type, and still serves a valid grant", async () => {
    const env = await setup();
    const app = await register(env, manifest());
    const browser = new Browser(env);
    const pending = await startAuthorize(app, { scopes: ["openid", "email", "offline_access", "org:read"] });
    const step = await signUpThroughPages(env, browser, pending, { email: "ada@example.com", org: "acme" });
    const callback = new URL(await consent(browser, step.url));
    const tokens = await exchange(env, app, callback.searchParams.get("code")!, pending.verifier);
    expect(tokens.status).toBe(200);

    const refresh = (token: string, ip: string) =>
      env.app.request(`${ISSUER}/oauth2/token`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          authorization: `Basic ${btoa(`${app.clientId}:${app.clientSecret ?? ""}`)}`,
          "cf-connecting-ip": ip,
        },
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: token }).toString(),
      });
    // Failures from many addresses count in one bucket: the client's.
    for (let i = 0; i < 120; i++) expect((await refresh(`dead-${i}`, `198.51.100.${i % 200}`)).status).toBe(400);
    const refused = await refresh("dead-again", "203.0.113.1");
    expect(refused.status).toBe(429);
    const wait = Number(refused.headers.get("retry-after"));
    expect(wait).toBeGreaterThanOrEqual(1);
    expect(refused.headers.get("cache-control")).toBe("no-store");
    expect(await refused.json()).toEqual({ error: "rate_limited", retryAfter: wait });

    // A valid grant from the same client is never refused.
    const valid = await refresh(tokens.json.refresh_token as string, "203.0.113.1");
    expect(valid.status).toBe(200);
    // Another grant type of the same client has its own count.
    const code = await tokenRequest(env, app, new URLSearchParams({ grant_type: "authorization_code", code: "nope", redirect_uri: `https://${app.appId}.example.com/callback` }));
    expect(code.status).toBe(400);
  });

  it("reads no body over 16 KiB", async () => {
    const env = await setup();
    const res = await env.app.request(`${ISSUER}/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "content-length": String(16 * 1024 + 1) },
      body: "a".repeat(16 * 1024 + 1),
    });
    expect(res.status).toBe(413);
  });
});
