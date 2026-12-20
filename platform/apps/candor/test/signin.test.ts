import { describe, expect, it, vi } from "vitest";
import { mockIssuer } from "@admetos/conformance";
import { ACCOUNTS_EVENT_TYPES, accountsUrn, type EventEnvelope } from "@admetos/contracts";
import { sha256Hex } from "../src/core/crypto.js";
import { MEMBER_SESSION_MS, memberRole, signIn } from "../src/members.js";
import { FLOW_COOKIE, returnPath, SESSION_COOKIE } from "../src/signin.js";
import worker from "../src/index.js";
import { testD1 } from "./d1.js";
import { browser } from "./browser-kit.js";
import { CLIENT_ID } from "./fake-accounts.js";
import { accountsEvent, ADA, BOB, erased, ORG_A, ORG_B, orgDeleted, removed, roleChanged, world } from "./harness.js";

/**
 * Members' browser sign-in with Admetos Accounts (src/signin.ts; ADR 0078 decision 15; specs/candor.md "Member
 * sign-in and pages"): the code flow with PKCE S256, state and nonce; the exchange as a confidential client; the ID token
 * and the access token both verified; Candor's own records consulted; a hashed server-side session in a
 * `__Host-` cookie; CSRF on every form; logout, back-channel logout and lifecycle events ending sessions.
 * Accounts is the fake in test/fake-accounts.ts, minting with the conformance kit's mock issuer.
 */
const ADA_ADMIN = { sub: ADA, org: ORG_A, role: "admin" as const, name: "Ada Lovelace" };

