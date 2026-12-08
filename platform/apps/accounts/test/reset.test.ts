import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Browser,
  ISSUER,
  appAudience,
  consent,
  exchange,
  lastCode,
  location,
  manifest,
  register,
  setup,
  signInWithCode,
  signUpThroughPages,
  startAuthorize,
  tokenRequest,
  totp,
  verifier,
  type Env,
} from "./helpers.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const PASSWORD = "correct horse battery";
const NEW_PASSWORD = "a brand new passphrase";

/** Fake Date only (timers stay real), returning a function that moves the clock forward. */
function useClock() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-07T12:00:00Z"));
  return (seconds: number) => vi.setSystemTime(new Date(Date.now() + seconds * 1000));
}

/** A page with the address taken out, to compare what two addresses were shown. */
function blank(html: string, email: string): string {
  return html.replaceAll(email, "X");
}

function hasPassword(env: Env, email: string): boolean {
  const row = env.sqlite
    .prepare(`select a."password" from "account" a join "user" u on u."id" = a."userId" where u."email" = ? and a."providerId" = 'credential'`)
    .get(email) as { password: string | null } | undefined;
  return Boolean(row?.password);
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

/** Ask for a reset code and return it (an address with an account). */
async function resetCode(env: Env, browser: Browser, email: string): Promise<string> {
  const res = await browser.post("/forgot", { email });
  expect(res.status).toBe(200);
  return lastCode(env, email);
}

describe("changing the password on the account page", () => {
  it("ends every app's refresh tokens, as a reset does, so a thief's offline grant dies with the old password", async () => {
    const env = await setup();
    const { app, browser, tokens } = await signedInWithTokens(env, "ada@example.com");
    expect((await browser.post("/password", { password: PASSWORD })).status).toBe(303);
    // The person changes it from another browser.
    const other = new Browser(env);
    expect((await other.post("/login/password", { email: "ada@example.com", password: PASSWORD })).status).toBe(303);
    expect((await other.post("/password", { currentPassword: PASSWORD, password: NEW_PASSWORD })).status).toBe(303);
    const refreshed = await tokenRequest(env, app, new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokens.json.refresh_token as string }));
    expect(refreshed.status).toBe(400);
  });
});

