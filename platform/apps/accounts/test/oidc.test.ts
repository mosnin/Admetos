import { describe, expect, it } from "vitest";
import { createLocalJWKSet, decodeProtectedHeader, jwtVerify, type JSONWebKeySet } from "jose";
import { AccessTokenClaims, IdTokenClaims, POLICY_SCOPE, SCOPES, SPECIALISTS_SCOPE } from "@admetos/contracts";
import { ALL_SCOPES } from "../src/auth.js";
import { guardedLogoutDelivery } from "../src/backchannel.js";
import { ManifestRejected, registerAppFromManifest } from "../src/clients.js";
import {
  Browser,
  ISSUER,
  appAudience,
  consent,
  exchange,
  follow,
  location,
  manifest,
  operatorBrowser,
  queryOf,
  register,
  setup,
  signInWithCode,
  signUpThroughPages,
  startAuthorize,
  tokenRequest,
  verifier,
} from "./helpers.js";

async function fullFlow() {
  const env = await setup();
  const app = await register(env, manifest());
  const browser = new Browser(env);
  const pending = await startAuthorize(app, { scopes: ["openid", "profile", "email", "offline_access", "org:read"] });
  const consentStep = await signUpThroughPages(env, browser, pending, { email: "ada@example.com", org: "acme" });
  expect(new URL(consentStep.url).pathname).toBe("/consent");
  const html = await consentStep.res.text();
  expect(html).toContain("Sign in with Admetos");
  expect(html).toContain("Notes");
  expect(html).toContain(SCOPES["email"]);
  expect(html).toContain(SCOPES["org:read"].replace("'", "&#39;"));
  const callback = new URL(await consent(browser, consentStep.url));
  expect(callback.origin + callback.pathname).toBe("https://notes.example.com/callback");
  expect(callback.searchParams.get("state")).toBe(pending.state);
  expect(callback.searchParams.get("iss")).toBe(ISSUER);
  const code = callback.searchParams.get("code")!;
  const tokens = await exchange(env, app, code, pending.verifier);
  return { env, app, browser, pending, code, tokens };
}

describe("discovery", () => {
  it("serves the OpenID configuration", async () => {
    const { app } = await setup();
    const res = await app.request(`${ISSUER}/.well-known/openid-configuration`);
    expect(res.status).toBe(200);
    const doc = (await res.json()) as Record<string, unknown>;
    expect(doc.issuer).toBe(ISSUER);
    expect(doc.authorization_endpoint).toBe(`${ISSUER}/oauth2/authorize`);
    expect(doc.token_endpoint).toBe(`${ISSUER}/oauth2/token`);
    expect(doc.jwks_uri).toBe(`${ISSUER}/.well-known/jwks.json`);
    expect([...(doc.scopes_supported as string[])].sort()).toEqual([...ALL_SCOPES, POLICY_SCOPE, SPECIALISTS_SCOPE].sort());
    expect(doc.code_challenge_methods_supported).toEqual(["S256"]);
    expect(doc.backchannel_logout_supported).toBe(true);
    expect(doc.backchannel_logout_session_supported).toBe(true);
  });

  it("serves the JWKS", async () => {
    const { app } = await setup();
    const res = await app.request(`${ISSUER}/.well-known/jwks.json`);
    expect(res.status).toBe(200);
    const { keys } = (await res.json()) as { keys: Record<string, unknown>[] };
    expect(keys.length).toBeGreaterThan(0);
    expect(keys[0]).toMatchObject({ kty: "EC", crv: "P-256" });
    expect(keys[0]).not.toHaveProperty("d");
  });

  it("answers health checks", async () => {
    const { app } = await setup();
    expect(await (await app.request(`${ISSUER}/healthz`)).text()).toBe("ok");
  });
});

