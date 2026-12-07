import { describe, expect, it, vi } from "vitest";
import { decodeJwt } from "jose";
import {
  Browser,
  ISSUER,
  consent,
  exchange,
  follow,
  lastCode,
  location,
  manifest,
  queryOf,
  register,
  setup,
  signUpThroughPages,
  startAuthorize,
  tokenRequest,
  type Env,
} from "./helpers.js";

const PASSWORD = "correct horse battery";

/**
 * A password account whose address was never confirmed (made before codes, or
 * by the server API), signing in with its password through the authorize flow
 * and stopping at "confirm your email".
 */
async function signUpUnverified(env: Env, email: string) {
  const app = await register(env, manifest());
  await env.auth.api.signUpEmail({ body: { name: "Ada", email, password: PASSWORD } });
  const browser = new Browser(env);
  const pending = await startAuthorize(app);
  const login = await follow(browser, pending.url);
  const res = await browser.post("/login/password", { email, password: PASSWORD, oauth_query: queryOf(login.url) });
  const check = await follow(browser, location(res));
  return { app, browser, pending, check };
}

/** Sign up and consent through the pages, returning tokens with offline_access. */
async function signedInWithTokens(env: Env, email: string) {
  const app = await register(env, manifest());
  const browser = new Browser(env);
  const pending = await startAuthorize(app, { scopes: ["openid", "email", "offline_access", "org:read"] });
  const step = await signUpThroughPages(env, browser, pending, { email, org: "acme" });
  const callback = new URL(await consent(browser, step.url));
  const tokens = await exchange(env, app, callback.searchParams.get("code")!, pending.verifier);
  expect(tokens.status).toBe(200);
  return { app, browser, tokens };
}

describe("email verification", () => {
  it("sends an unverified account a code, not a link, and stops the flow at confirm your email", async () => {
    const env = await setup();
    const { check } = await signUpUnverified(env, "ada@example.com");
    expect(new URL(check.url).pathname).toBe("/verify");
    expect(check.res.status).toBe(200);
    const html = await check.res.text();
    expect(html).toContain("<h1>Confirm your email</h1>");
    expect(html).toContain("ada@example.com");
    expect(html).toContain('autocomplete="one-time-code"');
    const mail = env.mail.at(-1)!;
    expect(mail).toMatchObject({ to: "ada@example.com", tag: "verify-code" });
    expect(mail.text).not.toMatch(/https?:/);
    // Where the flow resumes is the original authorization request, not the short-lived signed query.
    const next = new URL(/name="next" value="([^"]+)"/.exec(html)![1]!.replace(/&amp;/g, "&"), ISSUER);
    expect(next.pathname).toBe("/oauth2/authorize");
    expect(next.searchParams.has("sig")).toBe(false);
    expect(next.searchParams.get("client_id")).toBeTruthy();
  });

  it("issues no code to a signed-in but unverified user", async () => {
    const env = await setup();
    const { app, browser } = await signUpUnverified(env, "ada@example.com");
    const again = await startAuthorize(app);
    const end = await follow(browser, again.url);
    expect(new URL(end.url).pathname).toBe("/verify");
    const silent = new URL(again.url);
    silent.searchParams.set("prompt", "none");
    const none = new URL((await follow(browser, silent.toString())).url);
    expect(none.origin).toBe("https://notes.example.com");
    expect(none.searchParams.get("error")).toBe("interaction_required");
    expect(none.searchParams.get("code")).toBeNull();
  });

  it("confirms with the code and carries on to the app in the personal space", async () => {
    const env = await setup();
    const { app, browser, pending, check } = await signUpUnverified(env, "ada@example.com");
    const next = /name="next" value="([^"]+)"/.exec(await check.res.text())![1]!.replace(/&amp;/g, "&");
    const wrong = await browser.post("/verify", { code: "000000", next });
    expect(wrong.status).toBe(400);
    expect(await wrong.text()).toContain("That code isn&#39;t right");
    const confirmed = await browser.post("/verify", { code: lastCode(env, "ada@example.com"), next });
    const consentStep = await follow(browser, location(confirmed));
    expect(new URL(consentStep.url).pathname).toBe("/consent");
    const callback = new URL(await consent(browser, consentStep.url));
    expect(callback.searchParams.get("state")).toBe(pending.state);
    const tokens = await exchange(env, app, callback.searchParams.get("code")!, pending.verifier);
    expect(tokens.status).toBe(200);
  });

  it("resends at most once a minute", async () => {
    const env = await setup();
    const { browser, check } = await signUpUnverified(env, "ada@example.com");
    const next = /name="next" value="([^"]+)"/.exec(await check.res.text())![1]!.replace(/&amp;/g, "&");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(Date.now() + 61_000));
      const before = env.mail.length;
      const first = await browser.post("/verify/resend", { next });
      expect(first.status).toBe(200);
      expect(env.mail.length).toBe(before + 1);
      const second = await browser.post("/verify/resend", { next });
      expect(second.status).toBe(429);
      expect(env.mail.length).toBe(before + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses tokens once the address is no longer verified", async () => {
    const env = await setup();
    const { app, tokens } = await signedInWithTokens(env, "ada@example.com");
    env.sqlite.prepare(`update "user" set "emailVerified" = 0 where "email" = ?`).run("ada@example.com");
    const refreshed = await tokenRequest(env, app, new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokens.json.refresh_token as string }));
    expect(refreshed.status).toBe(400);
    expect(refreshed.json.access_token).toBeUndefined();
  });
});
