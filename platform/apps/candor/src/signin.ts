import { hasScope, type Scope } from "@admetos/contracts";
import { authorizeUrl, pkcePair } from "@admetos/sdk/auth";
import { createLogger, errorFields } from "@admetos/sdk/trace";
import { jwtVerify, type JWTVerifyGetKey } from "jose";
import type { Principal, TokenVerifier } from "./auth.js";
import { b64url, hmacHex, randomBytes, sha256Hex, signToken, timingSafeEqual, verifyToken } from "./core/crypto.js";
import { esc, postOriginAllowed } from "./http.js";
import { CANDOR_APP } from "./ids.js";
import { admit, endSession, MEMBER_SESSION_MS, memberSession, signIn, type MemberSession } from "./members.js";
import { htmlPage, seeOther } from "./shell.js";

const log = createLogger("candor");

/**
 * A member's browser sign-in to Candor with Admetos Accounts (ADR 0078 decision 15; specs/candor.md "Member
 * sign-in and pages"), the relying party's half of OIDC as `apps/web/worker/oidc.ts` does it for the Admetos app:
 *
 * - `GET /auth/login`: the authorization code flow with PKCE (S256), a fresh `state` and `nonce`, and
 *   `resource` = Candor's audience, so the access token Accounts returns is a person token at
 *   `urn:admetos:app:candor`. The verifier, state, nonce and where to go after are in a short-lived
 *   `__Host-` cookie, signed with Candor's HMAC key (it holds no token).
 * - `GET /auth/callback`: the state must match the cookie's; the code is exchanged as a confidential client
 *   (client_secret_basic); the ID token is verified against the issuer's keys (issuer, audience = the client
 *   id, the nonce); the access token is verified by the same SDK verifier every `/v1` call uses and must name
 *   the same person and workspace; Candor's own records then admit it (`admit`: retired keys, ended workspaces,
 *   removed or erased people) and `signIn` records the session. The browser gets a random session value in a
 *   `__Host-candor` cookie (`Secure; HttpOnly; SameSite=Lax`, 12 hours); Candor keeps only its SHA-256.
 *   No token is kept anywhere: the session acts with the scopes and key its sign-in verified, and the role
 *   Candor holds now, which lifecycle events keep current.
 * - `POST /auth/logout`: ends the session (same-origin form with the session's CSRF token), then answers with a
 *   same-origin page that sends the browser on (a `Refresh` and a link) to Accounts' end-session endpoint: a 303 there
 *   would be blocked by the form page's `form-action 'self'`. Back-channel logout (`/auth/backchannel-logout`) ends sessions
 *   by `sid`, the ID token's session id that `signIn` stored.
 *
 * Every state-changing form under `/app` carries a CSRF token, an HMAC of the session value under Candor's
 * key, and must come from Candor's own origin.
 */
export interface SignInConfig {
  issuer: string;
  /** Candor's OAuth client at Accounts (its ID tokens are addressed to it). */
  clientId: string;
  clientSecret: string;
  /** CANDOR_HMAC_KEY: signs the flow cookie and derives CSRF tokens. */
  key: CryptoKey;
  /** The issuer's signing keys, for ID tokens. */
  idTokenKeys: JWTVerifyGetKey & { forget?(kid: string): void };
  fetch?: typeof fetch;
}

export const SESSION_COOKIE = "__Host-candor";
export const FLOW_COOKIE = "__Host-candor-flow";
const FLOW_TTL_S = 600;
const FLOW_TYP = "candor.signin.flow";
const SESSION_MAX_AGE_S = Math.floor(MEMBER_SESSION_MS / 1000);
/** A member's sign-in to Candor itself (specs/candor.md, "Scopes"): person-only, never an installation's. */
export const SIGN_IN_SCOPES: Scope[] = ["openid", "profile", "email"];
const EXCHANGE_DEADLINE_MS = 8_000;

/** Where a sign-in may return to: Candor's member pages and object links, nothing else. */
export function returnPath(raw: string | null | undefined): string {
  if (!raw || raw.length > 512) return "/app";
  if (!/^\/(app(\/[A-Za-z0-9_.\-/]*)?|o\/[a-z_]{1,20}\/[A-Za-z0-9_]{1,40})(\?[A-Za-z0-9_=&%.\-~]*)?$/.test(raw)) return "/app";
  if (raw.includes("//") || raw.includes("..")) return "/app";
  return raw;
}

export function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

