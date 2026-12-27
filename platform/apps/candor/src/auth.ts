import { ADMETOS_ISSUER, APP_ROLE, isAgentToken, type LogoutTokenClaims } from "@admetos/contracts";
import { admetosVerifier, verifyAgentToken } from "@admetos/sdk/auth";
import { decodeJwt, decodeProtectedHeader, type JWTVerifyGetKey } from "jose";
import { CANDOR_APP, CANDOR_AUDIENCE } from "./ids.js";

export type MemberRole = "owner" | "admin" | "member";

/**
 * Who a verified Admetos token names (ADR 0002: exactly one org). Guests are
 * not principals: they never hold an Admetos token (ADR 0078 decision 3).
 */
export interface Principal {
  org: string;
  /** `person` for a member's token, `agent` for a Govern agent's (ADR 0011), `app` for a product's machine token. */
  kind: "person" | "agent" | "app";
  /** The person's subject, the agent's id, or the calling app's id. */
  id: string;
  app: string | null;
  scopes: string[];
  /** A person's role in the workspace when the token was minted; null for agents and apps. */
  role: MemberRole | null;
  /** A person's `org.membershipVersion` (ADR 0042), when stamped. */
  membershipVersion?: number | undefined;
  teams?: string[] | undefined;
  /** Seconds since the epoch, from the verified token. */
  issuedAt: number;
  /** The signing key's id, to refuse a retired key durably (lifecycle.ts). */
  kid: string | null;
}

export interface TokenVerifier {
  verify(token: string, mcpRequest?: Request): Promise<Principal>;
  verifyLogout(token: string): Promise<LogoutTokenClaims>;
  /** Refuse a retired signing key at once in this isolate (`signing_key.retired`). */
  forget(kid: string): void;
}

/**
 * Accounts OIDC verification through the SDK: a person's or an app's access
 * token at Candor's audience, or an agent token (`verifyAgentToken`) minted
 * for Candor alone. The gateway's own token (`urn:admetos:mcp`) and every
 * other audience fail here. Back-channel logout tokens are addressed to
 * Candor's OAuth client id at Accounts (`CANDOR_CLIENT_ID`, the id its own
 * sign-in uses; Accounts sets `aud` to it), so `clientId` must be that id.
 * Only without one (no sign-in configured, or the conformance kit, which
 * stands the manifest id in for it) is the manifest id the audience.
 */
export function tokenVerifier(opts: { issuer?: string; jwks?: JWTVerifyGetKey & { forget?(kid: string): void }; clientId?: string } = {}): TokenVerifier {
  const issuer = opts.issuer ?? ADMETOS_ISSUER;
  const v = admetosVerifier({ issuer, audience: CANDOR_AUDIENCE, clientId: opts.clientId || CANDOR_APP, ...(opts.jwks ? { jwks: opts.jwks } : {}) });
  return {
    async verify(token, mcpRequest) {
      let unverified: Record<string, unknown>;
      let kid: string | null;
      try {
        unverified = decodeJwt(token);
        kid = decodeProtectedHeader(token).kid ?? null;
      } catch {
        throw new Error("not a JWT");
      }
      if (isAgentToken(unverified as { sub?: unknown; org?: { role?: unknown } })) {
        const a = await verifyAgentToken(token, { mcpRequest, issuer, audience: CANDOR_AUDIENCE, ...(opts.jwks ? { jwks: opts.jwks } : {}) });
        return { org: a.org.id, kind: "agent", id: a.agent.id, app: a.app, scopes: split(a.scope), role: null, issuedAt: a.iat, kid };
      }
      const c = await v.verifyAccessToken(token, [], mcpRequest);
      if (c.org.role === APP_ROLE) return { org: c.org.id, kind: "app", id: c.app ?? c.client_id, app: c.app ?? c.client_id, scopes: split(c.scope), role: null, issuedAt: c.iat, kid };
      return {
        org: c.org.id,
        kind: "person",
        id: c.sub,
        app: c.app ?? null,
        scopes: split(c.scope),
        role: c.org.role as MemberRole,
        membershipVersion: c.org.membershipVersion,
        teams: c.org.teams,
        issuedAt: c.iat,
        kid,
      };
    },
    verifyLogout: (token) => v.verifyLogoutToken(token),
    forget(kid) {
      v.forget(kid);
    },
  };
}

const split = (scope: string) => scope.split(/\s+/).filter(Boolean);
