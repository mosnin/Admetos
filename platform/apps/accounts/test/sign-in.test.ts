import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Browser,
  ISSUER,
  appAudience,
  consent,
  exchange,
  follow,
  lastCode,
  location,
  manifest,
  queryOf,
  register,
  setup,
  signInWithCode,
  startAuthorize,
  totp,
  verifier,
  type Env,
} from "./helpers.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Fake Date only (timers stay real), returning a function that moves the clock forward. */
function useClock() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-07T12:00:00Z"));
  return (seconds: number) => vi.setSystemTime(new Date(Date.now() + seconds * 1000));
}

function unescape(html: string): string {
  return html.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

/** Turn two-step verification on through the account page. Returns the key and the backup codes. */
async function turnOnTwoStep(browser: Browser) {
  const setupPage = await browser.post("/two-step/setup", {});
  expect(setupPage.status).toBe(200);
  const html = await setupPage.text();
  const key = /id="totp-key">([^<]+)</.exec(html)![1]!;
  const uri = unescape(/id="totp-uri">([^<]+)</.exec(html)![1]!);
  expect(uri).toMatch(/^otpauth:\/\/totp\/Admetos/);
  // The key never goes to an image service: the page's only image is the brand mark.
  expect(html.match(/<img\b[^>]*>/g)).toEqual(['<img src="/brand-mark-96.png" width="28" height="28" alt="">']);
  expect(html).not.toMatch(/chart\.googleapis|qrserver/);
  const wrong = await browser.post("/two-step/confirm", { uri, code: totp(key) === "000000" ? "111111" : "000000" });
  expect(wrong.status).toBe(400);
  const done = await browser.post("/two-step/confirm", { uri, code: totp(key) });
  expect(done.status).toBe(200);
  const codes = [...(await done.text()).matchAll(/<li><code>([^<]+)<\/code><\/li>/g)].map((m) => m[1]!);
  expect(codes).toHaveLength(10);
  return { key, codes };
}

/** A person who signed up by code and has a name. */
async function signedUp(env: Env, email = "ada@example.com", name = "Ada") {
  const browser = new Browser(env);
  const res = await signInWithCode(env, browser, email, { name });
  expect(res.status).toBe(303);
  return browser;
}

function personalSpace(env: Env, email: string) {
  return env.sqlite
    .prepare(
      `select o."id", o."slug", o."name", o."metadata", m."role" from "organization" o join "member" m on m."organizationId" = o."id" join "user" u on u."id" = m."userId" where u."email" = ? and o."metadata" is not null`,
    )
    .all(email) as { id: string; slug: string; name: string; metadata: string; role: string }[];
}

describe("email first, a code by email", () => {
  it("answers a known and an unknown address the same way, and sends both a code", async () => {
    const env = await setup();
    const tick = useClock();
    await signedUp(env, "known@example.com");
    tick(61);
    const known = await new Browser(env).post("/login", { email: "known@example.com" });
    const unknown = await new Browser(env).post("/login", { email: "unknown@example.com" });
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(known.status);
    const blank = (html: string, email: string) => html.replaceAll(email, "X").replaceAll(encodeURIComponent(email), "X");
    const knownHtml = blank(await known.text(), "known@example.com");
    const unknownHtml = blank(await unknown.text(), "unknown@example.com");
    expect(unknownHtml).toBe(knownHtml);
    expect(knownHtml).toContain("Enter the code we sent to <strong>X</strong>");
    expect(knownHtml).toContain('autocomplete="one-time-code"');
    expect(knownHtml).toContain('inputmode="numeric"');
    const codes = env.mail.filter((m) => m.tag === "sign-in-code").map((m) => m.to);
    expect(codes).toEqual(["known@example.com", "known@example.com", "unknown@example.com"]);
    // Asking for a code makes no account; only the right code does.
    expect(env.sqlite.prepare(`select count(*) as n from "user" where "email" = 'unknown@example.com'`).get()).toEqual({ n: 0 });

    // The password page says the same thing for a wrong password and for no account.
    const wrongPassword = await new Browser(env).post("/login/password", { email: "known@example.com", password: "not the password" });
    const noAccount = await new Browser(env).post("/login/password", { email: "unknown@example.com", password: "not the password" });
    expect(wrongPassword.status).toBe(401);
    expect(noAccount.status).toBe(401);
    expect((await noAccount.text()).replaceAll("unknown@example.com", "X")).toBe((await wrongPassword.text()).replaceAll("known@example.com", "X"));
  });

  it("refuses a code after ten minutes", async () => {
    const env = await setup();
    const tick = useClock();
    const browser = new Browser(env);
    await browser.post("/login", { email: "ada@example.com" });
    const code = lastCode(env, "ada@example.com");
    tick(601);
    const res = await browser.post("/login/code", { email: "ada@example.com", code });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("That code has expired. Send a new one.");
    expect(browser.cookieHeader()).not.toContain("session_token");
  });

  it("allows five tries, then refuses even the right code", async () => {
    const env = await setup();
    const browser = new Browser(env);
    await browser.post("/login", { email: "ada@example.com" });
    const code = lastCode(env, "ada@example.com");
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) {
      const res = await browser.post("/login/code", { email: "ada@example.com", code: wrong });
      expect(res.status).toBe(400);
      expect(await res.text()).toContain("That code isn&#39;t right");
    }
    const right = await browser.post("/login/code", { email: "ada@example.com", code });
    expect(right.status).toBe(429);
    expect(await right.text()).toContain("Too many tries. Send a new code.");
    expect(browser.cookieHeader()).not.toContain("session_token");
  });

  it("sends a new code at most once a minute, and the new one replaces the old", async () => {
    const env = await setup();
    const tick = useClock();
    const browser = new Browser(env);
    await browser.post("/login", { email: "ada@example.com" });
    const first = lastCode(env, "ada@example.com");
    const sent = env.mail.length;

    const soon = await browser.post("/login/resend", { email: "ada@example.com" });
    expect(soon.status).toBe(429);
    expect(await soon.text()).toContain("Wait a minute before sending another");
    // Pressing Continue again inside the minute sends nothing either, and says nothing different.
    expect((await browser.post("/login", { email: "ada@example.com" })).status).toBe(200);
    expect(env.mail.length).toBe(sent);

    tick(61);
    const later = await browser.post("/login/resend", { email: "ada@example.com" });
    expect(later.status).toBe(200);
    expect(env.mail.length).toBe(sent + 1);
    const second = lastCode(env, "ada@example.com");
    if (second !== first) expect((await browser.post("/login/code", { email: "ada@example.com", code: first })).status).toBe(400);
    expect((await signInFrom(browser, env, second)).status).toBe(303);
  });

  it("stops sending to one address after ten codes an hour, and from one network address after a hundred", async () => {
    const env = await setup();
    const tick = useClock();
    const browser = new Browser(env);
    for (let i = 0; i < 10; i++) {
      expect((await browser.post("/login", { email: "ada@example.com" })).status).toBe(200);
      tick(61);
    }
    expect((await browser.post("/login", { email: "ada@example.com" })).status).toBe(429);
    expect(env.mail.filter((m) => m.to === "ada@example.com")).toHaveLength(10);

    // A hundred codes an hour from one network address (a shared office), whatever the email.
    const env2 = await setup();
    const sprayer = new Browser(env2);
    const ip = { "x-forwarded-for": "203.0.113.9", "cf-connecting-ip": "203.0.113.9" };
    let refused = 0;
    for (let i = 0; i < 101; i++) {
      const res = await sprayer.fetch("/login", {
        method: "POST",
        headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded", ...ip },
        body: new URLSearchParams({ email: `victim${i}@example.com` }).toString(),
      });
      if (res.status === 429) refused++;
    }
    expect(refused).toBe(1);
    expect(env2.mail.filter((m) => m.tag === "sign-in-code")).toHaveLength(100);
  });

  it("never puts a code in a URL or a log", async () => {
    const env = await setup();
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const app = await register(env, manifest());
    const pending = await startAuthorize(app);
    const browser = new Browser(env);
    const login = await follow(browser, pending.url);
    const signedIn = await signInWithCode(env, browser, "ada@example.com", { oauthQuery: queryOf(login.url) });
    const consentStep = await follow(browser, location(signedIn));
    await consent(browser, consentStep.url);
    const codes = env.mail.filter((m) => m.tag.endsWith("-code")).map((m) => m.text.slice(0, 6));
    expect(codes.length).toBeGreaterThan(0);
    for (const code of codes) {
      for (const url of browser.urls) expect(new URL(url).search + new URL(url).hash, url).not.toContain(code);
      for (const spy of spies) for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toContain(code);
    }
  });

  it("closes Better Auth's JSON sign-in, code and two-factor routes over HTTP", async () => {
    const env = await setup();
    const browser = await signedUp(env);
    const paths = [
      "/sign-up/email",
      "/sign-in/email-otp",
      "/send-verification-email",
      "/verify-email",
      "/request-password-reset",
      "/reset-password",
      "/reset-password/some-token",
      "/forget-password/email-otp",
      "/email-otp/request-password-reset",
      "/email-otp/reset-password",
      "/email-otp/send-verification-otp",
      "/email-otp/verify-email",
      "/email-otp/check-verification-otp",
      "/two-factor/enable",
      "/two-factor/disable",
      "/two-factor/verify-totp",
      "/two-factor/verify-backup-code",
      "/two-factor/generate-backup-codes",
      "/two-factor/get-totp-uri",
    ];
    for (const path of paths) {
      const res = await browser.fetch(path, { method: "POST", headers: { origin: ISSUER, "content-type": "application/json" }, body: JSON.stringify({ email: "x@example.com" }) });
      expect(res.status, path).toBe(404);
    }
    expect(env.mail.filter((m) => m.to === "x@example.com")).toHaveLength(0);
  });

  it("refuses every sign-in and account post from another origin", async () => {
    const env = await setup();
    const browser = await signedUp(env);
    const posts = [
      "/login",
      "/login/resend",
      "/login/code",
      "/login/password",
      "/login/two-factor",
      "/welcome",
      "/verify",
      "/verify/resend",
      "/forgot",
      "/forgot/resend",
      "/reset",
      "/password",
      "/two-step/setup",
      "/two-step/confirm",
      "/two-step/off",
    ];
    const sent = env.mail.length;
    for (const path of posts) {
      const res = await browser.fetch(path, {
        method: "POST",
        headers: { origin: "https://evil.example", "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ email: "ada@example.com", code: "123456", password: "a long enough password", name: "Evil" }).toString(),
      });
      expect(res.status, path).toBe(403);
    }
    expect(env.mail.length).toBe(sent);
  });
});

async function signInFrom(browser: Browser, env: Env, code: string, resume: Record<string, string> = {}) {
  return browser.post("/login/code", { email: "ada@example.com", code, ...resume });
}

describe("return to the requesting application", () => {
  it("retains each tab's request when code entry loses the hidden fields", async () => {
    const env = await setup();
    const app = await register(env, manifest());
    const browser = new Browser(env);
    const first = await startAuthorize(app);
    const other = await startAuthorize(app);
    const login = await follow(browser, first.url);
    const query = queryOf(login.url);
    const email = "ada@example.com";
    await browser.post("/login?" + query, { email });
    const second = await follow(browser, other.url);
    expect(queryOf(second.url)).not.toBe(query);

    const verified = await browser.post("/login/code?" + query, {
      email, code: lastCode(env, email), next: "/dashboard",
    });
    const welcome = await follow(browser, location(verified));
    expect(new URL(welcome.url).pathname).toBe("/welcome");
    const named = await browser.post(welcome.url, { name: "Ada Lovelace" });
    const approval = await follow(browser, location(named));
    expect(new URL(approval.url).pathname).toBe("/consent");
    const accepted = await browser.post(approval.url, { accept: "true" });
    const callback = new URL(location(accepted));
    expect(callback.origin + callback.pathname).toBe("https://notes.example.com/callback");
    expect(callback.searchParams.get("state")).toBe(first.state);
    expect((await exchange(env, app, callback.searchParams.get("code")!, first.verifier)).status).toBe(200);
  });

  it("reopens interrupted code entry through the issuer and never jumps to a supplied callback", async () => {
    const env = await setup();
    const browser = new Browser(env);
    const pending = await startAuthorize(await register(env, manifest()));
    const login = await follow(browser, pending.url);
    const resumed = await browser.fetch("/login/code?" + queryOf(login.url));
    const target = new URL(location(resumed), ISSUER);
    expect(target.origin).toBe(new URL(ISSUER).origin);
    expect(target.pathname).toBe("/oauth2/authorize");
    expect(target.searchParams.get("state")).toBe(pending.state);
    expect((await browser.fetch("/login/code?redirect_uri=https://other.example")).status).toBe(404);
  });
});

describe("a personal workspace by default", () => {
  it("lets a new person sign up by code, give their name, and authorize an app without making an org", async () => {
    const env = await setup();
    const app = await register(env, manifest());
    const pending = await startAuthorize(app, { scopes: ["openid", "profile", "email", "org:read"] });
    const browser = new Browser(env);
    const login = await follow(browser, pending.url);
    expect(new URL(login.url).pathname).toBe("/login");
    const loginHtml = await login.res.text();
    expect(loginHtml).toContain('autocomplete="email"');
    expect(loginHtml).not.toContain('type="password"');

    const oauthQuery = queryOf(login.url);
    await browser.post("/login", { email: "ada@example.com", oauth_query: oauthQuery });
    const signedIn = await signInFrom(browser, env, lastCode(env, "ada@example.com"), { oauth_query: oauthQuery });
    const welcome = await follow(browser, location(signedIn));
    expect(new URL(welcome.url).pathname).toBe("/welcome");
    const nameHtml = await welcome.res.text();
    expect(nameHtml).toContain("What&#39;s your name?");
    expect(nameHtml).toMatch(/<input id="name" name="name"(?![^>]*value=)/);
    const next = unescape(/name="next" value="([^"]+)"/.exec(nameHtml)![1]!);
    expect((await browser.post("/welcome", { name: "  ", next })).status).toBe(400);
    const named = await browser.post("/welcome", { name: "Ada Lovelace", next });

    const consentStep = await follow(browser, location(named));
    expect(new URL(consentStep.url).pathname).toBe("/consent");
    expect(browser.urls.some((u) => new URL(u).pathname === "/select-org")).toBe(false);
    const callback = new URL(await consent(browser, consentStep.url));
    expect(callback.searchParams.get("state")).toBe(pending.state);
    const tokens = await exchange(env, app, callback.searchParams.get("code")!, pending.verifier);
    expect(tokens.status).toBe(200);
    const claims = await (await verifier(env, appAudience("notes"))).verifyAccessToken(tokens.json.access_token as string);
    expect(claims.org).toMatchObject({ name: "Ada Lovelace's workspace", role: "owner" });
    expect(claims.org.slug).toMatch(/^p-[a-z0-9]{12}$/);

    const [space] = personalSpace(env, "ada@example.com");
    expect(space).toMatchObject({ id: claims.org.id, role: "owner" });
    expect(JSON.parse(space!.metadata)).toEqual({ personal: true });
    expect(env.sqlite.prepare(`select count(*) as n from "organization"`).get()).toEqual({ n: 2 });
  });

  it("shows workspaces personal first, with Create a workspace, and lists the personal workspace first on select-org", async () => {
    const env = await setup();
    const browser = await signedUp(env, "ada@example.com", "Ada");
    const home = await browser.fetch("/");
    const html = await home.text();
    expect(html).toContain("<h2>Workspaces</h2>");
    expect(html).toContain("<summary>Create a workspace</summary>");
    expect(await browser.post("/orgs", { name: "Acme", slug: "acme" })).toHaveProperty("status", 303);
    const after = await (await browser.fetch("/")).text();
    expect(after.indexOf("Ada&#39;s workspace")).toBeGreaterThan(-1);
    expect(after.indexOf("Ada&#39;s workspace")).toBeLessThan(after.indexOf(">Acme<"));
    expect(after).toMatch(/Ada&#39;s workspace<\/a><\/span> <span>Personal<\/span>/);

    const app = await register(env, manifest());
    const pending = await startAuthorize(app);
    const choose = await follow(browser, pending.url);
    expect(new URL(choose.url).pathname).toBe("/select-org");
    const page = await choose.res.text();
    expect(page).toContain("<h1>Choose a workspace</h1>");
    expect(page.indexOf("Ada&#39;s workspace")).toBeLessThan(page.indexOf(">Acme<"));
  });

  it("has no invitations and no other members", async () => {
    const env = await setup();
    const browser = await signedUp(env);
    const [space] = personalSpace(env, "ada@example.com");
    const page = await (await browser.fetch(`/orgs/${space!.slug}`)).text();
    expect(page).not.toContain(`/orgs/${space!.slug}/invite`);
    const invited = await browser.post(`/orgs/${space!.slug}/invite`, { email: "bo@example.com", role: "member" });
    expect(invited.status).toBeGreaterThanOrEqual(400);
    expect(env.mail.filter((m) => m.tag === "invitation")).toHaveLength(0);
    const bo = await signedUp(env, "bo@example.com", "Bo");
    expect(bo).toBeDefined();
    const boId = (env.sqlite.prepare(`select "id" from "user" where "email" = 'bo@example.com'`).get() as { id: string }).id;
    await expect(env.auth.api.addMember({ body: { userId: boId, organizationId: space!.id, role: "member" } })).rejects.toThrow();
    expect(env.sqlite.prepare(`select count(*) as n from "member" where "organizationId" = ?`).get(space!.id)).toEqual({ n: 1 });
  });

  it("installs an app into the personal space", async () => {
    const env = await setup();
    await register(env, manifest({ scopes: ["openid", "org:read", "context:read"] }));
    const browser = await signedUp(env);
    const [space] = personalSpace(env, "ada@example.com");
    const page = await browser.fetch("/install?app=notes");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain(space!.id);
    const res = await browser.post("/install", { app: "notes", organizationId: space!.id });
    expect(res.status).toBe(303);
    const rows = env.sqlite.prepare(`select "status" from "appInstallation" where "organizationId" = ? and "appId" = 'notes'`).all(space!.id);
    expect(rows).toEqual([{ status: "active" }]);
  });
});

describe("password, optional", () => {
  it("sets a password on the account page, then signs in with it", async () => {
    const env = await setup();
    const browser = await signedUp(env);
    expect(await (await browser.fetch("/")).text()).toContain("Set password");
    expect((await browser.post("/password", { password: "short" })).status).toBe(400);
    expect((await browser.post("/password", { password: "correct horse battery" })).status).toBe(303);
    expect(await (await browser.fetch("/")).text()).toContain("Change password");

    const other = new Browser(env);
    const form = await other.fetch("/login/password?email=ada%40example.com");
    expect(await form.text()).toContain('autocomplete="current-password"');
    expect((await other.post("/login/password", { email: "ada@example.com", password: "correct horse battery" })).status).toBe(303);

    // Changing it takes the current one.
    expect((await browser.post("/password", { currentPassword: "wrong wrong wrong", password: "another long passphrase" })).status).toBe(400);
    expect((await browser.post("/password", { currentPassword: "correct horse battery", password: "another long passphrase" })).status).toBe(303);
    expect((await new Browser(env).post("/login/password", { email: "ada@example.com", password: "another long passphrase" })).status).toBe(303);
  });

  it("refuses a password found in a breach, when the check is on", async () => {
    const env = await setup({ breachedPasswordCheck: true });
    const browser = await signedUp(env);
    const breached = "correct horse battery";
    const sha1 = createHash("sha1").update(breached).digest("hex").toUpperCase();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://api.pwnedpasswords.com/range/")) throw new Error(`unexpected fetch ${url}`);
      return new Response(url.endsWith(sha1.slice(0, 5)) ? `${sha1.slice(5)}:42\r\n0000000000000000000000000000000000A:1` : "", { status: 200 });
    });
    const refused = await browser.post("/password", { password: breached });
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("That password has appeared in a data breach. Choose another.");
    expect(fetchSpy).toHaveBeenCalled();
    // Only the first five characters of the hash leave the server.
    for (const [input] of fetchSpy.mock.calls) expect(String(input instanceof Request ? input.url : input)).not.toContain(sha1.slice(5));
    expect(await (await browser.fetch("/")).text()).toContain("Set password");
    expect((await browser.post("/password", { password: "a passphrase nobody has leaked" })).status).toBe(303);
    // Changing to it is refused too.
    const change = await browser.post("/password", { currentPassword: "a passphrase nobody has leaked", password: breached });
    expect(change.status).toBe(400);
    expect(await change.text()).toContain("That password has appeared in a data breach. Choose another.");

    // If the service cannot be reached, no password is set.
    fetchSpy.mockRejectedValue(new Error("offline"));
    const other = await signedUp(env, "bo@example.com", "Bo");
    expect((await other.post("/password", { password: "another fine passphrase" })).status).toBe(400);
    expect(await (await other.fetch("/")).text()).toContain("Set password");
  });
});