describe("GET /auth/login", () => {
  it("sends the browser to Accounts with PKCE S256, a state, a nonce and Candor's audience, and keeps the flow in a signed __Host- cookie", async () => {
    const w = await world();
    const b = browser(w);
    const r = await b.get("/auth/login?return_to=/app/reviews");
    expect(r.status).toBe(302);
    const to = new URL(r.location!);
    expect(to.origin + to.pathname).toBe(`${w.iss.issuer}/oauth2/authorize`);
    const q = to.searchParams;
    expect(q.get("response_type")).toBe("code");
    expect(q.get("client_id")).toBe(CLIENT_ID);
    expect(q.get("redirect_uri")).toBe("https://candor.sh/auth/callback");
    expect(q.get("code_challenge_method")).toBe("S256");
    expect(q.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(q.get("state")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(q.get("nonce")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(q.get("resource")).toBe("urn:admetos:app:candor");
    expect(q.get("scope")!.split(" ").sort()).toEqual(["email", "openid", "profile"]);
    const set = r.headers.getSetCookie().find((c) => c.startsWith(`${FLOW_COOKIE}=`))!;
    expect(set).toMatch(/; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=600$/);
    // The verifier never travels in the clear to Accounts: only its S256 challenge does.
    expect(r.location).not.toContain(b.jar.get(FLOW_COOKIE)!.split(".")[0]!.slice(0, 20));
    // Two sign-ins never share a state or a nonce.
    const again = new URL((await browser(w).get("/auth/login")).location!).searchParams;
    expect(again.get("state")).not.toBe(q.get("state"));
    expect(again.get("nonce")).not.toBe(q.get("nonce"));
  });

  it("says sign-in is not set up when Candor has no client, and never falls back", async () => {
    const w = await world({ noSignIn: true });
    const r = await browser(w).get("/auth/login");
    expect(r.status).toBe(503);
    expect(r.text).toContain("not set up");
    expect((await browser(w).get("/app")).status).toBe(303);
  });

  it("keeps where to return to inside Candor's pages", () => {
    expect(returnPath("/app/reviews/rev_0000000000000000000001")).toBe("/app/reviews/rev_0000000000000000000001");
    expect(returnPath("/o/review/rev_0000000000000000000001")).toBe("/o/review/rev_0000000000000000000001");
    for (const bad of ["//evil.example/app", "https://evil.example/app", "/app/../v1/me", "/\\evil.example", "/v1/me", "javascript:alert(1)", "/app//evil", null, ""]) expect(returnPath(bad), String(bad)).toBe("/app");
  });
});

describe("GET /auth/callback", () => {
  it("exchanges the code, verifies both tokens, records a hashed session and sets a __Host- session cookie", async () => {
    const w = await world();
    const b = browser(w);
    const done = await b.signIn(ADA_ADMIN, { returnTo: "/app/reviews" });
    expect(done.status).toBe(303);
    expect(done.location).toBe("/app/reviews");
    const set = done.headers.getSetCookie();
    const session = set.find((c) => c.startsWith(`${SESSION_COOKIE}=`))!;
    expect(session).toMatch(/^__Host-candor=[A-Za-z0-9_-]{43}; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=43200$/);
    expect(set.some((c) => c.startsWith(`${FLOW_COOKIE}=;`) && c.includes("Max-Age=0"))).toBe(true);
    const value = b.jar.get(SESSION_COOKIE)!;
    const rows = w.rows("SELECT org_id, id_hash, account_sub, sid, scope, kid FROM member_sessions");
    expect(rows).toEqual([{ org_id: ORG_A, id_hash: await sha256Hex(value), account_sub: ADA, sid: `sid_${ADA}`, scope: "openid profile email", kid: "conformance" }]);
    // The cookie's value is never stored, and neither is any token.
    expect(JSON.stringify(w.rows("SELECT * FROM member_sessions"))).not.toContain(value);
    expect(w.rows("SELECT role, display_name FROM members WHERE account_sub = ?", ADA)).toEqual([{ role: "admin", display_name: "Ada Lovelace" }]);
    expect(w.accounts.exchanges).toEqual([{ status: 200 }]);
    const app = await b.get("/app");
    expect(app.status).toBe(200);
    expect(app.text).toContain("Ada Lovelace");
  });

  it("refuses a state that is not the flow's, a missing flow cookie, a forged flow cookie and a replayed code", async () => {
    const w = await world();
    const b = browser(w);
    const start = await b.get("/auth/login");
    const back = new URL(w.accounts.authorize(start.location!, ADA_ADMIN));
    const flowValue = b.jar.get(FLOW_COOKIE)!;

    const wrongState = new URL(back);
    wrongState.searchParams.set("state", "x".repeat(43));
    expect((await b.get(wrongState.pathname + wrongState.search)).status).toBe(400);

    const stranger = browser(w);
    expect((await stranger.get(back.pathname + back.search)).status).toBe(400);

    const forged = browser(w);
    // A refused callback clears the flow, so the browser cannot retry it either.
    expect(b.jar.has(FLOW_COOKIE)).toBe(false);
    const [body] = flowValue.split(".");
    forged.jar.set(FLOW_COOKIE, `${body}.${"0".repeat(64)}`);
    expect((await forged.get(back.pathname + back.search)).status).toBe(400);
    expect(w.accounts.exchanges).toEqual([]);

    // The real browser, with its flow: in. Then the same code again: Accounts refuses it, so no second session.
    const b2 = browser(w);
    const s2 = await b2.get("/auth/login");
    const back2 = new URL(w.accounts.authorize(s2.location!, ADA_ADMIN));
    const flow = b2.jar.get(FLOW_COOKIE)!;
    expect((await b2.get(back2.pathname + back2.search)).status).toBe(303);
    const replay = browser(w);
    replay.jar.set(FLOW_COOKIE, flow);
    expect((await replay.get(back2.pathname + back2.search)).status).toBe(400);
    expect(w.rows("SELECT count(*) AS n FROM member_sessions")).toEqual([{ n: 1 }]);
  });

  it("refuses a flow cookie past its ten minutes", async () => {
    const w = await world();
    const b = browser(w);
    const start = await b.get("/auth/login");
    const back = new URL(w.accounts.authorize(start.location!, ADA_ADMIN));
    w.clock.offsetMs = 11 * 60_000;
    expect((await b.get(back.pathname + back.search)).status).toBe(400);
    expect(w.rows("SELECT count(*) AS n FROM member_sessions")).toEqual([{ n: 0 }]);
  });

  it("refuses when Accounts reports an error instead of a code", async () => {
    const w = await world();
    const b = browser(w);
    const start = await b.get("/auth/login");
    const state = new URL(start.location!).searchParams.get("state")!;
    const r = await b.get(`/auth/callback?error=access_denied&state=${state}`);
    expect(r.status).toBe(400);
    expect(w.rows("SELECT count(*) AS n FROM member_sessions")).toEqual([{ n: 0 }]);
  });

  const tampered: [string, Parameters<ReturnType<typeof browser>["signIn"]>[1]][] = [
    ["an ID token whose nonce is not the flow's", { tamper: { nonce: "n".repeat(43) } }],
    ["an ID token signed by a key Accounts does not publish", { tamper: { foreignKey: true } }],
    ["an ID token addressed to another client", { tamper: { idAudience: "other-app" } }],
    ["an ID token for another person", { tamper: { idSub: BOB } }],
    ["an ID token for another workspace", { tamper: { idOrg: ORG_B } }],
    ["an access token for another app's audience", { tamper: { accessAudience: "urn:admetos:app:drive" } }],
    ["an access token for another person", { tamper: { accessSub: BOB } }],
  ];
  for (const [name, opts] of tampered) {
    it(`refuses ${name}`, async () => {
      const w = await world();
      const b = browser(w);
      const r = await b.signIn(ADA_ADMIN, opts);
      expect(r.status).toBe(401);
      expect(b.jar.has(SESSION_COOKIE)).toBe(false);
      expect(w.rows("SELECT count(*) AS n FROM member_sessions")).toEqual([{ n: 0 }]);
    });
  }

  it("refuses a sign-in without openid", async () => {
    const w = await world();
    const r = await browser(w).signIn({ ...ADA_ADMIN, scope: "profile email" });
    expect(r.status).toBe(401);
  });

  it("answers 503 when Accounts cannot be reached, and makes no session", async () => {
    const w = await world();
    w.accounts.setDown(true);
    const r = await browser(w).signIn(ADA_ADMIN);
    expect(r.status).toBe(503);
    expect(w.rows("SELECT count(*) AS n FROM member_sessions")).toEqual([{ n: 0 }]);
  });

  it("lets in nobody Candor's records refuse: an erased person, a deleted workspace, a person removed on a newer footing", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    await w.subscribe(ORG_B);
    await w.deliver(erased(ORG_A, ADA));
    expect((await browser(w).signIn(ADA_ADMIN)).status).toBe(403);

    await w.deliver(orgDeleted(ORG_B));
    expect((await browser(w).signIn({ sub: BOB, org: ORG_B, role: "owner" })).status).toBe(403);

    await w.call("GET", "/v1/me", await w.personToken(BOB, "member", ORG_A, { membershipVersion: 2 }));
    await w.deliver(removed(ORG_A, BOB, 3));
    expect((await browser(w).signIn({ sub: BOB, org: ORG_A, role: "member", membershipVersion: 3 })).status).toBe(403);
    // Back on a newer footing: in.
    expect((await browser(w).signIn({ sub: BOB, org: ORG_A, role: "member", membershipVersion: 4 })).status).toBe(303);
    expect(w.rows("SELECT account_sub FROM member_sessions")).toEqual([{ account_sub: BOB }]);
  });
});

describe("a member's session", () => {
  it("is new at every sign-in, and the browser's previous one ends", async () => {
    const w = await world();
    const b = browser(w);
    await b.signIn(ADA_ADMIN);
    const first = b.jar.get(SESSION_COOKIE)!;
    await b.signIn(ADA_ADMIN);
    const second = b.jar.get(SESSION_COOKIE)!;
    expect(second).not.toBe(first);
    expect(w.rows("SELECT id_hash FROM member_sessions")).toEqual([{ id_hash: await sha256Hex(second) }]);
    const old = browser(w);
    old.jar.set(SESSION_COOKIE, first);
    expect((await old.get("/app")).status).toBe(303);
  });

  it("sends a browser without one to sign in, and back to where it was going", async () => {
    const w = await world();
    const b = browser(w);
    const r = await b.get("/app/reviews");
    expect(r.status).toBe(303);
    expect(r.location).toBe("/auth/login?return_to=%2Fapp%2Freviews");
    const done = await b.signIn(ADA_ADMIN, { returnTo: "/app/reviews" });
    expect(done.location).toBe("/app/reviews");
    expect((await b.get("/app/reviews")).status).toBe(200);
  });

  it("is refused for a malformed or unknown cookie, and is not a credential on the API", async () => {
    const w = await world();
    const b = browser(w);
    await b.signIn(ADA_ADMIN);
    const value = b.jar.get(SESSION_COOKIE)!;
    for (const bad of ["x", "A".repeat(43), `${value}x`]) {
      const other = browser(w);
      other.jar.set(SESSION_COOKIE, bad);
      expect((await other.get("/app")).status, bad).toBe(303);
    }
    // /v1 takes a bearer token only: the session cookie reaches no API route.
    const api = await b.req("GET", "/v1/me", { headers: { accept: "application/json" } });
    expect(api.status).toBe(401);
  });

  it("ends after 12 hours", async () => {
    const w = await world();
    const b = browser(w);
    await b.signIn(ADA_ADMIN);
    w.clock.offsetMs = MEMBER_SESSION_MS - 1000;
    expect((await b.get("/app")).status).toBe(200);
    w.clock.offsetMs = MEMBER_SESSION_MS + 1000;
    expect((await b.get("/app")).status).toBe(303);
  });

  it("takes the role Candor holds now: a demotion applies to a live session at once", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    const b = browser(w);
    await b.signIn({ ...ADA_ADMIN, membershipVersion: 2 });
    expect((await b.get("/app")).text).toContain("(admin)");
    await w.deliver(roleChanged(ORG_A, ADA, "member", "admin", 3));
    const page = await b.get("/app");
    expect(page.text).toContain("(member)");
    expect(page.text).not.toContain("access-review.csv");
    expect((await b.get("/app/access-review.csv")).status).toBe(403);
  });

  it("ends when Accounts removes the person or deletes the workspace", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    const b = browser(w);
    await b.signIn(ADA_ADMIN);
    await w.deliver(removed(ORG_A, ADA));
    expect((await b.get("/app")).status).toBe(303);
    expect(w.rows("SELECT count(*) AS n FROM member_sessions")).toEqual([{ n: 0 }]);

    const c = browser(w);
    await c.signIn({ sub: BOB, org: ORG_A, role: "owner" });
    await w.deliver(orgDeleted(ORG_A));
    expect((await c.get("/app")).status).toBe(303);
  });

  it("ends by back-channel logout, by the sid its ID token named", async () => {
    const w = await world();
    const ada = browser(w);
    const bob = browser(w);
    await ada.signIn(ADA_ADMIN);
    await bob.signIn({ sub: BOB, org: ORG_A, role: "member" });
    // Accounts addresses the token to Candor's OAuth client id (backchannel.ts `aud: row.clientId`), not the manifest id.
    expect(CLIENT_ID).not.toBe("candor");
    const token = await w.iss.logoutToken({ audience: CLIENT_ID, sid: `sid_${ADA}`, sub: ADA });
    const r = await w.app.request("https://candor.sh/auth/backchannel-logout", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `logout_token=${encodeURIComponent(token)}` });
    expect(r.status).toBe(200);
    expect((await ada.get("/app")).status).toBe(303);
    expect((await bob.get("/app")).status).toBe(200);
  });

  it("refuses a logout token addressed to the manifest id or another client", async () => {
    const w = await world();
    const ada = browser(w);
    await ada.signIn(ADA_ADMIN);
    const post = (token: string) => w.app.request("https://candor.sh/auth/backchannel-logout", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `logout_token=${encodeURIComponent(token)}` });
    expect((await post(await w.iss.logoutToken({ audience: "candor", sid: `sid_${ADA}`, sub: ADA }))).status).toBe(400);
    expect((await post(await w.iss.logoutToken({ audience: "another-client", sid: `sid_${ADA}`, sub: ADA }))).status).toBe(400);
    expect((await ada.get("/app")).status).toBe(200);
  });

  it("ends when the key that signed its sign-in is retired", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    const b = browser(w);
    await b.signIn(ADA_ADMIN);
    expect((await b.get("/app")).status).toBe(200);
    const retired = { ...accountsEvent(ACCOUNTS_EVENT_TYPES.signingKeyRetired, ORG_A, accountsUrn("signing_key", "conformance"), {}), data: { kid: "conformance" } } as EventEnvelope;
    expect((await w.deliver(retired)).status).toBe(200);
    expect((await b.get("/app")).status).toBe(303);
  });
});

