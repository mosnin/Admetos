import { createRemoteJWKSet, customFetch, jwtVerify, type JWTVerifyGetKey } from "jose";

/**
 * Sign in with Google (ADR 0018, specs/sign-in.md "Continue with Google"):
 * Google as an optional OpenID Connect upstream. Authorization code with PKCE
 * S256, `state` and `nonce`; the ID token is verified here against Google's
 * keys before anything is trusted. Nothing in this file creates an account or
 * a session: it answers only "which verified address did Google vouch for".
 */

export const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
/** Google signs ID tokens with either issuer string. */
export const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
/** The account row's provider id (Better Auth's `account.providerId`). */
export const GOOGLE_PROVIDER = "google";

/** How long the round trip through Google may take, start to callback (seconds). */
export const GOOGLE_STEP_SECONDS = 600;
/** Deadline for each call to Google: the token exchange and a key fetch. */
export const GOOGLE_TIMEOUT_MS = 5000;
/** Google's keys are kept this long before they are fetched again (they rotate over days). */
const JWKS_CACHE_MS = 60 * 60 * 1000;
/** Clock skew allowed on `exp` and `iat`. */
const CLOCK_TOLERANCE_SECONDS = 60;

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  /** For tests: Google's token endpoint and keys, offline. Defaults to the global fetch. */
  fetch?: typeof fetch;
}

/** Google is on only with both secrets; otherwise the button is not drawn and the routes answer 404. */
export function googleFromEnv(env: { GOOGLE_CLIENT_ID?: string; GOOGLE_CLIENT_SECRET?: string }): GoogleConfig | undefined {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : undefined;
}

/** Where the browser goes: Google's consent, asking for the account to use every time. */
export function googleAuthorizeUrl(p: { clientId: string; redirectUri: string; state: string; nonce: string; codeChallenge: string }): string {
  const url = new URL(GOOGLE_AUTHORIZE_URL);
  url.search = new URLSearchParams({
    client_id: p.clientId,
    redirect_uri: p.redirectUri,
    response_type: "code",
    scope: "openid email",
    state: p.state,
    nonce: p.nonce,
    code_challenge: p.codeChallenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  return url.toString();
}

/** S256 code challenge for a verifier (RFC 7636). */
export async function codeChallenge(verifier: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  let s = "";
  for (const b of digest) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Why Google's answer was not accepted. Never shown as is; the audit row keeps it. */
export type GoogleRefusal = "token_exchange" | "id_token" | "nonce" | "email_unverified";

export class GoogleRefused extends Error {
  constructor(readonly reason: GoogleRefusal) {
    super(`google sign-in refused: ${reason}`);
  }
}

export interface GoogleIdentity {
  /** Google's stable account id. */
  sub: string;
  /** Lowercased; Google said it is verified. */
  email: string;
}

// One key set per fetch implementation, per isolate: keys are fetched once and reused until they expire or an unknown kid appears.
const keySets = new WeakMap<typeof fetch, JWTVerifyGetKey>();

function googleKeys(f: typeof fetch): JWTVerifyGetKey {
  let keys = keySets.get(f);
  if (!keys) {
    keys = createRemoteJWKSet(new URL(GOOGLE_JWKS_URL), {
      timeoutDuration: GOOGLE_TIMEOUT_MS,
      cacheMaxAge: JWKS_CACHE_MS,
      [customFetch]: (url, init) => f(url, init),
    });
    keySets.set(f, keys);
  }
  return keys;
}

/**
 * Trade the code for Google's ID token and verify it: signature against
 * Google's keys, issuer, audience (our client id), expiry, the nonce we sent,
 * and a verified address. Anything else is a `GoogleRefused`.
 */
export async function googleIdentity(config: GoogleConfig, p: { code: string; verifier: string; redirectUri: string; nonce: string }): Promise<GoogleIdentity> {
  const f = config.fetch ?? fetch;
  let idToken: unknown;
  try {
    const res = await f(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: p.code,
        code_verifier: p.verifier,
        redirect_uri: p.redirectUri,
        client_id: config.clientId,
        client_secret: config.clientSecret,
      }).toString(),
      signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
    });
    if (!res.ok) throw new GoogleRefused("token_exchange");
    idToken = ((await res.json()) as { id_token?: unknown }).id_token;
  } catch (err) {
    if (err instanceof GoogleRefused) throw err;
    throw new GoogleRefused("token_exchange");
  }
  if (typeof idToken !== "string") throw new GoogleRefused("token_exchange");

  let claims: Record<string, unknown>;
  try {
    ({ payload: claims } = await jwtVerify(idToken, googleKeys(f), {
      issuer: GOOGLE_ISSUERS,
      audience: config.clientId,
      algorithms: ["RS256"],
      requiredClaims: ["sub", "exp", "iat"],
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
    }));
  } catch {
    throw new GoogleRefused("id_token");
  }
  if (typeof claims.nonce !== "string" || !timingSafeEqual(claims.nonce, p.nonce)) throw new GoogleRefused("nonce");
  const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
  if (claims.email_verified !== true || !email) throw new GoogleRefused("email_unverified");
  if (typeof claims.sub !== "string" || !claims.sub) throw new GoogleRefused("id_token");
  return { sub: claims.sub, email };
}

/** Constant-time string comparison, for `state` and `nonce`. */
export function timingSafeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}
