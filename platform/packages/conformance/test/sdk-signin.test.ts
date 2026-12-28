import { beforeAll, expect, it, vi } from "vitest";
import { base64url, createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { ownerAlarms } from "@admetos/sdk/alarms";
import { appAudience } from "@admetos/sdk/auth";
import { principalVerifier } from "@admetos/sdk/app";
import { signIn, type SignInOptions } from "@admetos/sdk/signin";
import { memoryStore } from "@admetos/sdk/storage";
import { TEST_ORG } from "../src/issuer.js";
import { app } from "./sdk-fixture.js";

const issuer = "https://accounts.example.com", clientId = "client.demo", clientSecret = "test-secret";
const redirectUri = app.manifest.auth.redirectUris[0]!;
const audience = appAudience("demo");
const userinfo = issuer + "/oauth2/userinfo";
const subject = "usr_test0001";
let keys: Awaited<ReturnType<typeof generateKeyPair>>, jwks: ReturnType<typeof createLocalJWKSet>;

beforeAll(async () => {
  keys = await generateKeyPair("ES256", { extractable: true });
  jwks = createLocalJWKSet({ keys: [{ ...await exportJWK(keys.publicKey), kid: "test" }] });
});

async function jwt(aud: string | string[], typ: string, claims: object) {
  return new SignJWT({ org: TEST_ORG, ...claims }).setIssuer(issuer).setSubject(subject).setAudience(aud)
    .setIssuedAt().setExpirationTime("5m").setProtectedHeader({ alg: "ES256", kid: "test", typ }).sign(keys.privateKey);
}
async function access(aud: string | string[], extra?: object) {
  return jwt(aud, "at+jwt", { client_id: clientId, app: "demo", scope: "openid", jti: "jti_12345678", ...extra });
}

function setup(opts: Partial<SignInOptions> = {}, overrides: { identity?: object; access?: object; aud?: string[]; reply?: object } = {}) {
  const metrics: object[] = [];
  let sent = 0;
  let start: URL;
  const login = signIn({
    manifest: app.manifest, issuer, jwks, clientId, clientSecret, redirectUri, store: memoryStore(),
    onRequest: (m) => metrics.push(m),
    fetch: async (url, init) => {
      sent++;
      expect(url).toBe(issuer + "/oauth2/token");
      const form = new URLSearchParams(String(init?.body));
      const verifier = form.get("code_verifier")!;
      expect(form.get("code")).toBe("code-test-only");
      expect(form.get("redirect_uri")).toBe(redirectUri);
      const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
      expect(base64url.encode(new Uint8Array(h))).toBe(start.searchParams.get("code_challenge"));
      expect(init?.redirect).toBe("manual");
      expect(new Headers(init?.headers).get("authorization")).toBe("Basic " + btoa(clientId + ":" + clientSecret));
      return Response.json({
        token_type: "Bearer", expires_in: 300, scope: "openid",
        access_token: await access(overrides.aud ?? [audience, userinfo], overrides.access),
        id_token: await jwt(clientId, "JWT", { nonce: start.searchParams.get("nonce"), ...overrides.identity }),
        ...overrides.reply,
      });
    },
    ...opts,
  });
  async function begin(expectedOrgId = TEST_ORG.id) {
    const res = await login.begin({ expectedOrgId });
    start = new URL(res.headers.get("location")!);
    const state = start.searchParams.get("state")!;
    const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
    const q = new URLSearchParams({ code: "code-test-only", state, iss: issuer });
    expect(start.searchParams.get("scope")).toBe("openid");
    expect(start.searchParams.get("code_challenge_method")).toBe("S256");
    expect(start.searchParams.get("resource")).toBe(audience);
    expect(start.href).not.toContain(cookie.split("=")[1]!);
    return {
      start, state, cookie, q,
      request: () => new Request(redirectUri + "?" + q, { headers: { cookie } }),
    };
  }
  return { begin, login, sent: () => sent, metrics };
}

it("completes PKCE and keeps the credentials and login parameters out of metrics", async () => {
  const { login, begin, metrics, sent } = setup();
  const { request, state, cookie } = await begin();
  const result = await login.finish(request());
  expect(result.access.sub).toBe(subject);
  expect(result.credentials().accessToken).toBeTruthy();
  expect(result.identity.org).toEqual(TEST_ORG);
  expect(sent()).toBe(1);
  expect(metrics).toHaveLength(1);
  for (const secret of [state, subject, cookie, clientSecret, clientId, "code-test-only", result.credentials().accessToken]) {
    expect(JSON.stringify(metrics)).not.toContain(secret);
  }
});

it("requires the exact callback, a unique state, the response issuer and the right browser", async () => {
  const { begin, login, sent } = setup();
  const a = await begin(), b = await begin();
  const url = a.request().url;
  for (const [target, cookie] of [
    [url, b.cookie], [url, a.cookie + "; " + b.cookie], [url + "&state=another", a.cookie],
    [url.replace(a.state, "unknown"), a.cookie], [url.replace("demo.example", "other.example"), a.cookie],
    [url.replace("accounts.example.com", "elsewhere.example"), a.cookie],
  ] as const) await expect(login.finish(new Request(target, { headers: { cookie } }))).rejects.toMatchObject({ code: "unauthenticated" });
  expect(sent()).toBe(0);
  a.q.append("code", "duplicate");
  await expect(login.finish(a.request())).rejects.toMatchObject({ code: "unauthenticated" });
  b.q.set("error", "access_denied");
  await expect(login.finish(b.request())).rejects.toMatchObject({ code: "unauthenticated" });
  expect(sent()).toBe(0);
});

it("rejects inconsistent signed identity, scope, workspace, client and audience claims", async () => {
  for (const invalid of [
    { reply: { error: "access_denied" } }, { reply: { expires_in: 0 } },
    { reply: { scope: "openid context:write" } }, { reply: { scope: "context:write" } },
    { identity: { nonce: "wrong" } }, { identity: { at_hash: "wrong" } }, { identity: { azp: "other" } },
    { identity: { email: "a@example.com", email_verified: false } },
    { access: { app: "other" } }, { access: { client_id: "other" } },
    { access: { org: { ...TEST_ORG, role: "agent" } } }, { access: { scope: "openid context:write" } },
    { aud: [audience, "https://other.example/oauth2/userinfo"] },
  ]) {
    const { begin, login, sent } = setup({}, invalid);
    const { request } = await begin();
    await expect(login.finish(request())).rejects.toMatchObject({ code: "unauthenticated" });
    expect(sent()).toBe(1);
  }
  const { begin, login } = setup();
  await expect(login.finish((await begin("org_wrong001")).request())).rejects.toMatchObject({ code: "unauthenticated" });
  const principal = principalVerifier(app.manifest, { issuer, jwks });
  await expect(principal.verify(await access([audience, userinfo], { scope: "context:read" }))).rejects.toThrow();
  await expect(principal.verify(await access([audience, userinfo, "elsewhere"]))).rejects.toThrow();
  await expect(principal.verify(await access([userinfo, audience]))).resolves.toMatchObject({ kind: "person" });
});

it("consumes a callback before sending and never replays the code after an interruption", async () => {
  const send = vi.fn(async () => { throw new Error("sensitive infrastructure detail"); });
  const { begin, login } = setup({ fetch: send });
  const { request } = await begin();
  await expect(login.finish(request())).rejects.toMatchObject({ code: "unavailable", sent: true });
  await expect(login.finish(request())).rejects.toMatchObject({ code: "unauthenticated" });
  expect(send).toHaveBeenCalledTimes(1);
});

it("wakes for abandoned sign-ins on this binding only and catches up in bounded pages", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const start = Date.now();
    const store = memoryStore();
    const { login, begin } = setup({ ttlMs: 10_000, store });
    const other = setup({ ttlMs: 1_000, store, clientId: "other" });
    let at: number | null = null;
    const alarms = ownerAlarms({
      appId: app.manifest.id, store, additional: login.nextExpiry,
      timer: {
        async getAlarm() { return at; },
        async setAlarm(when) { at = when; },
        async deleteAlarm() { at = null; },
      },
    });
    await other.begin();
    expect(await alarms.repair()).toBeUndefined();
    await alarms.protect(() => begin());
    await alarms.protect(() => begin());
    expect(at).toBe(start + 10_000);
    vi.setSystemTime(start + 10_000);
    at = null;
    expect(await alarms.wake(() => login.clearExpired(1))).toBe(1);
    expect(at).toBe(start + 11_000);
    vi.setSystemTime(start + 11_000);
    at = null;
    expect(await alarms.wake(() => login.clearExpired(1))).toBe(1);
    expect(at).toBeNull();
    expect(alarms.next()).toBeUndefined();
    expect(other.login.clearExpired()).toBe(1);
    expect(store.stats().rows).toBe(0);
  } finally { vi.useRealTimers(); }
});

it("sweeps only expired state and refuses unregistered settings", async () => {
  vi.useFakeTimers();
  try {
    const { login, begin, sent } = setup({ ttlMs: 10_000 });
    const a = await begin();
    vi.advanceTimersByTime(9999);
    expect(login.clearExpired()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(login.clearExpired()).toBe(1);
    await expect(login.finish(a.request())).rejects.toThrow();
    expect(sent()).toBe(0);
  } finally { vi.useRealTimers(); }
  expect(() => setup({ redirectUri: redirectUri + "?next=/secret" })).toThrow();
  expect(() => setup({ redirectUri: "https://unknown.example/cb" })).toThrow();
  expect(() => setup({ issuer: "http://example.com" })).toThrow();
  expect(() => setup({ scopes: ["openid", "org:admin"] })).toThrow();
});
