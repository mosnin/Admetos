// The relying party's half of OpenID Connect with Accounts: code flow with PKCE S256 as a confidential
// client (client_secret_basic), ID tokens and logout tokens verified against the issuer's JWKS, and
// refresh with RFC 8707 `resource` for each service audience. Endpoints come from discovery.
import { JWKS_CACHE_MAX_AGE_MS, JWKS_COOLDOWN_MS } from "@admetos/sdk/auth";
import { createRemoteJWKSet, customFetch, type JWTPayload, jwtVerify } from "jose";
import type { Refresher } from "./vault";

export interface Issuer {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  end_session_endpoint?: string;
  revocation_endpoint?: string;
}

export interface Client {
  issuer: string;
  clientId: string;
  clientSecret: string;
  fetch?: typeof fetch;
}

const DEADLINE_MS = 8_000;
const discovered = new Map<string, Promise<Issuer>>();
const keysets = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

export function discover(c: Client): Promise<Issuer> {
  const hit = discovered.get(c.issuer);
  if (hit) return hit;
  const p = (c.fetch ?? fetch)(`${c.issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(DEADLINE_MS) }).then(async (r) => {
    if (!r.ok) throw new Error(`discovery ${r.status}`);
    const meta = (await r.json()) as Issuer;
    if (meta.issuer !== c.issuer) throw new Error("discovery names another issuer");
    return meta;
  });
  discovered.set(c.issuer, p);
  p.catch(() => discovered.delete(c.issuer));
  return p;
}

/** Cached as every Admetos verifier caches the issuer's keys (ADR 0028): a key Accounts stops publishing is refused within two minutes. */
function keys(c: Client, meta: Issuer) {
  let k = keysets.get(meta.jwks_uri);
  if (!k) {
    k = createRemoteJWKSet(new URL(meta.jwks_uri), {
      cacheMaxAge: JWKS_CACHE_MAX_AGE_MS,
      cooldownDuration: JWKS_COOLDOWN_MS,
      ...(c.fetch ? { [customFetch]: c.fetch } : {}),
    });
    keysets.set(meta.jwks_uri, k);
  }
  return k;
}

const basic = (c: Client) => `Basic ${btoa(`${encodeURIComponent(c.clientId)}:${encodeURIComponent(c.clientSecret)}`)}`;

async function tokenCall(c: Client, params: Record<string, string>): Promise<Response> {
  const meta = await discover(c);
  return (c.fetch ?? fetch)(meta.token_endpoint, {
    method: "POST",
    headers: { authorization: basic(c), "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(DEADLINE_MS),
  });
}

export async function exchangeCode(c: Client, code: string, verifier: string, redirectUri: string): Promise<{ idToken: string; refreshToken: string }> {
  const r = await tokenCall(c, { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirectUri });
  if (!r.ok) throw new Error(`code exchange ${r.status}`);
  const body = (await r.json()) as { id_token?: string; refresh_token?: string };
  if (!body.id_token || !body.refresh_token) throw new Error("token response lacks id_token or refresh_token (offline_access consented?)");
  return { idToken: body.id_token, refreshToken: body.refresh_token };
}

export interface IdClaims extends JWTPayload {
  sub: string;
  sid?: string;
  nonce?: string;
  name?: string;
  email?: string;
  email_verified?:boolean;
  org?: { id: string; slug?: string; name?: string; role?: string; personal?: boolean };
}

export async function verifyIdToken(c: Client, token: string, nonce: string): Promise<IdClaims> {
  const meta = await discover(c);
  const { payload } = await jwtVerify<IdClaims>(token, keys(c, meta), { issuer: c.issuer, audience: c.clientId, algorithms: ["ES256", "RS256", "EdDSA"] });
  if (payload.nonce !== nonce) throw new Error("nonce mismatch");
  if (!payload.sid) throw new Error("ID token has no sid: back-channel logout could not find this session");
  return payload;
}

export const BACKCHANNEL_LOGOUT_EVENT = "http://schemas.openid.net/event/backchannel-logout";

/** OIDC Back-Channel Logout 1.0 section 2.6: typ, iss, aud, iat, the event, a sid, and no nonce. */
export async function verifyLogoutToken(c: Client, token: string): Promise<{ sid: string }> {
  const meta = await discover(c);
  const { payload } = await jwtVerify(token, keys(c, meta), { issuer: c.issuer, audience: c.clientId, typ: "logout+jwt", maxTokenAge: "5m", algorithms: ["ES256", "RS256", "EdDSA"] });
  const events = payload.events as Record<string, unknown> | undefined;
  if (!events || typeof events !== "object" || !(BACKCHANNEL_LOGOUT_EVENT in events)) throw new Error("not a logout token");
  if ("nonce" in payload) throw new Error("logout token carries a nonce");
  if (typeof payload.sid !== "string" || !payload.sid) throw new Error("logout token names no sid");
  return { sid: payload.sid };
}

export function refresher(c: Client): Refresher {
  return async (refreshToken, resource) => {
    let r: Response;
    try {
      r = await tokenCall(c, { grant_type: "refresh_token", refresh_token: refreshToken, resource });
    } catch {
      return { error: "unavailable" };
    }
    if (r.status === 400 || r.status === 401) {
      const body = (await r.json().catch(() => ({}))) as { error?: string };
      // invalid_target / invalid_scope mean this app may not have that audience: not a dead session.
      if (body.error === "invalid_grant") return { error: "invalid_grant" };
      return { error: "unavailable" };
    }
    if (!r.ok) return { error: "unavailable" };
    const body = (await r.json()) as { access_token: string; expires_in?: number; refresh_token?: string };
    return { accessToken: body.access_token, expiresIn: body.expires_in ?? 300, refreshToken: body.refresh_token ?? null };
  };
}

export async function revoke(c: Client, refreshToken: string): Promise<void> {
  const meta = await discover(c);
  if (!meta.revocation_endpoint) return;
  await (c.fetch ?? fetch)(meta.revocation_endpoint, {
    method: "POST",
    headers: { authorization: basic(c), "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: refreshToken, token_type_hint: "refresh_token" }),
    signal: AbortSignal.timeout(DEADLINE_MS),
  }).catch(() => undefined);
}
