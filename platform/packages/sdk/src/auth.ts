import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { ADMETOS_ISSUER, AccessTokenClaims, LogoutTokenClaims, hasScope, type Scope } from "@admetos/contracts";

/**
 * Relying-party helpers for "Sign in with Admetos". Standard OIDC: any app
 * that speaks OIDC can use Admetos without this SDK, and an app pointed at a
 * different issuer keeps working. These helpers only remove boilerplate.
 */

export interface AdmetosAuthOptions {
  issuer?: string;
  /** The audience this resource server accepts: `appAudience(<manifest id>)`. */
  audience: string | string[];
  /** Injected key set, for tests and offline verification. */
  jwks?: JWTVerifyGetKey;
}

export function admetosVerifier(opts: AdmetosAuthOptions) {
  const issuer = opts.issuer ?? ADMETOS_ISSUER;
  const jwks = opts.jwks ?? createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));

  return {
    /** Verify an access token offline against the issuer's JWKS. */
    async verifyAccessToken(token: string, needs: Scope[] = []): Promise<AccessTokenClaims> {
      const { payload, protectedHeader } = await jwtVerify(token, jwks, {
        issuer,
        audience: opts.audience,
        algorithms: ["EdDSA", "ES256", "RS256"],
        clockTolerance: 30,
      });
      if (protectedHeader.typ && protectedHeader.typ.toLowerCase() !== "at+jwt") throw new Error("not an access token");
      const claims = AccessTokenClaims.parse(payload);
      for (const s of needs) if (!hasScope(claims.scope, s)) throw new Error(`missing scope ${s}`);
      return claims;
    },
    /** Verify an OIDC back-channel logout token. Returns the sid/sub to end. */
    async verifyLogoutToken(token: string): Promise<LogoutTokenClaims> {
      const { payload, protectedHeader } = await jwtVerify(token, jwks, {
        issuer,
        audience: opts.audience,
        algorithms: ["EdDSA", "ES256", "RS256"],
        clockTolerance: 30,
        maxTokenAge: "5m",
      });
      if (protectedHeader.typ && protectedHeader.typ !== "logout+jwt") throw new Error("not a logout token");
      if ("nonce" in payload) throw new Error("logout token must not carry a nonce");
      return LogoutTokenClaims.parse(payload);
    },
  };
}

/** An app's access-token audience (RFC 8707 resource). Tokens for one app never verify at another. */
export function appAudience(appId: string): string {
  return `urn:admetos:app:${appId}`;
}

/** PKCE (S256) pair for the authorization code flow. */
export async function pkcePair(): Promise<{ verifier: string; challenge: string }> {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const verifier = base64url(bytes);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return { verifier, challenge: base64url(digest) };
}

export function authorizeUrl(opts: {
  issuer?: string;
  clientId: string;
  redirectUri: string;
  scopes: Scope[];
  state: string;
  nonce: string;
  codeChallenge: string;
  /** "none" for silent re-auth across brand domains. */
  prompt?: "none" | "login" | "consent" | "select_account";
  orgHint?: string;
  /** The app's manifest id; requests an access token bound to `appAudience(appId)`. */
  appId?: string;
}): string {
  const url = new URL(`${opts.issuer ?? ADMETOS_ISSUER}/oauth2/authorize`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: opts.clientId,
    redirect_uri: opts.redirectUri,
    scope: opts.scopes.join(" "),
    state: opts.state,
    nonce: opts.nonce,
    code_challenge: opts.codeChallenge,
    code_challenge_method: "S256",
    ...(opts.prompt ? { prompt: opts.prompt } : {}),
    ...(opts.orgHint ? { org_hint: opts.orgHint } : {}),
    ...(opts.appId ? { resource: appAudience(opts.appId) } : {}),
  }).toString();
  return url.toString();
}

function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export const DEVICE_CODE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";

/** What to show the person: open `verificationUri` and enter `userCode`, or open `verificationUriComplete`. */
export interface DeviceCodePrompt {
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
  expiresIn: number;
}

export interface DeviceTokens {
  access_token: string;
  token_type: string;
  expires_in: number;
  scope?: string;
  id_token?: string;
  refresh_token?: string;
}

export class DeviceLoginError extends Error {
  constructor(
    readonly code: string,
    description?: string,
  ) {
    super(description ? `${code}: ${description}` : code);
  }
}

/**
 * Sign a CLI or agent in with the device authorization grant (RFC 8628): no
 * browser redirect back to the caller. Asks the issuer for a code, hands it to
 * `prompt`, then polls the token endpoint at the issuer's interval, backing
 * off 5 seconds on each `slow_down`, until the person approves, denies, or the
 * code expires. `clientId` is the app's public (native) client.
 */
export async function deviceLogin(opts: {
  issuer?: string;
  clientId: string;
  scopes: Scope[];
  /** Requests an access token bound to `appAudience(appId)`. The issuer defaults to the client's own app. */
  appId?: string;
  prompt: (p: DeviceCodePrompt) => void | Promise<void>;
  fetch?: typeof fetch;
  /** Injected for tests; defaults to setTimeout. */
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
}): Promise<DeviceTokens> {
  const issuer = opts.issuer ?? ADMETOS_ISSUER;
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const discovery = await doFetch(`${issuer}/.well-known/openid-configuration`, { signal: opts.signal });
  if (!discovery.ok) throw new DeviceLoginError("discovery_failed", `HTTP ${discovery.status}`);
  const meta = (await discovery.json()) as { device_authorization_endpoint?: string; token_endpoint?: string };
  if (!meta.device_authorization_endpoint || !meta.token_endpoint) throw new DeviceLoginError("unsupported", "issuer does not offer the device grant");

  const form = (fields: Record<string, string>) => ({
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(fields).toString(),
    signal: opts.signal,
  });

  const start = await doFetch(meta.device_authorization_endpoint, form({
    client_id: opts.clientId,
    scope: opts.scopes.join(" "),
    ...(opts.appId ? { resource: appAudience(opts.appId) } : {}),
  }));
  const code = (await start.json().catch(() => ({}))) as Record<string, unknown>;
  if (!start.ok || typeof code.device_code !== "string" || typeof code.user_code !== "string" || typeof code.verification_uri !== "string") {
    throw new DeviceLoginError(typeof code.error === "string" ? code.error : "invalid_response", typeof code.error_description === "string" ? code.error_description : undefined);
  }
  const expiresIn = typeof code.expires_in === "number" ? code.expires_in : 600;
  await opts.prompt({
    userCode: code.user_code,
    verificationUri: code.verification_uri,
    ...(typeof code.verification_uri_complete === "string" ? { verificationUriComplete: code.verification_uri_complete } : {}),
    expiresIn,
  });

  let interval = (typeof code.interval === "number" ? code.interval : 5) * 1000;
  const deadline = Date.now() + expiresIn * 1000;
  while (Date.now() < deadline) {
    await sleep(interval);
    const res = await doFetch(meta.token_endpoint, form({ grant_type: DEVICE_CODE_GRANT_TYPE, device_code: code.device_code, client_id: opts.clientId }));
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok && typeof body.access_token === "string") return body as unknown as DeviceTokens;
    const error = typeof body.error === "string" ? body.error : `http_${res.status}`;
    if (error === "authorization_pending") continue;
    if (error === "slow_down") {
      interval += 5000;
      continue;
    }
    throw new DeviceLoginError(error, typeof body.error_description === "string" ? body.error_description : undefined);
  }
  throw new DeviceLoginError("expired_token", "the device code expired before it was approved");
}