describe("authorization code + PKCE", () => {
  it("issues an access token the SDK verifies, carrying the org claim", async () => {
    const { env, app, tokens } = await fullFlow();
    expect(tokens.status).toBe(200);
    const accessToken = tokens.json.access_token as string;
    const claims = await (await verifier(env, appAudience("notes"))).verifyAccessToken(accessToken, ["org:read"]);
    expect(AccessTokenClaims.parse(claims)).toEqual(claims);
    expect(claims.org).toMatchObject({ slug: "acme", name: "acme", role: "owner" });
    expect(claims.org.id).toMatch(/^org_/);
    // Creating the workspace made the owner's membership, version 1.
    expect(claims.org.membershipVersion).toBe(1);
    expect(claims.sub).toMatch(/^usr_/);
    expect(claims.client_id).toBe(app.clientId);
    expect(claims.sid).toBeTruthy();
    expect(claims.scope.split(" ").sort()).toEqual(["email", "offline_access", "openid", "org:read", "profile"]);
    expect(tokens.json.id_token).toBeTruthy();
    expect(tokens.json.refresh_token).toBeTruthy();
  });

  it("signs the ID token with ES256 and echoes the authorize request's nonce", async () => {
    const { env, app, pending, tokens } = await fullFlow();
    const idToken = tokens.json.id_token as string;
    expect(decodeProtectedHeader(idToken).alg).toBe("ES256");
    expect(decodeProtectedHeader(tokens.json.access_token as string).alg).toBe("ES256");
    const jwks = (await (await env.app.request(`${ISSUER}/.well-known/jwks.json`)).json()) as JSONWebKeySet;
    const { payload } = await jwtVerify(idToken, createLocalJWKSet(jwks), { issuer: ISSUER, audience: app.clientId });
    const claims = IdTokenClaims.parse(payload);
    expect(claims.nonce).toBe(pending.nonce);
    expect(claims.email).toBe("ada@example.com");
    expect(claims.email_verified).toBe(true);
  });

  it("rotates refresh tokens and refuses the old one", async () => {
    const { env, app, tokens } = await fullFlow();
    const first = tokens.json.refresh_token as string;
    const refreshed = await tokenRequest(env, app, new URLSearchParams({ grant_type: "refresh_token", refresh_token: first }));
    expect(refreshed.status).toBe(200);
    expect(refreshed.json.refresh_token).not.toBe(first);
    const claims = await (await verifier(env, appAudience("notes"))).verifyAccessToken(refreshed.json.access_token as string);
    expect(claims.org.slug).toBe("acme");
    const replay = await tokenRequest(env, app, new URLSearchParams({ grant_type: "refresh_token", refresh_token: first }));
    expect(replay.status).toBe(400);
  });

  it("remembers consent per org and skips the pages next time", async () => {
    const { env, app, browser } = await fullFlow();
    const again = await startAuthorize(app, { scopes: ["openid", "profile", "email", "offline_access", "org:read"] });
    const done = await follow(browser, again.url);
    const code = new URL(done.url).searchParams.get("code");
    expect(code).toBeTruthy();
    expect((await exchange(env, app, code!, again.verifier)).status).toBe(200);
  });

  it("rejects a token request without the PKCE verifier", async () => {
    const { env, app, browser } = await fullFlow();
    const again = await startAuthorize(app, { scopes: ["openid", "profile", "email", "offline_access", "org:read"] });
    const code = new URL((await follow(browser, again.url)).url).searchParams.get("code")!;
    const res = await exchange(env, app, code, undefined);
    expect(res.status).toBe(400);
    expect(res.json.access_token).toBeUndefined();
  });

  it("rejects a token request with the wrong PKCE verifier", async () => {
    const { env, app, browser } = await fullFlow();
    const again = await startAuthorize(app, { scopes: ["openid", "profile", "email", "offline_access", "org:read"] });
    const code = new URL((await follow(browser, again.url)).url).searchParams.get("code")!;
    const res = await exchange(env, app, code, "x".repeat(43));
    expect(res.status).toBe(400);
    expect(res.json.error).toBe("invalid_grant");
  });

  it("refuses an authorization request without a code challenge", async () => {
    const env = await setup();
    const app = await register(env, manifest());
    const pending = await startAuthorize(app);
    const url = new URL(pending.url);
    url.searchParams.delete("code_challenge");
    url.searchParams.delete("code_challenge_method");
    const end = new URL((await follow(new Browser(env), url.toString())).url);
    expect(end.origin).toBe("https://notes.example.com");
    expect(end.searchParams.get("error")).toBe("invalid_request");
    expect(end.searchParams.get("code")).toBeNull();
  });

  it("refuses a redirect URI that is not registered, without redirecting to it", async () => {
    const env = await setup();
    const app = await register(env, manifest());
    for (const redirectUri of ["https://evil.example.net/callback", "https://notes.example.com/callback/extra", "https://notes.example.com/callback?x=1"]) {
      const pending = await startAuthorize(app, { redirectUri });
      const end = await follow(new Browser(env), pending.url);
      expect(end.url.startsWith(ISSUER)).toBe(true);
      expect(new URL(end.url).searchParams.get("error")).toBe("invalid_redirect");
    }
  });

  it("refuses scopes outside the vocabulary or the manifest", async () => {
    const env = await setup();
    const app = await register(env, manifest());
    for (const scopes of [["openid", "superuser"], ["openid", "wallet:charge"]]) {
      const pending = await startAuthorize(app, { scopes });
      const end = new URL((await follow(new Browser(env), pending.url)).url);
      expect(end.origin).toBe("https://notes.example.com");
      expect(end.searchParams.get("error")).toBe("invalid_scope");
      expect(end.searchParams.get("code")).toBeNull();
    }
  });

  it("returns access_denied when consent is refused", async () => {
    const env = await setup();
    const app = await register(env, manifest());
    const browser = new Browser(env);
    const pending = await startAuthorize(app);
    const step = await signUpThroughPages(env, browser, pending, { email: "bo@example.com", org: "bo-co" });
    const callback = new URL(await consent(browser, step.url, false));
    expect(callback.searchParams.get("error")).toBe("access_denied");
    expect(callback.searchParams.get("code")).toBeNull();
  });

  it("lets a first-party app skip the consent screen", async () => {
    const env = await setup();
    const app = await register(env, manifest({ id: "operate", firstParty: true }));
    const browser = new Browser(env);
    const pending = await startAuthorize(app);
    const end = await signUpThroughPages(env, browser, pending, { email: "cy@example.com", org: "cy-co" });
    expect(new URL(end.url).origin).toBe("https://operate.example.com");
    const code = new URL(end.url).searchParams.get("code")!;
    const tokens = await exchange(env, app, code, pending.verifier);
    const claims = await (await verifier(env, appAudience("operate"))).verifyAccessToken(tokens.json.access_token as string);
    expect(claims.org.slug).toBe("cy-co");
  });

  it("selects the org named by org_hint", async () => {
    const { env, app, browser } = await fullFlow();
    // A second org; creating it makes it active, so hint back to the first.
    await env.auth.api.createOrganization({ headers: new Headers({ cookie: browser.cookieHeader() }), body: { name: "Beta", slug: "beta" } });
    const pending = await startAuthorize(app, { scopes: ["openid", "org:read"], orgHint: "acme" });
    const end = new URL((await follow(browser, pending.url)).url);
    const tokens = await exchange(env, app, end.searchParams.get("code")!, pending.verifier);
    const claims = await (await verifier(env, appAudience("notes"))).verifyAccessToken(tokens.json.access_token as string);
    expect(claims.org.slug).toBe("acme");
  });

  it("moves to another workspace in the same session with prompt=select_account", async () => {
    const { env, app, browser, tokens } = await fullFlow();
    const notes = await verifier(env, appAudience("notes"));
    expect((await notes.verifyAccessToken(tokens.json.access_token as string)).org.slug).toBe("acme");
    // The app's workspace switcher: the same session, asked to choose again.
    const pending = await startAuthorize(app, { scopes: ["openid", "org:read"] });
    const url = new URL(pending.url);
    url.searchParams.set("prompt", "select_account");
    const choose = await follow(browser, url.toString());
    expect(new URL(choose.url).pathname).toBe("/select-org");
    const html = await choose.res.text();
    expect(html).toContain(">acme</button>");
    const personal = env.sqlite
      .prepare(`select o."id", o."slug" from "organization" o join "member" m on m."organizationId" = o."id" join "user" u on u."id" = m."userId" where u."email" = 'ada@example.com' and o."slug" like 'p-%'`)
      .get() as { id: string; slug: string };
    const picked = await browser.post("/select-org", { organizationId: personal.id, oauth_query: queryOf(choose.url) });
    // A new workspace is a new consent: consent is per (person, app, workspace).
    const step = await follow(browser, location(picked));
    expect(new URL(step.url).pathname).toBe("/consent");
    const callback = new URL(await consent(browser, step.url));
    const switched = await exchange(env, app, callback.searchParams.get("code")!, pending.verifier);
    expect((await notes.verifyAccessToken(switched.json.access_token as string)).org.slug).toBe(personal.slug);
    // Without the prompt, the session stays in the workspace it moved to.
    const again = await startAuthorize(app, { scopes: ["openid", "org:read"] });
    const end = new URL((await follow(browser, again.url)).url);
    const stayed = await exchange(env, app, end.searchParams.get("code")!, again.verifier);
    expect((await notes.verifyAccessToken(stayed.json.access_token as string)).org.slug).toBe(personal.slug);
  });

  it("does not leak another app's audience", async () => {
    const env = await setup();
    const notes = await register(env, manifest());
    await register(env, manifest({ id: "ledger" }));
    const pending = await startAuthorize(notes);
    const url = new URL(pending.url);
    url.searchParams.set("resource", appAudience("ledger"));
    const end = new URL((await follow(new Browser(env), url.toString())).url);
    expect(end.searchParams.get("error")).toBe("invalid_target");
  });
});