describe("two-step verification", () => {
  it("is turned on with a key and a code, then asks for the authenticator code after the email code", async () => {
    const env = await setup();
    const tick = useClock();
    const browser = await signedUp(env);
    const { key } = await turnOnTwoStep(browser);
    expect(await (await browser.fetch("/")).text()).toMatch(/<h2>Two-step verification<\/h2>\s*<p>On<\/p>/);

    tick(61);
    const other = new Browser(env);
    const first = await signInWithCode(env, other, "ada@example.com");
    expect(first.status).toBe(200);
    expect(await first.text()).toContain("<h1>Two-step verification</h1>");
    // No session until the second step.
    expect(location(await other.fetch("/"))).toBe(`${ISSUER}/login`);
    const wrong = await other.post("/login/two-factor", { code: totp(key) === "000000" ? "111111" : "000000" });
    expect(wrong.status).toBe(401);
    expect(location(await other.fetch("/"))).toBe(`${ISSUER}/login`);
    tick(30);
    const done = await other.post("/login/two-factor", { code: totp(key) });
    expect(done.status).toBe(303);
    expect((await other.fetch("/")).status).toBe(200);
  });

  it("asks for it after a password too", async () => {
    const env = await setup();
    const browser = await signedUp(env);
    expect((await browser.post("/password", { password: "correct horse battery" })).status).toBe(303);
    const setupPage = await browser.post("/two-step/setup", {});
    expect(setupPage.status).toBe(400);
    await turnOnTwoStepWithPassword(browser, "correct horse battery");
    const other = new Browser(env);
    const first = await other.post("/login/password", { email: "ada@example.com", password: "correct horse battery" });
    expect(first.status).toBe(200);
    expect(await first.text()).toContain("<h1>Two-step verification</h1>");
    expect(location(await other.fetch("/"))).toBe(`${ISSUER}/login`);
  });

  it("takes a backup code once", async () => {
    const env = await setup();
    const tick = useClock();
    const browser = await signedUp(env);
    const { codes } = await turnOnTwoStep(browser);

    tick(61);
    const one = new Browser(env);
    expect((await signInWithCode(env, one, "ada@example.com")).status).toBe(200);
    expect((await one.post("/login/two-factor", { backupCode: codes[0]! })).status).toBe(303);
    expect((await one.fetch("/")).status).toBe(200);

    tick(61);
    const two = new Browser(env);
    expect((await signInWithCode(env, two, "ada@example.com")).status).toBe(200);
    expect((await two.post("/login/two-factor", { backupCode: codes[0]! })).status).toBe(401);
    expect(location(await two.fetch("/"))).toBe(`${ISSUER}/login`);
    expect((await two.post("/login/two-factor", { backupCode: codes[1]! })).status).toBe(303);
  });

  it("keeps the authorization request through the code and the second step", async () => {
    const env = await setup();
    const tick = useClock();
    const browser = await signedUp(env);
    const { key } = await turnOnTwoStep(browser);
    const app = await register(env, manifest());

    tick(61);
    const pending = await startAuthorize(app);
    const fresh = new Browser(env);
    const login = await follow(fresh, pending.url);
    const oauthQuery = queryOf(login.url);
    const second = await signInWithCode(env, fresh, "ada@example.com", { oauthQuery });
    expect(second.status).toBe(200);
    const html = await second.text();
    expect(unescape(/name="oauth_query" value="([^"]+)"/.exec(html)![1]!)).toBe(oauthQuery);
    tick(30);
    const passed = await fresh.post("/login/two-factor", { code: totp(key), oauth_query: oauthQuery });
    expect(passed.status).toBe(303);
    const consentStep = await follow(fresh, location(passed));
    expect(new URL(consentStep.url).pathname).toBe("/consent");
    const callback = new URL(await consent(fresh, consentStep.url));
    expect(callback.searchParams.get("state")).toBe(pending.state);
    expect((await exchange(env, app, callback.searchParams.get("code")!, pending.verifier)).status).toBe(200);
  });

  it("is turned off only with a current code, a backup code or the password", async () => {
    const env = await setup();
    const tick = useClock();
    const browser = await signedUp(env);
    const { key } = await turnOnTwoStep(browser);
    expect((await browser.post("/two-step/off", { proof: "" })).status).toBe(400);
    expect((await browser.post("/two-step/off", { proof: totp(key) === "000000" ? "111111" : "000000" })).status).toBe(400);
    expect((await browser.post("/two-step/off", { proof: "a guessed password" })).status).toBe(400);
    tick(30);
    expect((await browser.post("/two-step/off", { proof: totp(key) })).status).toBe(303);
    expect(await (await browser.fetch("/")).text()).toMatch(/<h2>Two-step verification<\/h2>\s*<p>Off<\/p>/);
    expect(env.sqlite.prepare(`select count(*) as n from "twoFactor"`).get()).toEqual({ n: 0 });

    tick(61);
    expect((await signInWithCode(env, new Browser(env), "ada@example.com")).status).toBe(303);
  });
});

async function turnOnTwoStepWithPassword(browser: Browser, password: string) {
  const setupPage = await browser.post("/two-step/setup", { password });
  expect(setupPage.status).toBe(200);
  const html = await setupPage.text();
  const key = /id="totp-key">([^<]+)</.exec(html)![1]!;
  const uri = unescape(/id="totp-uri">([^<]+)</.exec(html)![1]!);
  expect((await browser.post("/two-step/confirm", { uri, code: totp(key) })).status).toBe(200);
}