/** `__Host-`: Secure, Path=/, no Domain, so no other host can set or read it. Lax, so Accounts' redirect back and an Inbox link carry it. */
const cookie = (name: string, value: string, maxAge: number) => `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
export const clearSessionCookie = () => cookie(SESSION_COOKIE, "", 0);

export async function csrfToken(key: CryptoKey, sessionValue: string): Promise<string> {
  return hmacHex(key, `candor/member-csrf/v1\n${sessionValue}`);
}

/** A browser's session and the CSRF token its forms carry. */
export interface Member {
  session: MemberSession;
  principal: Principal;
  csrf: string;
}

const basic = (id: string, secret: string) => {
  const enc = (v: string) => encodeURIComponent(v).replace(/%20/g, "+");
  return `Basic ${btoa(`${enc(id)}:${enc(secret)}`)}`;
};

function problem(status: number, title: string, text: string): Response {
  return htmlPage(status, title, `<h1>${esc(title)}</h1><p>${esc(text)}</p><p><a href="/auth/login">Sign in again</a></p>`);
}

interface IdClaims {
  sub: string;
  sid?: string;
  nonce?: string;
  name?: string;
  email?: string;
  org?: { id?: string };
}

export function createSignIn(deps: { db: D1Database; verifier: TokenVerifier; config: SignInConfig | undefined; publicUrl: string; now: () => number }) {
  const { db, now } = deps;
  const origin = new URL(deps.publicUrl).origin;
  const redirectUri = `${origin}/auth/callback`;

  /** The member a request's session cookie names, admitted now; null without a live one. */
  async function member(req: Request): Promise<Member | null> {
    const cfg = deps.config;
    if (!cfg) return null;
    const value = readCookie(req, SESSION_COOKIE);
    if (!value || !/^[A-Za-z0-9_-]{43}$/.test(value)) return null;
    const s = await memberSession(db, await sha256Hex(value), now());
    if (!s) return null;
    const admitted = await admit(db, s.principal, now());
    if (!admitted.ok) return null;
    return { session: s, principal: admitted.principal, csrf: await csrfToken(cfg.key, value) };
  }

  /**
   * A form post from Candor's own page in this session: same origin, and the session's CSRF token. Candor's pages
   * are `Referrer-Policy: no-referrer`, under which a browser sends `Origin: null` on a form post (Fetch, "append a
   * request Origin header"); that is accepted only with `Sec-Fetch-Site: same-origin` (`postOriginAllowed`).
   */
  function formAllowed(req: Request, m: Member, form: Record<string, unknown>): boolean {
    if (!postOriginAllowed(req, [origin])) return false;
    const sent = typeof form.csrf === "string" ? form.csrf : "";
    return sent.length > 0 && timingSafeEqual(sent, m.csrf);
  }

  async function login(req: Request): Promise<Response> {
    const cfg = deps.config;
    if (!cfg) return problem(503, "Sign-in is not set up", "Candor's sign-in with Admetos Accounts is not configured yet.");
    const url = new URL(req.url);
    const { verifier, challenge } = await pkcePair();
    const state = b64url(randomBytes(32));
    const nonce = b64url(randomBytes(32));
    const flow = await signToken(cfg.key, FLOW_TYP, { v: verifier, s: state, n: nonce, r: returnPath(url.searchParams.get("return_to")) }, FLOW_TTL_S, now());
    const to = authorizeUrl({ issuer: cfg.issuer, clientId: cfg.clientId, redirectUri, scopes: SIGN_IN_SCOPES, state, nonce, codeChallenge: challenge, appId: CANDOR_APP });
    return new Response(null, { status: 302, headers: { location: to, "set-cookie": cookie(FLOW_COOKIE, flow, FLOW_TTL_S), "cache-control": "no-store" } });
  }

  async function exchange(cfg: SignInConfig, code: string, verifier: string): Promise<{ accessToken: string; idToken: string } | null> {
    const res = await (cfg.fetch ?? fetch)(`${cfg.issuer}/oauth2/token`, {
      method: "POST",
      headers: { authorization: basic(cfg.clientId, cfg.clientSecret), "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirectUri }).toString(),
      signal: AbortSignal.timeout(EXCHANGE_DEADLINE_MS),
    });
    if (!res.ok) return null;
    const body = (await res.json().catch(() => ({}))) as { access_token?: unknown; id_token?: unknown };
    return typeof body.access_token === "string" && typeof body.id_token === "string" ? { accessToken: body.access_token, idToken: body.id_token } : null;
  }

  async function callback(req: Request): Promise<Response> {
    const cfg = deps.config;
    if (!cfg) return problem(503, "Sign-in is not set up", "Candor's sign-in with Admetos Accounts is not configured yet.");
    const url = new URL(req.url);
    const clearFlow = cookie(FLOW_COOKIE, "", 0);
    const flowRaw = readCookie(req, FLOW_COOKIE);
    const flow = flowRaw ? await verifyToken<{ v: string; s: string; n: string; r: string }>(cfg.key, FLOW_TYP, flowRaw, now()) : null;
    const state = url.searchParams.get("state") ?? "";
    const expired = () => {
      const r = problem(400, "This sign-in expired", "Start again from Candor.");
      r.headers.append("set-cookie", clearFlow);
      return r;
    };
    if (!flow || !state || !timingSafeEqual(state, flow.s)) return expired();
    if (url.searchParams.get("error")) {
      const r = problem(400, "Sign-in did not finish", "Accounts did not sign you in to Candor.");
      r.headers.append("set-cookie", clearFlow);
      return r;
    }
    const code = url.searchParams.get("code");
    if (!code || code.length > 2048) return expired();

    let tokens: { accessToken: string; idToken: string } | null;
    try {
      tokens = await exchange(cfg, code, flow.v);
    } catch (err) {
      log.error("code exchange failed", { event: "candor.signin_exchange_failed", ...errorFields(err) });
      return problem(503, "Sign-in is unavailable", "Accounts could not be reached. Try again in a moment.");
    }
    if (!tokens) return expired();

    let id: IdClaims;
    let p: Principal;
    try {
      const { payload } = await jwtVerify(tokens.idToken, cfg.idTokenKeys, { issuer: cfg.issuer, audience: cfg.clientId, algorithms: ["ES256", "RS256", "EdDSA"], clockTolerance: 30 });
      id = payload as unknown as IdClaims;
      if (typeof id.sub !== "string" || !id.sub) throw new Error("the ID token names nobody");
      if (typeof id.nonce !== "string" || !timingSafeEqual(id.nonce, flow.n)) throw new Error("nonce mismatch");
      p = await deps.verifier.verify(tokens.accessToken);
      if (p.kind !== "person") throw new Error("not a person's token");
      if (p.id !== id.sub) throw new Error("the access token names another person");
      if (id.org?.id !== undefined && id.org.id !== p.org) throw new Error("the access token names another workspace");
      if (!hasScope(p.scopes, "openid")) throw new Error("the sign-in lacks openid");
    } catch (err) {
      log.warn("sign-in refused", { event: "candor.signin_refused", ...errorFields(err) });
      const r = problem(401, "Sign-in failed", "Candor could not verify this sign-in.");
      r.headers.append("set-cookie", clearFlow);
      return r;
    }

    const admitted = await admit(db, p, now());
    const refused = () => {
      const r = problem(403, "You cannot use Candor here", "This workspace or your membership does not let you into Candor.");
      r.headers.append("set-cookie", clearFlow);
      return r;
    };
    if (!admitted.ok || !admitted.principal.role) return refused();
    const value = b64url(randomBytes(32));
    const ok = await signIn(
      db,
      {
        org: p.org,
        sub: p.id,
        role: admitted.principal.role,
        name: (id.name ?? id.email ?? "").slice(0, 200) || null,
        membershipVersion: admitted.principal.membershipVersion,
        teams: admitted.principal.teams,
        sid: typeof id.sid === "string" && id.sid ? id.sid : null,
        sessionHash: await sha256Hex(value),
        scopes: p.scopes,
        kid: p.kid,
        issuedAt: p.issuedAt,
      },
      now(),
    );
    if (!ok) return refused();
    // A browser that signs in again gets a new session value; the one it held before ends now, not at its expiry.
    const previous = readCookie(req, SESSION_COOKIE);
    if (previous && /^[A-Za-z0-9_-]{43}$/.test(previous)) await endSession(db, await sha256Hex(previous));
    return seeOther(returnPath(flow.r), { "set-cookie": [cookie(SESSION_COOKIE, value, SESSION_MAX_AGE_S), clearFlow] });
  }

  async function logout(req: Request): Promise<Response> {
    const cfg = deps.config;
    const m = await member(req);
    if (m) {
      const text = await req.text();
      if (text.length > 4096) return problem(400, "Sign-out failed", "The form was too large.");
      const form = Object.fromEntries(new URLSearchParams(text));
      if (!formAllowed(req, m, form)) return problem(403, "Sign-out failed", "Sign out from Candor's own page.");
      await endSession(db, m.session.idHash);
    }
    if (!cfg) return seeOther("/", { "set-cookie": clearSessionCookie() });
    // Not a 303 to Accounts: the sign-out form's page is under `form-action 'self'`, which a browser enforces on every
    // redirect after a form submission, so a redirect to the issuer would be blocked and Accounts' session would live
    // on. This same-origin page ends the form submission; its `Refresh` (no script runs here) and its link are new
    // navigations, which `form-action` does not govern, to Accounts' end-session endpoint.
    const to = `${cfg.issuer}/oauth2/end-session?${new URLSearchParams({ client_id: cfg.clientId, post_logout_redirect_uri: `${origin}/` })}`;
    const r = htmlPage(
      200,
      "Signing out",
      `<h1>You are signed out of Candor</h1><p>Finishing at Admetos Accounts. If nothing happens, <a href="${esc(to)}">continue to Admetos Accounts</a>.</p>`,
      { headers: { refresh: `0; url=${to}` } },
    );
    r.headers.append("set-cookie", clearSessionCookie());
    return r;
  }

  return { member, formAllowed, login, callback, logout, configured: () => Boolean(deps.config) };
}

export type SignIn = ReturnType<typeof createSignIn>;
