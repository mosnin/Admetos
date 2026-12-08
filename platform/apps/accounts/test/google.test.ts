import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SignJWT, exportJWK, generateKeyPair, type JWK } from "jose";
import { GOOGLE_AUTHORIZE_URL, GOOGLE_JWKS_URL, GOOGLE_TOKEN_URL, type GoogleConfig } from "../src/google.js";
import { Browser, ISSUER, lastCode, location, person, setup, signInWithCode, type Env } from "./helpers.js";

afterEach(() => {
  vi.restoreAllMocks();
});

const CLIENT = { clientId: "test-client.apps.googleusercontent.com", clientSecret: "test-only-google-secret" };

type Claims = Record<string, unknown>;

/**
 * Google, offline: a key pair, its JWKS, and a token endpoint that hands out
 * one ID token per code, once. `next` sets the claims of the next code's token.
 */
async function fakeGoogle() {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const stranger = await generateKeyPair("RS256");
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  const codes = new Map<string, { claims: Claims; signer?: "stranger" }>();
  const exchanged: URLSearchParams[] = [];
  let jwksFetches = 0;
  let counter = 0;

  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === GOOGLE_JWKS_URL) {
      jwksFetches++;
      return Response.json({ keys: [jwk] });
    }
    if (url === GOOGLE_TOKEN_URL) {
      const body = new URLSearchParams(String(init?.body ?? ""));
      exchanged.push(body);
      const issued = codes.get(body.get("code") ?? "");
      if (!issued || body.get("client_secret") !== CLIENT.clientSecret) return Response.json({ error: "invalid_grant" }, { status: 400 });
      codes.delete(body.get("code")!); // single use, as Google's are
      const key = issued.signer === "stranger" ? stranger.privateKey : privateKey;
      const now = Math.floor(Date.now() / 1000);
      const idToken = await new SignJWT({ iss: "https://accounts.google.com", aud: CLIENT.clientId, iat: now, exp: now + 3600, ...issued.claims })
        .setProtectedHeader({ alg: "RS256", kid: "k1", typ: "JWT" })
        .sign(key);
      return Response.json({ access_token: "ya29.test", id_token: idToken, token_type: "Bearer", expires_in: 3599 });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  return {
    config: { ...CLIENT, fetch: fetchImpl } satisfies GoogleConfig,
    exchanged,
    jwksFetches: () => jwksFetches,
    /** A code Google would send back for the consent at `authorizeUrl`, whose token carries `claims`. */
    code(authorizeUrl: string, claims: Claims, opts: { signer?: "stranger" } = {}): string {
      const nonce = new URL(authorizeUrl).searchParams.get("nonce");
      const code = `4/code-${++counter}`;
      codes.set(code, { claims: { nonce, email_verified: true, ...claims }, ...opts });
      return code;
    },
  };
}

async function googleEnv() {
  const google = await fakeGoogle();
  const env = await setup({ google: google.config });
  return { env, google };
}

/** Press "Continue with Google": the redirect to Google's consent. */
async function startGoogle(browser: Browser, resume: Record<string, string> = {}) {
  const res = await browser.post("/login/google", resume);
  expect(res.status).toBe(303);
  const to = location(res);
  expect(to.startsWith(GOOGLE_AUTHORIZE_URL)).toBe(true);
  return to;
}

/** Google sends the browser back with `code` and the state it was given. */
function callback(browser: Browser, authorizeUrl: string, code: string, state = new URL(authorizeUrl).searchParams.get("state")!) {
  return browser.fetch(`/login/google/callback?${new URLSearchParams({ state, code, scope: "openid email" })}`);
}

function users(env: Env, email: string) {
  return env.sqlite.prepare(`select * from "user" where "email" = ?`).all(email) as { id: string; name: string; emailVerified: number }[];
}

function googleAccounts(env: Env) {
  return env.sqlite.prepare(`select "userId", "accountId" from "account" where "providerId" = 'google'`).all() as { userId: string; accountId: string }[];
}

function auditRows(env: Env, where: string) {
  return env.sqlite.prepare(`select * from "auditLog" where ${where} order by "seq"`).all() as { action: string; userId: string | null; detail: string | null }[];
}

