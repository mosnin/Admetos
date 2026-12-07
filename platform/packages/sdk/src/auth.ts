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