describe("POST /auth/logout", () => {
  it("needs the session's CSRF token from Candor's own page, then ends the session and goes to Accounts' end-session", async () => {
    const w = await world();
    const b = browser(w);
    await b.signIn(ADA_ADMIN);
    expect(b.csrf).toMatch(/^[0-9a-f]{64}$/);
    expect((await b.post("/auth/logout", { csrf: "0".repeat(64) })).status).toBe(403);
    expect((await b.post("/auth/logout", {}, { origin: "https://evil.example" })).status).toBe(403);
    expect((await b.get("/app")).status).toBe(200);

    const out = await b.post("/auth/logout");
    // Not a redirect: the form's page is under `form-action 'self'`, which a browser enforces on redirects after a
    // form post, so a 303 to the issuer would be blocked. A same-origin page sends the browser on instead.
    expect(out.status).toBe(200);
    expect(out.location).toBeNull();
    const refresh = /^0; url=(.+)$/.exec(out.headers.get("refresh") ?? "");
    expect(refresh).not.toBeNull();
    const to = new URL(refresh![1]!);
    expect(out.text).toContain(`href="${to.href.replace(/&/g, "&#38;")}"`);
    expect(out.headers.get("content-security-policy")).toContain("form-action 'self'");
    expect(to.origin + to.pathname).toBe(`${w.iss.issuer}/oauth2/end-session`);
    expect(to.searchParams.get("client_id")).toBe(CLIENT_ID);
    expect(to.searchParams.get("post_logout_redirect_uri")).toBe("https://candor.sh/");
    expect(out.headers.getSetCookie().some((c) => c.startsWith(`${SESSION_COOKIE}=;`) && c.includes("Max-Age=0"))).toBe(true);
    expect(w.rows("SELECT count(*) AS n FROM member_sessions")).toEqual([{ n: 0 }]);
    expect((await b.get("/app")).status).toBe(303);
  });

  it("a CSRF token of one session is no good in another", async () => {
    const w = await world();
    const ada = browser(w);
    const bob = browser(w);
    await ada.signIn(ADA_ADMIN);
    await bob.signIn({ sub: BOB, org: ORG_A, role: "admin" });
    expect(ada.csrf).not.toBe(bob.csrf);
    expect((await ada.post("/auth/logout", { csrf: bob.csrf })).status).toBe(403);
    expect(w.rows("SELECT count(*) AS n FROM member_sessions")).toEqual([{ n: 2 }]);
  });
});

