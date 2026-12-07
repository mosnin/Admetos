import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWK, type JWTVerifyGetKey } from "jose";
import { ADMETOS_ISSUER, AGENT_ROLE, agentSubject, type OrgClaim } from "@admetos/contracts";

/**
 * A local stand-in for Admetos Accounts. Apps use it in their own tests so
 * nothing about sign-in needs the network or a real account.
 */
export interface MockIssuer {
  issuer: string;
  jwks: JWTVerifyGetKey;
  publicJwks: { keys: JWK[] };
  accessToken(opts: AccessTokenOptions): Promise<string>;
  logoutToken(opts: { audience: string; sid?: string; sub?: string }): Promise<string>;
  /** An agent token (ADR 0011) as Accounts mints one when Govern asks: `sub` = `agent:<id>`, `org.role` = `agent`. */
  agentToken(opts: { audience: string; scope?: string; agent?: { id: string; name: string }; expiresIn?: string | number }): Promise<string>;
}

export interface AccessTokenOptions {
  audience: string;
  clientId?: string;
  sub?: string;
  scope?: string;
  org?: OrgClaim | null;
  act?: { sub: string };
  expiresIn?: string | number;
  issuer?: string;
  typ?: string;
}

export const TEST_AGENT = { id: "agt_test0001", name: "Test Agent" };

export const TEST_ORG: OrgClaim = { id: "org_test0001", slug: "test-org", name: "Test Org", role: "admin" };

export async function mockIssuer(issuer = ADMETOS_ISSUER): Promise<MockIssuer> {
  const { privateKey, publicKey } = await generateKeyPair("ES256", { extractable: true });
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid: "conformance", alg: "ES256", use: "sig" };
  const publicJwks = { keys: [jwk] };
  return {
    issuer,
    publicJwks,
    jwks: createLocalJWKSet(publicJwks),
    async accessToken(o) {
      const payload: Record<string, unknown> = {
        client_id: o.clientId ?? o.audience,
        scope: o.scope ?? "openid profile email",
      };
      if (o.org !== null) payload.org = o.org ?? TEST_ORG;
      if (o.act) payload.act = o.act;
      return new SignJWT(payload)
        .setProtectedHeader({ alg: "ES256", kid: "conformance", typ: o.typ ?? "at+jwt" })
        .setIssuer(o.issuer ?? issuer)
        .setSubject(o.sub ?? "usr_test0001")
        .setAudience(o.audience)
        .setJti(crypto.randomUUID())
        .setIssuedAt()
        .setExpirationTime(o.expiresIn ?? "5m")
        .sign(privateKey);
    },
    async agentToken(o) {
      const agent = o.agent ?? TEST_AGENT;
      return new SignJWT({ client_id: "govern", app: "govern", scope: o.scope ?? "org:read", org: { ...TEST_ORG, role: AGENT_ROLE }, agent })
        .setProtectedHeader({ alg: "ES256", kid: "conformance", typ: "at+jwt" })
        .setIssuer(issuer)
        .setSubject(agentSubject(agent.id))
        .setAudience(o.audience)
        .setJti(crypto.randomUUID())
        .setIssuedAt()
        .setExpirationTime(o.expiresIn ?? "5m")
        .sign(privateKey);
    },
    async logoutToken(o) {
      return new SignJWT({ events: { "http://schemas.openid.net/event/backchannel-logout": {} }, ...(o.sid ? { sid: o.sid } : {}) })
        .setProtectedHeader({ alg: "ES256", kid: "conformance", typ: "logout+jwt" })
        .setIssuer(issuer)
        .setAudience(o.audience)
        .setJti(crypto.randomUUID())
        .setIssuedAt()
        .setSubject(o.sub ?? "usr_test0001")
        .sign(privateKey);
    },
  };
}
