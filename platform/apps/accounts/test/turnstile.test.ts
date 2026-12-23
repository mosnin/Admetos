import { afterEach, describe, expect, it, vi } from "vitest";
import { TURNSTILE_FIELD, TURNSTILE_VERIFY_URL, fakeHumanCheck, turnstile, turnstileFromEnv } from "../src/turnstile.js";
import { makeSignature } from "better-auth/crypto";
import { Browser, ISSUER, setup } from "./helpers.js";

afterEach(() => {
  vi.useRealTimers();
});

const PASSWORD = "correct horse battery";

async function withAccount(env: Awaited<ReturnType<typeof setup>>, email: string) {
  await env.auth.api.signUpEmail({ body: { name: "Ada", email, password: PASSWORD } });
  env.sqlite.prepare(`update "user" set "emailVerified" = 1 where "email" = ?`).run(email);
}

describe("sign-in without a human check configured", () => {
  it("draws no widget, loads no script and asks for no token", async () => {
    const env = await setup();
    const browser = new Browser(env);
    const page = await browser.fetch("/login");
    expect(page.headers.get("content-security-policy")).toBe("default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self' data:; script-src 'self'; base-uri 'none'; frame-ancestors 'none'");
    const html = await page.text();
    expect(html).not.toMatch(/turnstile/);
    expect(html).not.toMatch(/<script(?! src="\/assets\/)/);
    expect((await browser.post("/login", { email: "ada@example.com" })).status).toBe(200);
    expect(env.mail.filter((m) => m.to === "ada@example.com")).toHaveLength(1);
    await withAccount(env, "grace@example.com");
    expect((await browser.post("/login/password", { email: "grace@example.com", password: PASSWORD })).status).toBe(303);
  });
});

describe("sign-in with a human check", () => {
  it("draws the widget on the email and password pages, and lets its origin in", async () => {
    const check = fakeHumanCheck();
    const env = await setup({ humanCheck: check });
    for (const path of ["/login", "/login/password?email=ada%40example.com"]) {
      const res = await new Browser(env).fetch(path);
      const html = await res.text();
      expect(html, path).toContain(check.widget.head);
      expect(html, path).toContain(check.widget.body);
      const csp = res.headers.get("content-security-policy")!;
      expect(csp, path).toContain("script-src 'self' https://check.example;");
      expect(csp, path).toContain("frame-src https://check.example;");
      expect(csp, path).toContain("frame-ancestors 'none'");
    }
  });

  it("sends no code, and so signs nobody up, without a passing token", async () => {
    const check = fakeHumanCheck("pass");
    const env = await setup({ humanCheck: check });
    const browser = new Browser(env);
    for (const form of [{}, { [check.field]: "forged" }]) {
      const res = await browser.post("/login", { email: "ada@example.com", ...form });
      expect(res.status).toBe(400);
      expect(await res.text()).toContain("We couldn&#39;t confirm you&#39;re a person. Try again.");
    }
    expect(env.mail.filter((m) => m.to === "ada@example.com")).toHaveLength(0);
    const ok = await browser.post("/login", { email: "ada@example.com", [check.field]: "pass" });
    expect(ok.status).toBe(200);
    expect(env.mail.filter((m) => m.to === "ada@example.com")).toHaveLength(1);
    expect(check.asked).toEqual([undefined, "forged", "pass"]);
  });

  it("sends a new code, and so signs nobody up, only after the email step passed the check in this browser", async () => {
    const check = fakeHumanCheck("pass");
    const env = await setup({ humanCheck: check });
    const sentTo = (email: string) => env.mail.filter((m) => m.to === email).length;

    // Straight to "Send a new code": no pass, no code, no account.
    const bot = await new Browser(env).post("/login/resend", { email: "bot@example.com" });
    expect(bot.status).toBe(400);
    expect(await bot.text()).toContain("We couldn&#39;t confirm you&#39;re a person. Try again.");
    expect(sentTo("bot@example.com")).toBe(0);

    const browser = new Browser(env);
    expect((await browser.post("/login", { email: "ada@example.com", [check.field]: "pass" })).status).toBe(200);
    // The pass is for that address only.
    expect((await browser.post("/login/resend", { email: "bot@example.com" })).status).toBe(400);
    expect(sentTo("bot@example.com")).toBe(0);
    // And for that browser only.
    expect((await new Browser(env).post("/login/resend", { email: "ada@example.com" })).status).toBe(400);
    // A minute later the same browser gets a new code without a second check.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(Date.now() + 61_000));
    const resent = await browser.post("/login/resend", { email: "ada@example.com" });
    expect(resent.status).toBe(200);
    expect(sentTo("ada@example.com")).toBe(2);
    // Once the pass has run out, it is back to the email step.
    vi.setSystemTime(new Date(Date.now() + 16 * 60_000));
    expect((await browser.post("/login/resend", { email: "ada@example.com" })).status).toBe(400);
    expect(sentTo("ada@example.com")).toBe(2);
    expect(env.sqlite.prepare(`select count(*) as n from "user" where "email" = ?`).get("bot@example.com")).toEqual({ n: 0 });
  });

  it("takes a pass only from a value signed as a pass", async () => {
    const check = fakeHumanCheck("pass");
    const env = await setup({ humanCheck: check });
    const secret = (await env.auth.$context).secret;
    const resend = async (value: string) => {
      const cookie = `__Host-human_pass=${encodeURIComponent(`${value}.${await makeSignature(value, secret)}`)}`;
      return env.app.request(new URL("/login/resend", ISSUER).toString(), {
        method: "POST",
        headers: { cookie, origin: ISSUER, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ email: "ada@example.com" }).toString(),
      });
    };
    const expires = Math.floor(Date.now() / 1000) + 600;
    // Signed with the same secret, but not as a pass: refused.
    expect((await resend(`${expires}:ada@example.com`)).status).toBe(400);
    expect(env.mail.filter((m) => m.to === "ada@example.com")).toHaveLength(0);
    // The same value signed as a pass is taken.
    expect((await resend(`human_pass:${expires}:ada@example.com`)).status).toBe(200);
  });

  it("checks no password without a passing token", async () => {
    const check = fakeHumanCheck("pass");
    const env = await setup({ humanCheck: check });
    await withAccount(env, "grace@example.com");
    const browser = new Browser(env);
    const refused = await browser.post("/login/password", { email: "grace@example.com", password: PASSWORD });
    expect(refused.status).toBe(400);
    expect(refused.headers.getSetCookie()).toEqual([]);
    expect((await browser.post("/login/password", { email: "grace@example.com", password: PASSWORD, [check.field]: "pass" })).status).toBe(303);
  });
});

describe("turnstile", () => {
  function server(answer: () => Response | Promise<Response>) {
    const calls: { url: string; body: URLSearchParams }[] = [];
    const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), body: new URLSearchParams(init?.body as URLSearchParams) });
      return answer();
    }) as typeof globalThis.fetch;
    return { calls, check: turnstile({ siteKey: "site-key", secretKey: "secret-key", hostname: "accounts.admetos.org", fetch }) };
  }

  it("is on only with both keys", () => {
    expect(turnstileFromEnv({}, ISSUER)).toBeUndefined();
    expect(turnstileFromEnv({ TURNSTILE_SITE_KEY: "s" }, ISSUER)).toBeUndefined();
    expect(turnstileFromEnv({ TURNSTILE_SECRET_KEY: "k", TURNSTILE_SITE_KEY: " " }, ISSUER)).toBeUndefined();
    expect(turnstileFromEnv({ TURNSTILE_SITE_KEY: "s", TURNSTILE_SECRET_KEY: "k" }, "https://accounts.admetos.org")).toEqual({
      siteKey: "s",
      secretKey: "k",
      hostname: "accounts.admetos.org",
    });
  });

  it("verifies the token server-side, for this host only", async () => {
    const { calls, check } = server(() => Response.json({ success: true, hostname: "accounts.admetos.org" }));
    expect(check.field).toBe(TURNSTILE_FIELD);
    expect(check.widget.body).toBe('<div class="cf-turnstile" data-sitekey="site-key" data-appearance="interaction-only"></div>');
    expect(await check.verify("token", "203.0.113.9")).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(TURNSTILE_VERIFY_URL);
    expect(Object.fromEntries(calls[0]!.body)).toEqual({ secret: "secret-key", response: "token", remoteip: "203.0.113.9" });
    expect(await server(() => Response.json({ success: true, hostname: "evil.example" })).check.verify("token", undefined)).toBe(false);
    expect(await server(() => Response.json({ success: false, "error-codes": ["invalid-input-response"] })).check.verify("token", undefined)).toBe(false);
    expect(await server(() => new Response("down", { status: 500 })).check.verify("token", undefined)).toBe(false);
    expect(await server(() => Promise.reject(new Error("offline"))).check.verify("token", undefined)).toBe(false);
  });

  it("asks nothing for a missing or oversized token", async () => {
    const { calls, check } = server(() => Response.json({ success: true, hostname: "accounts.admetos.org" }));
    expect(await check.verify(undefined, undefined)).toBe(false);
    expect(await check.verify("x".repeat(4096), undefined)).toBe(false);
    expect(calls).toHaveLength(0);
  });
});