describe("forms from Candor's own pages", () => {
  it("are taken with `Origin: null`, which a browser sends from a no-referrer page, only when `Sec-Fetch-Site` is same-origin", async () => {
    const w = await world();
    const b = browser(w);
    await b.signIn({ sub: ADA, org: ORG_A, role: "owner", name: "Ada Lovelace" });
    const settings = await b.get("/app/settings");
    expect(settings.text).toContain('<meta name="referrer" content="no-referrer">');
    for (const headers of [{}, { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }, { "sec-fetch-site": "none" }] as Record<string, string>[]) {
      expect((await b.post("/app/settings", { slug: "acme" }, { origin: "null", headers })).status, JSON.stringify(headers)).toBe(403);
    }
    expect(w.rows("SELECT count(*) AS n FROM org_settings WHERE slug IS NOT NULL")).toEqual([{ n: 0 }]);
    // The CSRF token is still required.
    expect((await b.post("/app/settings", { slug: "acme", csrf: "0".repeat(64) }, { origin: "null", headers: { "sec-fetch-site": "same-origin" } })).status).toBe(403);
    expect((await b.post("/app/settings", { slug: "acme" }, { origin: "null", headers: { "sec-fetch-site": "same-origin" } })).status).toBe(303);
    expect(w.rows("SELECT count(*) AS n FROM org_settings WHERE slug = 'acme'")).toEqual([{ n: 1 }]);
    await b.get("/app");
    const out = await b.post("/auth/logout", {}, { origin: "null", headers: { "sec-fetch-site": "same-origin" } });
    expect(out.status).toBe(200);
    expect(w.rows("SELECT count(*) AS n FROM member_sessions")).toEqual([{ n: 0 }]);
  });
});

