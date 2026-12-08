import { afterEach, describe, expect, it, vi } from "vitest";
import { createLocalJWKSet, decodeProtectedHeader, jwtVerify, type JSONWebKeySet } from "jose";
import { authorizeUrl, deviceLogin, pkcePair, type DeviceCodePrompt } from "@admetos/sdk/auth";
import { ALL_SCOPES } from "../src/auth.js";
import { DEVICE_CODES_MAX } from "../src/app.js";
import { POLICY_SCOPE, SPECIALISTS_SCOPE } from "@admetos/contracts";
import {
  Browser,
  ISSUER,
  appAudience,
  follow,
  lastCode,
  location,
  manifest,
  queryOf,
  register,
  setup,
  signInWithCode,
  verifier,
  type Env,
} from "./helpers.js";

const GRANT = "urn:ietf:params:oauth:grant-type:device_code";

afterEach(() => vi.useRealTimers());

function nativeManifest(redirectUris: string[] = ["http://127.0.0.1/callback"]) {
  const m = manifest({ id: "operate", scopes: ["openid", "profile", "email", "offline_access", "org:read"] }) as { auth: Record<string, unknown> };
  m.auth.native = { redirectUris };
  return m;
}

async function post(env: Env, path: string, form: Record<string, string>, headers: Record<string, string> = {}) {
  const res = await env.app.request(`${ISSUER}${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(form).toString(),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

/** A verified, signed-in person with one org. */
async function person(env: Env, email = "ada@example.com", org = "acme") {
  const browser = new Browser(env);
  await signInWithCode(env, browser, email, { name: "Ada" });
  await env.auth.api.createOrganization({ headers: new Headers({ cookie: browser.cookieHeader() }), body: { name: org, slug: org } });
  return browser;
}

/** The organizationId radio labelled `name` on a page, else the first one (the personal workspace). */
function orgOption(html: string, name?: string): string | undefined {
  const options = [...html.matchAll(/name="organizationId" value="([^"]+)"[^>]*> ([^<]+)</g)];
  return (options.find((m) => m[2] === name) ?? options[0])?.[1];
}

/** Approve (or deny) a user code on the /device page, as the person would, in `org` (default acme). */
async function decide(browser: Browser, userCode: string, accept: boolean, org = "acme") {
  const page = await browser.fetch(`/device?user_code=${encodeURIComponent(userCode)}`);
  expect(page.status).toBe(200);
  const organizationId = orgOption(await page.text(), org);
  return browser.post("/device", { user_code: userCode, accept: String(accept), ...(organizationId ? { organizationId } : {}) });
}

function useClock() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-07T12:00:00Z"));
  return (seconds: number) => vi.setSystemTime(new Date(Date.now() + seconds * 1000));
}

describe("device authorization (RFC 8628)", () => {
  it("is advertised in discovery", async () => {
    const env = await setup();
    for (const path of ["/.well-known/openid-configuration", "/.well-known/oauth-authorization-server"]) {
      const doc = (await (await env.app.request(`${ISSUER}${path}`)).json()) as Record<string, unknown>;
      expect(doc.device_authorization_endpoint).toBe(`${ISSUER}/device/code`);
      expect(doc.grant_types_supported).toContain(GRANT);
      expect([...(doc.scopes_supported as string[])].sort()).toEqual([...ALL_SCOPES, POLICY_SCOPE, SPECIALISTS_SCOPE].sort());
    }
  });

  it("issues the same tokens as the code flow: ES256, the app's audience, the chosen org, refreshable", async () => {
    const env = await setup();
    const app = await register(env, nativeManifest());
    const clientId = app.native!.clientId;
    const tick = useClock();

    const start = await post(env, "/device/code", { client_id: clientId, scope: "openid email offline_access org:read" });
    expect(start.status).toBe(200);
    expect(start.json).toMatchObject({ verification_uri: `${ISSUER}/device`, expires_in: 600, interval: 5 });
    const deviceCode = start.json.device_code as string;
    const userCode = start.json.user_code as string;
    expect(start.json.verification_uri_complete).toBe(`${ISSUER}/device?user_code=${userCode}`);

    const poll = () => post(env, "/oauth2/token", { grant_type: GRANT, device_code: deviceCode, client_id: clientId });
    expect((await poll()).json.error).toBe("authorization_pending");
    expect((await poll()).json.error).toBe("slow_down");

    const browser = await person(env);
    const done = await decide(browser, userCode.toLowerCase().replace(/(.{4})/, "$1-"), true);
    expect(done.status).toBe(200);
    expect(await done.text()).toContain("Device connected");

    tick(6);
    const tokens = await poll();
    expect(tokens.status).toBe(200);
    expect(decodeProtectedHeader(tokens.json.access_token as string)).toMatchObject({ alg: "ES256", typ: "at+jwt" });
    const claims = await (await verifier(env, appAudience("operate"))).verifyAccessToken(tokens.json.access_token as string, ["org:read"]);
    expect(claims.org).toMatchObject({ slug: "acme", role: "owner" });
    expect(claims.client_id).toBe(clientId);
    expect(claims.sub).toMatch(/^usr_/);

    const jwks = (await (await env.app.request(`${ISSUER}/.well-known/jwks.json`)).json()) as JSONWebKeySet;
    const id = await jwtVerify(tokens.json.id_token as string, createLocalJWKSet(jwks), { issuer: ISSUER, audience: clientId });
    expect(id.payload).toMatchObject({ email: "ada@example.com", email_verified: true });

    // The code is single use.
    tick(6);
    expect((await poll()).json.error).toBe("invalid_grant");

    // A public client refreshes with its id alone, and keeps the org.
    const refreshed = await post(env, "/oauth2/token", { grant_type: "refresh_token", refresh_token: tokens.json.refresh_token as string, client_id: clientId });
    expect(refreshed.status).toBe(200);
    const again = await (await verifier(env, appAudience("operate"))).verifyAccessToken(refreshed.json.access_token as string);
    expect(again.org.slug).toBe("acme");
  });

  it("limits how many device authorizations one network address can start", async () => {
    const env = await setup();
    const app = await register(env, nativeManifest());
    const from = (ip: string) => ({ "cf-connecting-ip": ip });
    for (let i = 0; i < DEVICE_CODES_MAX; i++) {
      expect((await post(env, "/device/code", { client_id: app.native!.clientId, scope: "openid" }, from("203.0.113.7"))).status).toBe(200);
    }
    const refused = await post(env, "/device/code", { client_id: app.native!.clientId, scope: "openid" }, from("203.0.113.7"));
    expect(refused.status).toBe(429);
    expect(refused.json.error).toBe("temporarily_unavailable");
    // Spoofed forwarding headers do not move the request to another address.
    const spoofed = await post(env, "/device/code", { client_id: app.native!.clientId, scope: "openid" }, { ...from("203.0.113.7"), "x-forwarded-for": "198.51.100.1" });
    expect(spoofed.status).toBe(429);
    expect((await post(env, "/device/code", { client_id: app.native!.clientId, scope: "openid" }, from("203.0.113.8"))).status).toBe(200);
  });

  it("tells the device when the person denies", async () => {
    const env = await setup();
    const app = await register(env, nativeManifest());
    const tick = useClock();
    const start = await post(env, "/device/code", { client_id: app.native!.clientId, scope: "openid org:read" });
    const browser = await person(env);
    const res = await decide(browser, start.json.user_code as string, false);
    expect(await res.text()).toContain("Request denied");
    tick(6);
    const poll = await post(env, "/oauth2/token", { grant_type: GRANT, device_code: start.json.device_code as string, client_id: app.native!.clientId });
    expect(poll.json.error).toBe("access_denied");
  });

  it("connects a device to the personal workspace of someone with no other workspace", async () => {
    const env = await setup();
    const app = await register(env, nativeManifest());
    const tick = useClock();
    const start = await post(env, "/device/code", { client_id: app.native!.clientId, scope: "openid org:read" });
    const browser = new Browser(env);
    await signInWithCode(env, browser, "bo@example.com", { name: "Bo" });
    const done = await decide(browser, start.json.user_code as string, true);
    expect(await done.text()).toContain("Device connected");
    tick(6);
    const tokens = await post(env, "/oauth2/token", { grant_type: GRANT, device_code: start.json.device_code as string, client_id: app.native!.clientId });
    const claims = await (await verifier(env, appAudience("operate"))).verifyAccessToken(tokens.json.access_token as string);
    expect(claims.org).toMatchObject({ name: "Bo's workspace", role: "owner" });
    expect(claims.org.slug).toMatch(/^p-[a-z0-9]{12}$/);
  });

  it("refuses an org the person does not belong to", async () => {
    const env = await setup();
    const app = await register(env, nativeManifest());
    const start = await post(env, "/device/code", { client_id: app.native!.clientId, scope: "openid org:read" });
    const owner = await person(env, "owner@example.com", "other");
    const otherOrg = orgOption(await (await owner.fetch(`/device?user_code=${start.json.user_code}`)).text(), "other")!;
    const browser = await person(env);
    const res = await browser.post("/device", { user_code: start.json.user_code as string, accept: "true", organizationId: otherOrg });
    expect(res.status).toBe(400);
    const poll = await post(env, "/oauth2/token", { grant_type: GRANT, device_code: start.json.device_code as string, client_id: app.native!.clientId });
    expect(poll.json.error).toBe("authorization_pending");
  });

  it("sends someone signed out to sign in by code, then back", async () => {
    const env = await setup();
    const app = await register(env, nativeManifest());
    const start = await post(env, "/device/code", { client_id: app.native!.clientId, scope: "openid org:read" });
    const here = `/device?user_code=${start.json.user_code}`;
    const browser = new Browser(env);
    const login = location(await browser.fetch(here));
    expect(new URL(login).pathname).toBe("/login");
    expect(new URL(login).searchParams.get("next")).toBe(here);
    const signedIn = await signInWithCode(env, browser, "cy@example.com", { next: here, name: "Cy" });
    expect(location(signedIn)).toBe(`${ISSUER}${here}`);
    const back = await follow(browser, location(signedIn));
    expect(back.url).toBe(`${ISSUER}${here}`);
    expect(await back.res.text()).toContain("Connect a device");
  });

  it("sends someone with an unverified password account to confirm by code, then back", async () => {
    const env = await setup();
    const app = await register(env, nativeManifest());
    const start = await post(env, "/device/code", { client_id: app.native!.clientId, scope: "openid org:read" });
    const here = `/device?user_code=${start.json.user_code}`;
    await env.auth.api.signUpEmail({ body: { name: "Di", email: "di@example.com", password: "correct horse battery" } });
    const browser = new Browser(env);
    const signedIn = await browser.post("/login/password", { email: "di@example.com", password: "correct horse battery", next: here });
    const check = await follow(browser, location(signedIn));
    expect(new URL(check.url).pathname).toBe("/verify");
    const confirmed = await browser.post("/verify", { code: lastCode(env, "di@example.com"), next: here });
    expect(location(confirmed)).toBe(`${ISSUER}${here}`);
    expect(await (await follow(browser, location(confirmed))).res.text()).toContain("Connect a device");
  });

  it("does not let a confidential web client use the device grant", async () => {
    const env = await setup();
    const app = await register(env, manifest());
    const basic = { authorization: `Basic ${btoa(`${app.clientId}:${app.clientSecret}`)}` };
    const start = await post(env, "/device/code", { scope: "openid" }, basic);
    expect(start.status).toBeGreaterThanOrEqual(400);
    expect(start.json.device_code).toBeUndefined();
  });

  it("rejects unknown codes and limits guessing", async () => {
    const env = await setup();
    const browser = await person(env);
    const miss = await browser.fetch("/device?user_code=WRONG-CODE");
    expect(miss.status).toBe(400);
    expect(await miss.text()).toContain('role="alert"');
    let last = 0;
    for (let i = 0; i < 10; i++) last = (await browser.fetch(`/device?user_code=GUESS${i}`)).status;
    expect(last).toBe(429);
  });

  it("closes the plugin's JSON approval and session-token routes", async () => {
    const env = await setup();
    const browser = await person(env);
    for (const path of ["/device/approve", "/device/deny", "/device/token"]) {
      const res = await browser.fetch(path, { method: "POST", headers: { origin: ISSUER, "content-type": "application/json" }, body: JSON.stringify({ userCode: "X" }) });
      expect(res.status).toBe(404);
    }
  });

  it("works end to end with the SDK's deviceLogin", async () => {
    const env = await setup();
    const app = await register(env, nativeManifest());
    const tick = useClock();
    const browser = await person(env);
    const prompts: DeviceCodePrompt[] = [];
    const tokens = await deviceLogin({
      issuer: ISSUER,
      clientId: app.native!.clientId,
      scopes: ["openid", "org:read"],
      appId: "operate",
      fetch: ((input: string | URL | Request, init?: RequestInit) => env.app.request(String(input), init)) as typeof fetch,
      prompt: async (p) => {
        prompts.push(p);
        await decide(browser, p.userCode, true);
      },
      sleep: async (ms) => void tick(ms / 1000),
    });
    expect(prompts[0]!.verificationUri).toBe(`${ISSUER}/device`);
    const claims = await (await verifier(env, appAudience("operate"))).verifyAccessToken(tokens.access_token);
    expect(claims.org.slug).toBe("acme");
  });
});

describe("loopback redirects (RFC 8252)", () => {
  async function authorizeWith(env: Env, clientId: string, redirectUri: string) {
    const { verifier: codeVerifier, challenge } = await pkcePair();
    const url = authorizeUrl({ issuer: ISSUER, clientId, redirectUri, scopes: ["openid", "org:read"], state: "s", nonce: "n", codeChallenge: challenge });
    return { url, codeVerifier };
  }

  it("accepts any port on a native client's registered loopback URI and exchanges the code without a secret", async () => {
    const env = await setup();
    const app = await register(env, nativeManifest());
    const clientId = app.native!.clientId;
    const browser = await person(env);
    const redirectUri = "http://127.0.0.1:53682/callback";
    const { url, codeVerifier } = await authorizeWith(env, clientId, redirectUri);
    const consentStep = await follow(browser, url);
    expect(new URL(consentStep.url).pathname).toBe("/consent");
    const res = await browser.post("/consent", { accept: "true", oauth_query: queryOf(consentStep.url) });
    const callback = new URL(location(res));
    expect(callback.origin + callback.pathname).toBe("http://127.0.0.1:53682/callback");
    const tokens = await post(env, "/oauth2/token", {
      grant_type: "authorization_code",
      code: callback.searchParams.get("code")!,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
      client_id: clientId,
    });
    expect(tokens.status).toBe(200);
    const claims = await (await verifier(env, appAudience("operate"))).verifyAccessToken(tokens.json.access_token as string);
    expect(claims.org.slug).toBe("acme");
  });

  it("rejects a loopback redirect anywhere else", async () => {
    const env = await setup();
    const app = await register(env, nativeManifest());
    const browser = await person(env);
    const cases: [string, string][] = [
      // The web client registered only https.
      [app.clientId, "http://127.0.0.1:53682/callback"],
      // The native client: another path, another loopback host, https.
      [app.native!.clientId, "http://127.0.0.1:53682/other"],
      [app.native!.clientId, "http://localhost:53682/callback"],
      [app.native!.clientId, "https://127.0.0.1:53682/callback"],
    ];
    for (const [clientId, redirectUri] of cases) {
      const { url } = await authorizeWith(env, clientId, redirectUri);
      const end = await follow(browser, url);
      expect(end.url.startsWith(ISSUER), redirectUri).toBe(true);
      expect(new URL(end.url).searchParams.get("error"), redirectUri).toMatch(/invalid_redirect|invalid_request/);
    }
  });

  it("refuses a loopback redirect in the web client list at registration", async () => {
    const env = await setup();
    const m = manifest({ id: "devapp" }) as { auth: { redirectUris: string[] } };
    m.auth.redirectUris = ["http://127.0.0.1:3000/callback"];
    await expect(register(env, m)).rejects.toThrow();
  });

  it("updates both clients in place on re-registration", async () => {
    const env = await setup();
    const app = await register(env, nativeManifest(["http://127.0.0.1/callback"]));
    const again = await register(env, nativeManifest(["http://127.0.0.1/callback", "http://[::1]/callback"]));
    expect(again.native!.clientId).toBe(app.native!.clientId);
    expect(again.clientId).toBe(app.clientId);
  });
});
