import { decodeJwt, decodeProtectedHeader } from "jose";
import {
  ADMETOS_ISSUER, AGENT_AUTHORITY_APP, APP_ROLE, MemberRole, PolicyPrincipal, isAgentToken, parseScopes,
  type AppManifest, type MemberRole as Role,
} from "@admetos/contracts";
import { admetosVerifier, appAudience, verifyAgentToken, type AdmetosAuthOptions } from "./auth.js";
import { freezeJson } from "./definition.js";
import { AdmetosError } from "./transport.js";

export type Principal = PolicyPrincipal & {
  issuedAt: number;
  expiresAt: number;
  keyId?: string;
  membershipVersion?: number;
} & ({ kind: "person"; role: Role } | { kind: "agent"; role: "agent" });

export type VerifierOptions = Pick<AdmetosAuthOptions, "issuer" | "jwks" | "clientId">;

/** Accounts adds its own UserInfo endpoint when issuing an OpenID person token. */
export function appAccessAudience(claims: { aud: string | string[]; scope: string }, app: string, issuer = ADMETOS_ISSUER): boolean {
  const { aud } = claims;
  if (!Array.isArray(aud)) return aud === appAudience(app);
  if (!aud.includes(appAudience(app))) return false;
  return aud.length === 1 || (aud.length === 2 && aud.includes(issuer + "/oauth2/userinfo") && parseScopes(claims.scope).includes("openid"));
}

/** Authentication for app endpoints that serve people and explicitly enabled agents. */
export function principalVerifier(manifest: AppManifest, opts: VerifierOptions = {}) {
  const audience = appAudience(manifest.id);
  const verifier = admetosVerifier({ ...opts, audience });
  return {
    forget: verifier.forget,
    verifyLogoutToken: verifier.verifyLogoutToken,
    async verify(bearer: string): Promise<Principal> {
      try {
        if (!bearer || bearer.length > 16_384) throw new Error();
        // The unverified hint chooses one strict verifier. Never try a less
        // privileged token as a person when agent verification fails.
        const agent = isAgentToken(decodeJwt(bearer));
        if (agent && !manifest.auth.agents) throw new Error();
        const verifiedAgent = agent
          ? await verifyAgentToken(bearer, { issuer: opts.issuer, jwks: opts.jwks, audience })
          : undefined;
        const claims = verifiedAgent ?? await verifier.verifyAccessToken(bearer);
        const now = Math.floor(Date.now() / 1000);
        if ((!agent && !appAccessAudience(claims, manifest.id, opts.issuer)) ||
            claims.exp <= now || claims.iat > now + 30 || claims.iat >= claims.exp ||
            claims.act || claims.org.role === APP_ROLE || claims.org.id.length > 128) throw new Error();
        const offered = agent ? manifest.auth.agents!.scopes : manifest.auth.scopes;
        const scopes = parseScopes(claims.scope).filter((s) => offered.includes(s));
        if (agent && (claims.app !== AGENT_AUTHORITY_APP ||
            claims.scope.split(/\s+/).filter(Boolean).some((s) => !scopes.includes(s as typeof scopes[number])))) throw new Error();
        const identity = verifiedAgent
          ? { kind: "agent" as const, id: verifiedAgent.agent.id, role: "agent" as const }
          : { kind: "person" as const, id: claims.sub, role: MemberRole.parse(claims.org.role) };
        const principal = PolicyPrincipal.parse({
          ...identity, org: { id: claims.org.id, slug: claims.org.slug },
          scopes, delegation: [], ...(agent ? {} : { teams: claims.org.teams }),
        });
        return freezeJson({
          ...principal, ...identity, issuedAt: claims.iat, expiresAt: claims.exp,
          keyId: decodeProtectedHeader(bearer).kid,
          ...(!agent && claims.org.membershipVersion ? { membershipVersion: claims.org.membershipVersion } : {}),
        });
      } catch {
        throw new AdmetosError("unauthenticated");
      }
    },
  };
}