describe("signIn after admit", () => {
  it("a removal applied between admit and signIn stands: no session, no role, the version never goes back", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    expect(await signIn(w.d1, { org: ORG_A, sub: ADA, role: "admin", name: "Ada", membershipVersion: 1, sid: "s1", sessionHash: "h1" }, w.now())).toBe(true);
    // The callback admitted a version-1 token; Accounts' removal (version 2) lands before signIn runs.
    expect((await w.deliver(removed(ORG_A, ADA, 2))).status).toBe(200);
    expect(await signIn(w.d1, { org: ORG_A, sub: ADA, role: "admin", name: "Ada", membershipVersion: 1, sid: "s2", sessionHash: "h2" }, w.now())).toBe(false);
    expect(w.rows("SELECT role, membership_version, removed_at IS NOT NULL AS removed FROM members WHERE account_sub = ?", ADA)).toEqual([{ role: null, membership_version: 2, removed: 1 }]);
    expect(w.rows("SELECT count(*) AS n FROM member_sessions")).toEqual([{ n: 0 }]);
    // A token without a version, issued no later than the removal, does not bring them back either.
    expect(await signIn(w.d1, { org: ORG_A, sub: ADA, role: "admin", name: "Ada", sid: "s3", sessionHash: "h3", issuedAt: Math.floor(w.now() / 1000) - 60 }, w.now())).toBe(false);
    expect(await memberRole(w.d1, ORG_A, ADA)).toBeNull();
    // A footing newer than the removal is a new membership.
    expect(await signIn(w.d1, { org: ORG_A, sub: ADA, role: "member", name: "Ada", membershipVersion: 3, sid: "s4", sessionHash: "h4" }, w.now())).toBe(true);
    expect(w.rows("SELECT role, membership_version, removed_at FROM members WHERE account_sub = ?", ADA)).toEqual([{ role: "member", membership_version: 3, removed_at: null }]);
  });

  it("a demotion applied between admit and signIn stands, and a stale token's version does not overwrite it", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    expect(await signIn(w.d1, { org: ORG_A, sub: BOB, role: "admin", name: "Bob", membershipVersion: 1, sid: "s1", sessionHash: "h1" }, w.now())).toBe(true);
    expect((await w.deliver(roleChanged(ORG_A, BOB, "member", "admin", 2))).status).toBe(200);
    expect(await signIn(w.d1, { org: ORG_A, sub: BOB, role: "admin", name: "Bob B", membershipVersion: 1, sid: "s2", sessionHash: "h2" }, w.now())).toBe(true);
    expect(w.rows("SELECT role, membership_version, display_name FROM members WHERE account_sub = ?", BOB)).toEqual([{ role: "member", membership_version: 2, display_name: "Bob B" }]);
    // Another stale token still acts with the role Candor applied.
    expect((await w.call("GET", "/v1/me", await w.personToken(BOB, "admin", ORG_A, { membershipVersion: 1 }))).body.role).toBe("member");
  });
});

