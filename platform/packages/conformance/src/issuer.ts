import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWK, type JWTVerifyGetKey } from "jose";
import { ADMETOS_ISSUER, type OrgClaim } from "@admetos/contracts";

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

export const TEST_ORG: OrgClaim = { id: "org_test0001", slug: "test-org", name: "Test Org", role: "admin" };

export async function mockIssuer(issuer = ADMETOS_ISSUER): Promise<MockIssuer> {
  const { privateKey, publicKey } = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid: "conformance", alg: "EdDSA", use: "sig" };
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
        .setProtectedHeader({ alg: "EdDSA", kid: "conformance", typ: o.typ ?? "at+jwt" })
        .setIssuer(o.issuer ?? issuer)
        .setSubject(o.sub ?? "usr_test0001")
        .setAudience(o.audience)
        .setJti(crypto.randomUUID())
        .setIssuedAt()
        .setExpirationTime(o.expiresIn ?? "5m")
        .sign(privateKey);
    },
    async logoutToken(o) {
      return new SignJWT({ events: { "http://schemas.openid.net/event/backchannel-logout": {} }, ...(o.sid ? { sid: o.sid } : {}) })
        .setProtectedHeader({ alg: "EdDSA", kid: "conformance", typ: "logout+jwt" })
        .setIssuer(issuer)
        .setAudience(o.audience)
        .setJti(crypto.randomUUID())
        .setIssuedAt()
        .setSubject(o.sub ?? "usr_test0001")
        .sign(privateKey);
    },
  };
}
