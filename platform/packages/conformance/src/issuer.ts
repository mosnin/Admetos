import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWK, type JWTVerifyGetKey } from "jose";
import { ADMETOS_ISSUER, AGENT_ROLE, AGENT_TOKEN_TTL_SECONDS, agentSubject, type OrgClaim } from "@admetos/contracts";

/**
 * A local stand-in for Admetos Accounts. Apps use it in their own tests so
 * nothing about sign-in needs the network or a real account.
 */
export interface MockIssuer {
  issuer: string;
  jwks: JWTVerifyGetKey;
  /** Both signing keys: `conformance`, which signs by default, and `retiringKid`. */
  publicJwks: { keys: JWK[] };
  /**
   * The kid of a second key the issuer publishes and signs with when asked
   * (`accessToken({ kid })`). `token.retired-kid-refused` retires it with
   * `signing_key.retired`; the default key stays in use.
   */
  retiringKid: string;
  /**
   * Answers `GET <issuer>/.well-known/jwks.json` with `publicJwks`, as
   * Accounts does, and 404 for anything else. Hand it to `issuerKeys(issuer,
   * { fetch })` (`@admetos/sdk/auth`) to verify with a key set that caches
   * the JWKS and can `forget` a kid, as a product's does in production.
   */
  jwksFetch: typeof fetch;
  accessToken(opts: AccessTokenOptions): Promise<string>;
  logoutToken(opts: { audience: string; sid?: string; sub?: string }): Promise<string>;
  /**
   * An agent token (ADR 0011) as Accounts mints one when Govern asks: `sub` = `agent:<id>`, `org.role` = `agent`.
   * `org` is the workspace, as `TEST_ORG` with that id (default `TEST_ORG`).
   */
  agentToken(opts: { audience: string; scope?: string; agent?: { id: string; name: string }; org?: string; expiresIn?: string | number }): Promise<string>;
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
  /** Which of the issuer's keys signs: `conformance` (the default) or `retiringKid`. */
  kid?: string;
}

export const TEST_AGENT = { id: "agt_test0001", name: "Test Agent" };

/** The kid of the mock issuer's second key, the one `token.retired-kid-refused` retires. */
export const RETIRING_KID = "conformance-retiring";

export const TEST_ORG: OrgClaim = { id: "org_test0001", slug: "test-org", name: "Test Org", role: "admin" };

/** The org claim for another workspace the checks name: `TEST_ORG`'s shape, its own id and handle. */
export function orgClaim(id: string, role: OrgClaim["role"]): OrgClaim {
  return { id, slug: id.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""), name: "Conformance Workspace", role };
}

export async function mockIssuer(issuer = ADMETOS_ISSUER): Promise<MockIssuer> {
  return fixtureIssuer(issuer, await generateKeyPair("ES256", { extractable: true }));
}

/** Internal factory for the in-process fixtures. No signing keys leave the test issuer. */
export async function fixtureIssuer(issuer: string, { privateKey, publicKey }: Awaited<ReturnType<typeof generateKeyPair>>): Promise<MockIssuer> {
  const retiring = await generateKeyPair("ES256", { extractable: true });
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid: "conformance", alg: "ES256", use: "sig" };
  const retiringJwk: JWK = { ...(await exportJWK(retiring.publicKey)), kid: RETIRING_KID, alg: "ES256", use: "sig" };
  const publicJwks = { keys: [jwk, retiringJwk] };
  const jwksUrl = `${issuer}/.well-known/jwks.json`;
  return {
    issuer,
    publicJwks,
    jwks: createLocalJWKSet(publicJwks),
    retiringKid: RETIRING_KID,
    jwksFetch: async (input) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url !== jwksUrl) return new Response("not found", { status: 404 });
      return new Response(JSON.stringify(publicJwks), { headers: { "content-type": "application/jwk-set+json" } });
    },
    async accessToken(o) {
      const retire = o.kid === RETIRING_KID;
      if (o.kid !== undefined && o.kid !== "conformance" && !retire) throw new Error(`the mock issuer has no key ${o.kid}`);
      const payload: Record<string, unknown> = {
        client_id: o.clientId ?? o.audience,
        scope: o.scope ?? "openid profile email",
      };
      if (o.org !== null) payload.org = o.org ?? TEST_ORG;
      if (o.act) payload.act = o.act;
      const issued = Math.floor(Date.now() / 1000);
      return new SignJWT(payload)
        .setProtectedHeader({ alg: "ES256", kid: retire ? RETIRING_KID : "conformance", typ: o.typ ?? "at+jwt" })
        .setIssuer(o.issuer ?? issuer)
        .setSubject(o.sub ?? "usr_test0001")
        .setAudience(o.audience)
        .setJti(crypto.randomUUID())
        .setIssuedAt(issued)
        .setExpirationTime(o.expiresIn ?? issued + 300)
        .sign(retire ? retiring.privateKey : privateKey);
    },
    async agentToken(o) {
      // Use one observation like Accounts. A second clock read at an
      // epoch boundary could make a five-minute fixture last 301 seconds.
      const issued = Math.floor(Date.now() / 1000);
      const agent = o.agent ?? TEST_AGENT;
      const org = o.org === undefined || o.org === TEST_ORG.id ? { ...TEST_ORG, role: AGENT_ROLE } : orgClaim(o.org, AGENT_ROLE);
      return new SignJWT({ client_id: "govern", app: "govern", scope: o.scope ?? "org:read", org, agent })
        .setProtectedHeader({ alg: "ES256", kid: "conformance", typ: "at+jwt" })
        .setIssuer(issuer)
        .setSubject(agentSubject(agent.id))
        .setAudience(o.audience)
        .setJti(crypto.randomUUID())
        .setIssuedAt(issued)
        .setExpirationTime(o.expiresIn ?? issued + AGENT_TOKEN_TTL_SECONDS)
        .sign(privateKey);
    },
    async logoutToken(o) {
      const issued = Math.floor(Date.now() / 1000);
      return new SignJWT({ events: { "http://schemas.openid.net/event/backchannel-logout": {} }, ...(o.sid ? { sid: o.sid } : {}) })
        .setProtectedHeader({ alg: "ES256", kid: "conformance", typ: "logout+jwt" })
        .setIssuer(issuer)
        .setAudience(o.audience)
        .setJti(crypto.randomUUID())
        .setIssuedAt(issued)
        .setExpirationTime(issued + 120)
        .setSubject(o.sub ?? "usr_test0001")
        .sign(privateKey);
    },
  };
}