describe("Continue with Google", () => {
  it("is off without the secrets: no button, and its routes answer 404", async () => {
    const env = await setup();
    const browser = new Browser(env);
    const page = await (await browser.fetch("/login")).text();
    expect(page).not.toContain("Continue with Google");
    expect(page).not.toContain("/login/google");
    expect((await browser.post("/login/google", {})).status).toBe(404);
    expect((await browser.fetch("/login/google/callback?state=x&code=y")).status).toBe(404);
  });

  it("creates the account and its personal workspace, and carries next through the round trip", async () => {
    const { env, google } = await googleEnv();
    const browser = new Browser(env);
    const page = await (await browser.fetch(`/login?next=${encodeURIComponent("/install?app=notes")}`)).text();
    expect(page).toContain('<form method="post" action="/login/google"><input type="hidden" name="next" value="/install?app=notes"><button type="submit">Continue with Google</button></form>');

    const to = await startGoogle(browser, { next: "/install?app=notes" });
    const q = new URL(to).searchParams;
    expect(Object.fromEntries(q)).toMatchObject({
      client_id: CLIENT.clientId,
      redirect_uri: `${ISSUER}/login/google/callback`,
      response_type: "code",
      scope: "openid email",
      code_challenge_method: "S256",
      prompt: "select_account",
    });
    expect(q.get("state")).toMatch(/^[A-Za-z0-9]{32}$/);
    expect(q.get("nonce")).toMatch(/^[A-Za-z0-9]{32}$/);
    // Where to come back to never travels through Google.
    expect(to).not.toContain("install");

    const back = await callback(browser, to, google.code(to, { sub: "g-111", email: "Ada@Example.com" }));
    expect(back.status).toBe(303);
    expect(location(back)).toBe(`${ISSUER}/welcome?next=${encodeURIComponent("/install?app=notes")}`);
    // The verifier sent to Google is the one behind the challenge.
    const verifier = google.exchanged[0]!.get("code_verifier")!;
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(q.get("code_challenge"));
    expect(google.exchanged[0]!.get("redirect_uri")).toBe(`${ISSUER}/login/google/callback`);

    const [ada] = users(env, "ada@example.com");
    expect(ada).toMatchObject({ name: "", emailVerified: 1 });
    expect(googleAccounts(env)).toEqual([{ userId: ada!.id, accountId: "g-111" }]);
    const named = await browser.post("/welcome", { name: "Ada", next: "/install?app=notes" });
    expect(location(named)).toBe(`${ISSUER}/install?app=notes`);
    const space = env.sqlite.prepare(`select o."name", o."metadata" from "organization" o join "member" m on m."organizationId" = o."id" where m."userId" = ?`).all(ada!.id) as { name: string; metadata: string }[];
    expect(space).toHaveLength(1);
    expect(space[0]!.name).toBe("Ada's workspace");
    expect(JSON.parse(space[0]!.metadata)).toMatchObject({ personal: true });
    expect(auditRows(env, `"action" = 'sign_in' and "userId" = '${ada!.id}'`).map((r) => JSON.parse(r.detail!))).toEqual([{ method: "google" }]);
    // Signed in: the account page opens.
    expect((await browser.fetch("/")).status).toBe(200);
  });

  it("signs in to the account that already has the address, and links it", async () => {
    const { env, google } = await googleEnv();
    await signInWithCode(env, new Browser(env), "grace@example.com", { name: "Grace" });
    const [grace] = users(env, "grace@example.com");
    const browser = new Browser(env);
    const to = await startGoogle(browser);
    const back = await callback(browser, to, google.code(to, { sub: "g-222", email: "grace@example.com" }));
    expect(location(back)).toBe(`${ISSUER}/`);
    expect(users(env, "grace@example.com")).toHaveLength(1);
    expect(googleAccounts(env)).toEqual([{ userId: grace!.id, accountId: "g-222" }]);
    // Next time the link finds the account, and nothing is linked twice.
    const again = new Browser(env);
    const to2 = await startGoogle(again);
    expect(location(await callback(again, to2, google.code(to2, { sub: "g-222", email: "grace@example.com" })))).toBe(`${ISSUER}/`);
    expect(googleAccounts(env)).toHaveLength(1);
  });

  it("takes an unverified account over the way a code does: its unproven password goes", async () => {
    const { env, google } = await googleEnv();
    const squatter = await person(env, "linus@example.com", { verified: false });
    const browser = new Browser(env);
    const to = await startGoogle(browser);
    expect((await callback(browser, to, google.code(to, { sub: "g-333", email: "linus@example.com" }))).status).toBe(303);
    const [linus] = users(env, "linus@example.com");
    expect(linus!.id).toBe(squatter.id);
    expect(linus!.emailVerified).toBe(1);
    expect((await squatter.browser.fetch("/")).status).toBe(302);
    expect((await new Browser(env).post("/login/password", { email: "linus@example.com", password: "correct horse battery" })).status).toBe(401);
  });

  it("refuses an address Google has not verified, and creates nothing", async () => {
    const { env, google } = await googleEnv();
    const browser = new Browser(env);
    const to = await startGoogle(browser);
    const back = await callback(browser, to, google.code(to, { sub: "g-444", email: "eve@example.com", email_verified: false }));
    expect(back.status).toBe(400);
    expect(await back.text()).toContain("Google hasn&#39;t verified that email. Continue with email instead.");
    expect(users(env, "eve@example.com")).toEqual([]);
    expect(googleAccounts(env)).toEqual([]);
    expect(auditRows(env, `"action" = 'sign_in.failed'`).map((r) => JSON.parse(r.detail!))).toEqual([{ kind: "google", reason: "email_unverified" }]);
  });

  it("refuses a state that is not this browser's, or no state cookie at all", async () => {
    const { env, google } = await googleEnv();
    const browser = new Browser(env);
    const to = await startGoogle(browser);
    const code = google.code(to, { sub: "g-555", email: "mallory@example.com" });
    const wrong = await callback(browser, to, code, "A".repeat(32));
    expect(wrong.status).toBe(400);
    expect(await wrong.text()).toContain("That took too long. Start again.");
    // Someone else's callback URL, opened in a browser that never started: no cookie.
    const other = await callback(new Browser(env), to, code);
    expect(other.status).toBe(400);
    expect(google.exchanged).toHaveLength(0);
    expect(users(env, "mallory@example.com")).toEqual([]);
    expect(auditRows(env, `"action" = 'sign_in.failed'`).map((r) => JSON.parse(r.detail!).reason)).toEqual(["state", "state"]);
  });

  it("refuses an ID token for another nonce, or not signed by Google", async () => {
    const { env, google } = await googleEnv();
    const browser = new Browser(env);
    const to = await startGoogle(browser);
    const bad = await callback(browser, to, google.code(to, { sub: "g-666", email: "nonce@example.com", nonce: "not-the-one-we-sent" }));
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain("Google sign-in didn&#39;t work. Try again.");
    const to2 = await startGoogle(browser);
    const forged = await callback(browser, to2, google.code(to2, { sub: "g-666", email: "nonce@example.com" }, { signer: "stranger" }));
    expect(forged.status).toBe(400);
    const to3 = await startGoogle(browser);
    const otherAudience = await callback(browser, to3, google.code(to3, { sub: "g-666", email: "nonce@example.com", aud: "someone-else" }));
    expect(otherAudience.status).toBe(400);
    expect(users(env, "nonce@example.com")).toEqual([]);
    expect(auditRows(env, `"action" = 'sign_in.failed'`).map((r) => JSON.parse(r.detail!).reason)).toEqual(["nonce", "id_token", "id_token"]);
    // Google's keys were fetched once and kept.
    expect(google.jwksFetches()).toBe(1);
  });

  it("refuses a replayed callback: the round trip is single use", async () => {
    const { env, google } = await googleEnv();
    const browser = new Browser(env);
    const to = await startGoogle(browser);
    const cookie = browser.cookieHeader();
    const code = google.code(to, { sub: "g-777", email: "replay@example.com" });
    expect((await callback(browser, to, code)).status).toBe(303);
    // The same callback, with the state cookie the browser had: nothing left to finish.
    const replay = await env.app.request(`${ISSUER}/login/google/callback?${new URLSearchParams({ state: new URL(to).searchParams.get("state")!, code })}`, {
      headers: { cookie },
    });
    expect(replay.status).toBe(400);
    expect(await replay.text()).toContain("That took too long. Start again.");
    expect(google.exchanged).toHaveLength(1);
  });

  it("asks for the second step when two-step verification is on, with no session before it", async () => {
    const { env, google } = await googleEnv();
    await signInWithCode(env, new Browser(env), "tess@example.com", { name: "Tess" });
    env.sqlite.prepare(`update "user" set "twoFactorEnabled" = 1 where "email" = ?`).run("tess@example.com");
    const browser = new Browser(env);
    const to = await startGoogle(browser);
    const back = await callback(browser, to, google.code(to, { sub: "g-888", email: "tess@example.com" }));
    expect(back.status).toBe(200);
    expect(await back.text()).toContain("Two-step verification");
    expect(browser.cookieHeader()).toMatch(/two_factor=/);
    expect(browser.cookieHeader()).not.toMatch(/session_token=/);
    expect((await browser.fetch("/")).status).toBe(302);
  });

  it("limits how often a network address can start", async () => {
    const { env } = await googleEnv();
    const browser = new Browser(env);
    for (let i = 0; i < 30; i++) expect((await browser.post("/login/google", {})).status).toBe(303);
    expect((await browser.post("/login/google", {})).status).toBe(429);
  });

  it("only starts from this site's own pages", async () => {
    const { env } = await googleEnv();
    const res = await env.app.request(`${ISSUER}/login/google`, {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/x-www-form-urlencoded" },
      body: "",
    });
    expect(res.status).toBe(403);
  });

  it("leaves the email path as it was", async () => {
    const { env } = await googleEnv();
    const browser = new Browser(env);
    expect((await browser.post("/login", { email: "plain@example.com" })).status).toBe(200);
    expect(lastCode(env, "plain@example.com")).toMatch(/^\d{6}$/);
  });
});