describe("pages", () => {
  it("shows one Fabric1 tile for a registered pipes client and keeps the pipes audience", async () => {
    const env = await setup();
    const input = manifest({ id: "pipes", firstParty: true }) as Record<string, unknown>;
    const client = await register(env, { ...input, name: "Fabric1" });
    const login = await env.app.request(`${ISSUER}/login?client_id=${client.clientId}`);
    const html = await login.text();
    expect(html).toContain("Continue to Fabric1.");
    expect(html.match(/data-app="pipes"/g)).toHaveLength(1);
    expect(html).toContain('<li data-on><span class="ac-app-mark" data-app="pipes">F</span><span class="ac-app-name">Fabric1</span>');
    expect(html).not.toContain(">Pipes<");
    const anonymous = await env.app.request(`${ISSUER}/login?client_id=pipes&app=Fabric1`);
    expect(await anonymous.text()).not.toContain("<li data-on>");
    expect(appAudience("pipes")).toBe("urn:admetos:app:pipes");
  });

  it("renders the login page", async () => {
    const { app } = await setup();
    const res = await app.request(`${ISSUER}/login`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    const html = await res.text();
    expect(html).toContain("<title>Sign in with Admetos</title>");
    expect(html).toContain("<h1>Welcome to Admetos</h1>");
    expect(html).toContain('<label for="email">Email</label>');
  });

  it("draws every sign-in page in the auth frame, with styles, fonts, images and scripts from its own origin only", async () => {
    const { app } = await setup();
    const res = await app.request(`${ISSUER}/login`);
    const csp = res.headers.get("content-security-policy")!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("style-src 'self'; font-src 'self'; img-src 'self'");
    expect(csp).toContain("script-src 'self';");
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).not.toContain("unsafe-eval");
    const html = await res.text();
    expect(html).toContain('<link rel="stylesheet" href="/assets/base.css"><link rel="stylesheet" href="/assets/console.css"><link rel="stylesheet" href="/assets/auth.css">');
    expect(html).toContain('<script src="/assets/auth.js"></script>');
    expect(html).toMatch(/<body class="ac" data-layout="auth"( data-step="\d+")?><div class="ac-shell"><div class="ac-art rounded-sheet" aria-hidden="true">/);
    expect(html).toContain('<a class="ac-brand" href="/"><img src="/brand-mark-96.png" width="28" height="28" alt="">Admetos</a>');
    // No inline style and nothing from another origin.
    expect(html).not.toMatch(/<style|style="/);
    expect(html).not.toMatch(/(src|href)="https?:/);
    expect(html).not.toMatch(/<script(?! src="\/assets\/)/);
  });

  it("refuses cross-origin form posts", async () => {
    const { app } = await setup();
    for (const path of ["/login", "/consent", "/select-org", "/logout", "/verify", "/forgot", "/reset", "/device"]) {
      const res = await app.request(`${ISSUER}${path}`, {
        method: "POST",
        headers: { origin: "https://evil.example.net", "content-type": "application/x-www-form-urlencoded" },
        body: "accept=true",
      });
      expect(res.status).toBe(403);
    }
  });

  it("shows a wrong password as an error, not a redirect", async () => {
    const env = await setup();
    await env.auth.api.signUpEmail({ body: { name: "Di", email: "di@example.com", password: "correct horse battery" } });
    const res = await new Browser(env).post("/login/password", { email: "di@example.com", password: "wrong password!" });
    expect(res.status).toBe(401);
    expect(await res.text()).toContain('role="alert"');
  });
});

describe("manifest registration", () => {
  it("refuses a manifest with problems", async () => {
    const env = await setup();
    const bad = manifest() as { events?: unknown };
    bad.events = { publishes: [{ type: "com.admetos.other.thing.created" }], subscribes: [] };
    await expect(register(env, bad)).rejects.toBeInstanceOf(ManifestRejected);
  });

  it("refuses a manifest that does not parse", async () => {
    const env = await setup();
    await expect(register(env, manifest({ scopes: ["openid", "superuser"] }))).rejects.toBeInstanceOf(ManifestRejected);
    await expect(register(env, { id: "x" })).rejects.toBeInstanceOf(ManifestRejected);
  });

  it("refuses a back-channel logout URI or MCP server on a private host", async () => {
    const env = await setup();
    const onHost = (host: string) => {
      const m = manifest() as { auth: Record<string, unknown> };
      m.auth.redirectUris = [`https://${host}/callback`];
      m.auth.postLogoutRedirectUris = [`https://${host}/`];
      m.auth.backchannelLogoutUri = `https://${host}/backchannel-logout`;
      return m;
    };
    for (const host of ["notes.internal", "localhost.example.localhost", "10.0.0.8", "[::1]"]) {
      const err = await register(env, onHost(host)).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ManifestRejected);
      expect(String((err as ManifestRejected).problems)).toMatch(/backchannelLogoutUri/);
    }
    const metadata = { ...(manifest() as object), mcp: { url: "https://169.254.169.254/mcp" } };
    const err = await register(env, metadata).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ManifestRejected);
    expect(String((err as ManifestRejected).problems)).toMatch(/mcp\.url/);
  });

  it("updates an existing app in place", async () => {
    const env = await setup();
    const first = await register(env, manifest());
    expect(first.created).toBe(true);
    expect(first.clientSecret).toBeTruthy();
    const second = await register(env, manifest({ scopes: ["openid", "email"] }));
    expect(second).toMatchObject({ created: false, clientId: first.clientId, scopes: ["openid", "email"] });
    expect(second.clientSecret).toBeUndefined();
    // profile was dropped from the manifest, so it is no longer grantable.
    const pending = await startAuthorize(second, { scopes: ["openid", "profile"] });
    expect(new URL((await follow(new Browser(env), pending.url)).url).searchParams.get("error")).toBe("invalid_scope");
  });
});

describe("back-channel logout", () => {
  it("posts a verifiable logout token to each app that got tokens in the session", async () => {
    const { env, app, browser, tokens } = await fullFlow();
    const access = await (await verifier(env, appAudience("notes"))).verifyAccessToken(tokens.json.access_token as string);
    const res = await browser.fetch("/sign-out", { method: "POST", headers: { origin: ISSUER, "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(200);
    expect(env.deliveries).toHaveLength(1);
    const [delivery] = env.deliveries;
    expect(delivery!.uri).toBe("https://notes.example.com/backchannel-logout");
    const logout = await (await verifier(env, app.clientId)).verifyLogoutToken(delivery!.token);
    expect(logout.sid).toBe(access.sid);
    expect(logout.sub).toBe(access.sub);
    expect(logout).not.toHaveProperty("nonce");
    expect(logout.events).toHaveProperty(["http://schemas.openid.net/event/backchannel-logout"]);
  });

  it("also fires from the account page's sign out", async () => {
    const { env, browser } = await fullFlow();
    expect((await browser.fetch("/")).status).toBe(200);
    const res = await browser.post("/logout", {});
    expect(res.status).toBe(303);
    expect(env.deliveries).toHaveLength(1);
    expect(location(await browser.fetch("/"))).toBe(`${ISSUER}/login`);
  });

  it("never delivers to a private address, even one a public name resolves to", async () => {
    const posted: string[] = [];
    const deliver = guardedLogoutDelivery(
      async (host) => ({ "notes.example.com": ["93.184.216.34"], "rebound.example.com": ["10.1.2.3"], "meta.example.com": ["169.254.169.254"] })[host] ?? [],
      async (url, init, address) => {
        expect(init.redirect).toBe("manual");
        posted.push(url.toString());
        expect(address).toBe("93.184.216.34");
        return new Response(null, { status: 200 });
      },
    );
    for (const uri of [
      "https://notes.example.com/logout",
      "https://rebound.example.com/logout",
      "https://meta.example.com/logout",
      "https://127.0.0.1/logout",
      "https://[fd00::1]/logout",
      "http://notes.example.com/logout",
      "https://user:pw@notes.example.com/logout",
      "https://unresolved.example.com/logout",
    ]) await deliver(uri, "token");
    expect(posted).toEqual(["https://notes.example.com/logout"]);
  });

  it("does nothing for a session that issued no tokens", async () => {
    const env = await setup();
    await register(env, manifest());
    const browser = new Browser(env);
    await signInWithCode(env, browser, "ed@example.com", { name: "Ed" });
    await browser.fetch("/sign-out", { method: "POST", headers: { origin: ISSUER, "content-type": "application/json" }, body: "{}" });
    expect(env.deliveries).toHaveLength(0);
  });
});

describe("client management", () => {
  it("has no JSON way to manage clients, even for an operator: the console does it, and audits it", async () => {
    const env = await setup();
    const app = await register(env, manifest());
    const operator = await operatorBrowser(env);
    for (const [path, body] of [
      ["/oauth2/client/rotate-secret", { client_id: app.clientId }],
      ["/oauth2/client/rotate-keys", { client_id: app.clientId }],
      ["/oauth2/update-client", { client_id: app.clientId, update: { redirect_uris: ["https://evil.example.net/cb"] } }],
      ["/oauth2/delete-client", { client_id: app.clientId }],
      ["/oauth2/create-client", { redirect_uris: ["https://evil.example.net/cb"], client_name: "Operate" }],
    ] as const) {
      const res = await operator.fetch(path, { method: "POST", headers: { origin: ISSUER, "content-type": "application/json" }, body: JSON.stringify(body) });
      expect(res.status, path).toBe(404);
    }
    // The client still works with the secret it had.
    const machine = await tokenRequest(env, app, new URLSearchParams({ grant_type: "client_credentials", scope: "openid" }));
    expect(machine.json.error).not.toBe("invalid_client");
  });
});

describe("revoking an app's access", () => {
  it("ends the app's refresh tokens, audits it, and allows no scope change outside the consent page", async () => {
    const { env, app, browser, tokens } = await fullFlow();
    const json = (path: string, body: unknown) =>
      browser.fetch(path, { method: "POST", headers: { origin: ISSUER, "content-type": "application/json" }, body: JSON.stringify(body) });
    const row = env.sqlite.prepare(`select "id", "userId", "referenceId" from "oauthConsent"`).get() as { id: string; userId: string; referenceId: string };
    expect((await json("/oauth2/update-consent", { id: row.id, update: { scopes: ["openid", "profile", "email", "offline_access", "org:read", "org:admin"] } })).status).toBe(404);

    // Someone else cannot revoke it, and nothing is recorded.
    const mallory = new Browser(env);
    await signInWithCode(env, mallory, "mallory@example.com", { name: "Mallory" });
    const refused = await mallory.fetch("/oauth2/delete-consent", { method: "POST", headers: { origin: ISSUER, "content-type": "application/json" }, body: JSON.stringify({ id: row.id }) });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(env.sqlite.prepare(`select count(*) as n from "auditLog" where "action" = 'consent.revoked'`).get()).toEqual({ n: 0 });

    expect((await json("/oauth2/delete-consent", { id: row.id })).status).toBe(200);
    const refreshed = await tokenRequest(env, app, new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokens.json.refresh_token as string }));
    expect(refreshed.status).toBe(400);
    const audit = env.sqlite.prepare(`select * from "auditLog" where "action" = 'consent.revoked'`).all() as Record<string, unknown>[];
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorType: "user", actorId: row.userId, userId: row.userId, organizationId: row.referenceId, target: app.clientId, outcome: "success" });
  });

  it("audits ending sessions, from the account page or over JSON", async () => {
    const env = await setup();
    const browser = new Browser(env);
    await signInWithCode(env, browser, "ed@example.com", { name: "Ed" });
    const elsewhere = new Browser(env);
    await signInWithCode(env, elsewhere, "ed@example.com", { name: "Ed" });
    const res = await browser.fetch("/revoke-other-sessions", { method: "POST", headers: { origin: ISSUER, "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(200);
    const rows = env.sqlite.prepare(`select "actorType", "detail" from "auditLog" where "action" = 'session.revoked'`).all() as { actorType: string; detail: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actorType).toBe("user");
    expect(JSON.parse(rows[0]!.detail)).toEqual({ which: "others" });
  });

  it("refuses client registration by a signed-in user who is not an operator", async () => {
    const env = await setup();
    const browser = new Browser(env);
    await signInWithCode(env, browser, "m@example.com", { name: "Mallory" });
    const res = await browser.fetch("/oauth2/create-client", {
      method: "POST",
      headers: { origin: ISSUER, "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: ["https://phish.example.net/cb"], client_name: "Operate" }),
    });
    expect(res.status).toBe(404);
    const asUser = new Headers({ cookie: browser.cookieHeader() });
    await expect(registerAppFromManifest(env.auth, manifest(), { headers: asUser })).rejects.toThrow();
  });
});