describe("password reset by emailed code", () => {
  it("answers /forgot the same way whether or not the address has an account, and sends only to an account", async () => {
    const env = await setup();
    await env.auth.api.signUpEmail({ body: { name: "Di", email: "di@example.com", password: PASSWORD } });
    const form = await new Browser(env).fetch("/forgot");
    const formHtml = await form.text();
    expect(formHtml).toContain("<h1>Reset your password</h1>");
    expect(formHtml).toContain('autocomplete="email"');

    const known = await new Browser(env).post("/forgot", { email: "di@example.com" });
    const unknown = await new Browser(env).post("/forgot", { email: "nobody@example.com" });
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(known.status);
    const knownHtml = blank(await known.text(), "di@example.com");
    expect(blank(await unknown.text(), "nobody@example.com")).toBe(knownHtml);
    expect(knownHtml).toContain("<h1>Reset your password</h1>");
    expect(knownHtml).toContain("Enter the code we sent to <strong>X</strong>");
    expect(knownHtml).toContain('autocomplete="one-time-code"');
    expect(knownHtml).toContain('autocomplete="new-password"');
    expect(knownHtml).toContain("Send a new code");
    // Markup only: the skin styles it.
    expect(knownHtml).not.toMatch(/<style|style="|<main[^>]*class=|<form[^>]*class=/);

    expect(env.mail.filter((m) => m.tag === "reset-code").map((m) => m.to)).toEqual(["di@example.com"]);
    // Asking creates nothing.
    expect(env.sqlite.prepare(`select count(*) as n from "user" where "email" = 'nobody@example.com'`).get()).toEqual({ n: 0 });
  });

  it("sends a new code at most once a minute, within the same limits as sign-in codes", async () => {
    const env = await setup();
    const tick = useClock();
    await env.auth.api.signUpEmail({ body: { name: "Di", email: "di@example.com", password: PASSWORD } });
    const browser = new Browser(env);
    const first = await resetCode(env, browser, "di@example.com");
    // Continue again inside the minute: same page, nothing sent, the first code still works.
    expect((await browser.post("/forgot", { email: "di@example.com" })).status).toBe(200);
    const soon = await browser.post("/forgot/resend", { email: "di@example.com" });
    expect(soon.status).toBe(429);
    expect(await soon.text()).toContain("Wait a minute before sending another");
    expect(env.mail.filter((m) => m.tag === "reset-code")).toHaveLength(1);

    tick(61);
    const again = await browser.post("/forgot/resend", { email: "di@example.com" });
    expect(again.status).toBe(200);
    expect(await again.text()).toContain('role="status">New code sent<');
    expect(env.mail.filter((m) => m.tag === "reset-code")).toHaveLength(2);
    const second = lastCode(env, "di@example.com");
    if (second !== first) {
      expect((await browser.post("/reset", { email: "di@example.com", code: first, password: NEW_PASSWORD })).status).toBe(400);
    }
    expect((await browser.post("/reset", { email: "di@example.com", code: second, password: NEW_PASSWORD })).status).toBe(200);

    // Ten codes an hour to one address, counting sign-in codes.
    for (let i = 0; i < 8; i++) {
      tick(61);
      expect((await browser.post("/forgot", { email: "di@example.com" })).status).toBe(200);
    }
    tick(61);
    expect((await browser.post("/forgot", { email: "di@example.com" })).status).toBe(429);
    expect(env.mail.filter((m) => m.to === "di@example.com")).toHaveLength(10);
  });

  it("sets the new password with the right code, ends every session and refresh token, and signs nobody in", async () => {
    const env = await setup();
    const { app, browser, tokens } = await signedInWithTokens(env, "ada@example.com");
    // Signed up by code; a password set on the account page is what the reset replaces.
    expect((await browser.post("/password", { password: PASSWORD })).status).toBe(303);
    expect(env.deliveries).toHaveLength(0);

    const stranger = new Browser(env);
    const code = await resetCode(env, stranger, "ada@example.com");

    const short = await stranger.post("/reset", { email: "ada@example.com", code, password: "short" });
    expect(short.status).toBe(400);
    expect(await short.text()).toContain('role="alert"');

    const done = await stranger.post("/reset", { email: "ada@example.com", code, password: NEW_PASSWORD });
    expect(done.status).toBe(200);
    const doneHtml = await done.text();
    expect(doneHtml).toContain("Password changed");
    expect(doneHtml).toContain('href="/login"');
    // Not signed in by the reset.
    expect(stranger.cookieHeader()).not.toContain("session_token");
    expect(location(await stranger.fetch("/"))).toBe(`${ISSUER}/login`);

    // The signed-in browser's session is gone, and the app was told.
    expect(location(await browser.fetch("/"))).toBe(`${ISSUER}/login`);
    expect(env.sqlite.prepare(`select count(*) as n from "session" s join "user" u on u."id" = s."userId" where u."email" = ?`).get("ada@example.com")).toEqual({ n: 0 });
    expect(env.deliveries.map((d) => d.uri)).toEqual(["https://notes.example.com/backchannel-logout"]);
    const logout = await (await verifier(env, app.clientId)).verifyLogoutToken(env.deliveries[0]!.token);
    const access = await (await verifier(env, appAudience("notes"))).verifyAccessToken(tokens.json.access_token as string);
    expect(logout.sid).toBe(access.sid);

    const refreshed = await tokenRequest(env, app, new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokens.json.refresh_token as string }));
    expect(refreshed.status).toBe(400);

    expect((await new Browser(env).post("/login/password", { email: "ada@example.com", password: PASSWORD })).status).toBe(401);
    expect((await new Browser(env).post("/login/password", { email: "ada@example.com", password: NEW_PASSWORD })).status).toBe(303);

    // The code is single use.
    const reused = await stranger.post("/reset", { email: "ada@example.com", code, password: "yet another passphrase" });
    expect(reused.status).toBe(400);
    expect(await reused.text()).toContain("That code isn&#39;t right");
  });

  it("refuses a wrong code, an expired code, and any code after five wrong tries", async () => {
    const env = await setup();
    const tick = useClock();
    await env.auth.api.signUpEmail({ body: { name: "Di", email: "di@example.com", password: PASSWORD } });
    const browser = new Browser(env);
    const code = await resetCode(env, browser, "di@example.com");
    const wrong = code === "000000" ? "111111" : "000000";

    for (let i = 0; i < 5; i++) {
      const res = await browser.post("/reset", { email: "di@example.com", code: wrong, password: NEW_PASSWORD });
      expect(res.status).toBe(400);
      expect(await res.text()).toContain("That code isn&#39;t right");
    }
    const right = await browser.post("/reset", { email: "di@example.com", code, password: NEW_PASSWORD });
    expect(right.status).toBe(429);
    expect(await right.text()).toContain("Too many tries. Send a new code.");
    expect(hasPassword(env, "di@example.com")).toBe(true);
    expect((await new Browser(env).post("/login/password", { email: "di@example.com", password: NEW_PASSWORD })).status).toBe(401);

    tick(61);
    const fresh = await resetCode(env, browser, "di@example.com");
    tick(601);
    const late = await browser.post("/reset", { email: "di@example.com", code: fresh, password: NEW_PASSWORD });
    expect(late.status).toBe(400);
    expect(await late.text()).toContain("That code has expired. Send a new one.");
    expect((await new Browser(env).post("/login/password", { email: "di@example.com", password: PASSWORD })).status).toBe(303);
  });

  it("answers any code for an address without an account exactly as a wrong code, and too many tries the same", async () => {
    const env = await setup();
    await env.auth.api.signUpEmail({ body: { name: "Di", email: "di@example.com", password: PASSWORD } });
    const known = new Browser(env);
    const unknown = new Browser(env);
    const code = await resetCode(env, known, "di@example.com");
    const wrong = code === "000000" ? "111111" : "000000";
    expect((await unknown.post("/forgot", { email: "nobody@example.com" })).status).toBe(200);

    const same = async (k: Response, u: Response) => {
      expect(u.status).toBe(k.status);
      expect(blank(await u.text(), "nobody@example.com")).toBe(blank(await k.text(), "di@example.com"));
    };
    // Five wrong tries, then one more: the sixth says too many for both.
    for (let i = 0; i < 6; i++) {
      await same(
        await known.post("/reset", { email: "di@example.com", code: wrong, password: NEW_PASSWORD }),
        await unknown.post("/reset", { email: "nobody@example.com", code: wrong, password: NEW_PASSWORD }),
      );
    }
    // A short password is refused the same way before any code is checked.
    await same(
      await known.post("/reset", { email: "di@example.com", code: wrong, password: "short" }),
      await unknown.post("/reset", { email: "nobody@example.com", code: wrong, password: "short" }),
    );

    expect(env.mail.filter((m) => m.to === "nobody@example.com")).toHaveLength(0);
    expect(env.sqlite.prepare(`select count(*) as n from "user" where "email" = 'nobody@example.com'`).get()).toEqual({ n: 0 });
  });

  it("answers an expired code the same for an address without an account", async () => {
    // Each in its own instance: Better Auth sweeps every expired code on the first lookup after a while,
    // so a second lookup finds none ("isn't right") whichever address it is for.
    async function expired(email: string, account: boolean) {
      const env = await setup();
      const tick = useClock();
      if (account) await env.auth.api.signUpEmail({ body: { name: "Di", email, password: PASSWORD } });
      const browser = new Browser(env);
      expect((await browser.post("/forgot", { email })).status).toBe(200);
      tick(61);
      expect((await browser.post("/forgot/resend", { email })).status).toBe(200);
      tick(601);
      const res = await browser.post("/reset", { email, code: "000000", password: NEW_PASSWORD });
      vi.useRealTimers();
      return { status: res.status, html: blank(await res.text(), email) };
    }
    const known = await expired("di@example.com", true);
    expect(known.html).toContain("That code has expired. Send a new one.");
    expect(await expired("nobody@example.com", false)).toEqual(known);
  });

  it("refuses a password found in a breach, keeps the code, and fails closed when the check cannot be reached", async () => {
    const env = await setup({ breachedPasswordCheck: true });
    const breached = PASSWORD;
    const sha1 = createHash("sha1").update(breached).digest("hex").toUpperCase();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://api.pwnedpasswords.com/range/")) throw new Error(`unexpected fetch ${url}`);
      return new Response(url.endsWith(sha1.slice(0, 5)) ? `${sha1.slice(5)}:42\r\n0000000000000000000000000000000000A:1` : "", { status: 200 });
    });
    const browser = new Browser(env);
    // The account is made by code, so no password exists to begin with.
    await signInWithCode(env, browser, "bo@example.com", { name: "Bo" });
    const code = await resetCode(env, browser, "bo@example.com");

    const refused = await browser.post("/reset", { email: "bo@example.com", code, password: breached });
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("That password has appeared in a data breach. Choose another.");
    expect(fetchSpy).toHaveBeenCalled();
    expect(hasPassword(env, "bo@example.com")).toBe(false);

    fetchSpy.mockRejectedValue(new Error("offline"));
    const offline = await browser.post("/reset", { email: "bo@example.com", code, password: NEW_PASSWORD });
    expect(offline.status).toBe(400);
    expect(hasPassword(env, "bo@example.com")).toBe(false);

    fetchSpy.mockResolvedValue(new Response("", { status: 200 }));
    expect((await browser.post("/reset", { email: "bo@example.com", code, password: NEW_PASSWORD })).status).toBe(200);
    expect(hasPassword(env, "bo@example.com")).toBe(true);
  });

  it("gives an account that signed in only by code its first password", async () => {
    const env = await setup();
    const browser = new Browser(env);
    expect((await signInWithCode(env, browser, "cy@example.com", { name: "Cy" })).status).toBe(303);
    expect(hasPassword(env, "cy@example.com")).toBe(false);
    const code = await resetCode(env, new Browser(env), "cy@example.com");
    expect((await new Browser(env).post("/reset", { email: "cy@example.com", code, password: NEW_PASSWORD })).status).toBe(200);
    expect(hasPassword(env, "cy@example.com")).toBe(true);
    expect((await new Browser(env).post("/login/password", { email: "cy@example.com", password: NEW_PASSWORD })).status).toBe(303);
  });

  it("counts a reset as proof of the mailbox", async () => {
    const env = await setup();
    await env.auth.api.signUpEmail({ body: { name: "Di", email: "di@example.com", password: PASSWORD } });
    const browser = new Browser(env);
    const code = await resetCode(env, browser, "di@example.com");
    expect((await browser.post("/reset", { email: "di@example.com", code, password: NEW_PASSWORD })).status).toBe(200);
    const row = env.sqlite.prepare(`select "emailVerified" from "user" where "email" = ?`).get("di@example.com") as { emailVerified: number };
    expect(row.emailVerified).toBe(1);
  });

  it("still asks for two-step verification at the next sign-in", async () => {
    const env = await setup();
    const tick = useClock();
    const browser = new Browser(env);
    expect((await signInWithCode(env, browser, "ada@example.com", { name: "Ada" })).status).toBe(303);
    const setupPage = await (await browser.post("/two-step/setup", {})).text();
    const key = /id="totp-key">([^<]+)</.exec(setupPage)![1]!;
    const uri = /id="totp-uri">([^<]+)</.exec(setupPage)![1]!.replace(/&amp;/g, "&");
    expect((await browser.post("/two-step/confirm", { uri, code: totp(key) })).status).toBe(200);

    tick(61);
    const stranger = new Browser(env);
    const code = await resetCode(env, stranger, "ada@example.com");
    expect((await stranger.post("/reset", { email: "ada@example.com", code, password: NEW_PASSWORD })).status).toBe(200);
    expect(location(await browser.fetch("/"))).toBe(`${ISSUER}/login`);

    const signIn = await stranger.post("/login/password", { email: "ada@example.com", password: NEW_PASSWORD });
    expect(signIn.status).toBe(200);
    expect(await signIn.text()).toContain("<h1>Two-step verification</h1>");
    expect(location(await stranger.fetch("/"))).toBe(`${ISSUER}/login`);
    tick(30);
    expect((await stranger.post("/login/two-factor", { code: totp(key) })).status).toBe(303);
    expect((await stranger.fetch("/")).status).toBe(200);
  });

  it("tells someone with an old reset link that it no longer works", async () => {
    const env = await setup();
    for (const path of ["/reset?token=abc123", "/reset?error=INVALID_TOKEN", "/reset"]) {
      const res = await new Browser(env).fetch(path);
      expect(res.status, path).toBe(410);
      const html = await res.text();
      expect(html).toContain("This link no longer works");
      expect(html).toContain('<a href="/forgot">Send a new code</a>');
      expect(html).not.toContain("<form");
    }
    // Better Auth's link target is closed too.
    expect((await new Browser(env).fetch("/reset-password/abc123")).status).toBe(404);
  });
});
