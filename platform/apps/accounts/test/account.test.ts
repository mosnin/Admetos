import { describe, expect, it, vi } from "vitest";
import { decodeJwt } from "jose";
import {
  Browser,
  ISSUER,
  appAudience,
  consent,
  exchange,
  follow,
  lastCode,
  lastLink,
  location,
  manifest,
  queryOf,
  register,
  setup,
  signUpThroughPages,
  startAuthorize,
  tokenRequest,
  verifier,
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

describe("password reset", () => {
  it("answers /forgot the same way whether or not the address has an account", async () => {
    const env = await setup();
    await env.auth.api.signUpEmail({ body: { name: "Di", email: "di@example.com", password: PASSWORD } });
    const browser = new Browser(env);
    const known = await browser.post("/forgot", { email: "di@example.com" });
    const unknown = await browser.post("/forgot", { email: "nobody@example.com" });
    expect(known.status).toBe(unknown.status);
    expect(await known.text()).toBe(await unknown.text());
    expect(env.mail.filter((m) => m.tag === "reset-password").map((m) => m.to)).toEqual(["di@example.com"]);
  });

  it("stops sending after a few requests, without saying so", async () => {
    const env = await setup();
    await env.auth.api.signUpEmail({ body: { name: "Di", email: "di@example.com", password: PASSWORD } });
    const browser = new Browser(env);
    const pages = [];
    for (let i = 0; i < 5; i++) pages.push(await (await browser.post("/forgot", { email: "di@example.com" })).text());
    expect(new Set(pages).size).toBe(1);
    expect(env.mail.filter((m) => m.tag === "reset-password")).toHaveLength(3);
  });

  it("sets the new password, ends every session and refresh token, and sends back-channel logout", async () => {
    const env = await setup();
    const { app, browser, tokens } = await signedInWithTokens(env, "ada@example.com");
    // Signed up by code; a password set on the account page is what the reset replaces.
    expect((await browser.post("/password", { password: PASSWORD })).status).toBe(303);
    expect(env.deliveries).toHaveLength(0);

    const stranger = new Browser(env);
    await stranger.post("/forgot", { email: "ada@example.com" });
    const form = await follow(stranger, lastLink(env, "ada@example.com", "reset-password"));
    expect(new URL(form.url).pathname).toBe("/reset");
    const html = await form.res.text();
    expect(html).toContain('autocomplete="new-password"');
    const token = new URL(form.url).searchParams.get("token")!;

    const short = await stranger.post("/reset", { token, password: "short" });
    expect(short.status).toBe(400);
    expect(await short.text()).toContain('role="alert"');

    const done = await stranger.post("/reset", { token, password: "a brand new passphrase" });
    expect(done.status).toBe(200);
    expect(await done.text()).toContain("Password changed");

    // The signed-in browser's session is gone, and the app was told.
    expect(location(await browser.fetch("/"))).toBe(`${ISSUER}/login`);
    expect(env.deliveries.map((d) => d.uri)).toEqual(["https://notes.example.com/backchannel-logout"]);
    const logout = await (await verifier(env, app.clientId)).verifyLogoutToken(env.deliveries[0]!.token);
    const access = await (await verifier(env, appAudience("notes"))).verifyAccessToken(tokens.json.access_token as string);
    expect(logout.sid).toBe(access.sid);

    const refreshed = await tokenRequest(env, app, new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokens.json.refresh_token as string }));
    expect(refreshed.status).toBe(400);

    const old = await new Browser(env).post("/login/password", { email: "ada@example.com", password: PASSWORD });
    expect(old.status).toBe(401);
    const fresh = await new Browser(env).post("/login/password", { email: "ada@example.com", password: "a brand new passphrase" });
    expect(fresh.status).toBe(303);

    // The link is single use.
    const reused = await stranger.post("/reset", { token, password: "yet another passphrase" });
    expect(reused.status).toBe(400);
    expect(await reused.text()).toContain('href="/forgot"');
  });

  it("counts a reset as proof of the mailbox", async () => {
    const env = await setup();
    await env.auth.api.signUpEmail({ body: { name: "Di", email: "di@example.com", password: PASSWORD } });
    const browser = new Browser(env);
    await browser.post("/forgot", { email: "di@example.com" });
    const form = await follow(browser, lastLink(env, "di@example.com", "reset-password"));
    await browser.post("/reset", { token: new URL(form.url).searchParams.get("token")!, password: "a brand new passphrase" });
    const row = env.sqlite.prepare(`select "emailVerified" from "user" where "email" = ?`).get("di@example.com") as { emailVerified: number };
    expect(row.emailVerified).toBe(1);
  });

  it("shows an expired page for a bad link", async () => {
    const env = await setup();
    const res = await new Browser(env).fetch("/reset?error=INVALID_TOKEN");
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('href="/forgot"');
  });
});