describe("GET /", () => {
  it("offers sign-in, and sends a signed-in browser to its pages", async () => {
    const w = await world();
    const b = browser(w);
    const home = await b.get("/");
    expect(home.status).toBe(200);
    expect(home.text).toContain('href="/auth/login"');
    await b.signIn(ADA_ADMIN);
    expect((await b.get("/")).location).toBe("/app");
  });
});

describe("the Worker's wiring of back-channel logout", () => {
  it("verifies logout tokens against CANDOR_CLIENT_ID, the client id sign-in uses, not the manifest id", async () => {
    const iss = await mockIssuer();
    const { d1 } = testD1();
    vi.stubGlobal("fetch", iss.jwksFetch);
    try {
      const env = { DB: d1, ISSUER: iss.issuer, CANDOR_CLIENT_ID: "oc_7GkQ2pZr9XwL4mNb", CANDOR_CLIENT_SECRET: "s3cret", CANDOR_HMAC_KEY: "A".repeat(43) } as unknown as Parameters<typeof worker.fetch>[1];
      const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
      const post = async (aud: string) =>
        (
          await worker.fetch(
            new Request("https://candor.sh/auth/backchannel-logout", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": "203.0.113.7" }, body: `logout_token=${encodeURIComponent(await iss.logoutToken({ audience: aud, sid: "sid_x", sub: ADA }))}` }) as Parameters<typeof worker.fetch>[0],
            env,
            ctx,
          )
        ).status;
      expect(await post("oc_7GkQ2pZr9XwL4mNb")).toBe(200);
      expect(await post("candor")).toBe(400);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
