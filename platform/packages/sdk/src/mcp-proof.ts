import { base64url, calculateJwkThumbprint, decodeJwt, exportJWK, generateKeyPair, SignJWT } from "jose";
import { mcpGatewayAudience, MCP_DPOP_ALGORITHMS, Slug, mcpMount } from "@admetos/contracts";

/** A single connection's key. Persist only via a host's protected key
 * store if the same connection must survive a restart. Never put a private
 * JWK or refresh token in plugin settings. */
export async function generateGatewayProofKey(): Promise<CryptoKeyPair> {
  return generateKeyPair(MCP_DPOP_ALGORITHMS[0], { extractable: false });
}

export interface GatewayProofs {
  readonly thumbprint: string;
  readonly tokenEndpoint: string;
  readonly url: string;
  /** One new proof per code exchange or refresh. */
  tokenProof(): Promise<string>;
  /** Proof for an MCP POST to this exact resource. */
  resourceProof(accessToken: string): Promise<string>;
  /** A separate GET proof for the status endpoint. */
  approval(accessToken: string, handle: string): Promise<{ url: string; proof: string }>;
}

function trusted(value: string) {
  const address = mcpMount(value);
  const parsed = new URL(value);
  if (parsed.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)) {
    throw new TypeError("Use an HTTPS endpoint or a loopback test server");
  }
  return address.base;
}

/** Bind an RFC 9449 signer to operator-selected endpoints. Callers cannot
 * supply arbitrary signing targets, a jti, key material or proof claims. */
export async function createGatewayProofs(options: {
  issuer: string; url: string; keys?: CryptoKeyPair;
}): Promise<GatewayProofs> {
  const url = trusted(options.url);
  const target = new URL(url);
  if (target.pathname === "/") throw new TypeError("Choose a workspace gateway");
  const issuer = trusted(options.issuer);
  const tokenEndpoint = issuer + "/oauth2/token";
  const { privateKey, publicKey } = options.keys ?? await generateGatewayProofKey();
  const valid = (key: CryptoKey) => key.algorithm.name === "ECDSA" &&
    (key.algorithm as EcKeyAlgorithm).namedCurve === "P-256";
  if (!valid(privateKey) || !valid(publicKey) || privateKey.type !== "private" || privateKey.extractable ||
      !privateKey.usages.includes("sign") || publicKey.type !== "public" || !publicKey.usages.includes("verify")) {
    throw new TypeError("Expected a non-exportable P-256 signing key and its public key");
  }
  // A restored pair can have the expected algorithms but refer to
  // different keys. Detect that before the user approves a connection.
  const sample = crypto.getRandomValues(new Uint8Array(32));
  const algorithm = { name: "ECDSA", hash: "SHA-256" };
  const signature = await crypto.subtle.sign(algorithm, privateKey, sample);
  if (!await crypto.subtle.verify(algorithm, publicKey, signature, sample)) throw new TypeError("The signing key pair does not match");
  const jwk = await exportJWK(publicKey);
  const thumbprint = await calculateJwkThumbprint(jwk);
  const header = { typ: "dpop+jwt", alg: MCP_DPOP_ALGORITHMS[0], jwk };

  function sign(htm: "GET" | "POST", htu: string, ath?: string) {
    return new SignJWT({ htm, htu, ...(ath ? { ath } : {}) }).setProtectedHeader(header)
      .setIssuedAt().setJti(crypto.randomUUID()).sign(privateKey);
  }
  async function access(token: string) {
    // Local consistency checks only. Authorization belongs to the server.
    const claims = decodeJwt(token);
    const org = claims.org;
    const slug = Slug.safeParse(org && typeof org === "object" && "slug" in org ? org.slug : null);
    if (!claims.cnf || typeof claims.cnf !== "object" || Array.isArray(claims.cnf) ||
        Object.keys(claims.cnf).length !== 1 || !("jkt" in claims.cnf) || claims.cnf.jkt !== thumbprint ||
        !mcpGatewayAudience(claims.aud, issuer) || claims.iss !== issuer || !slug.success) {
      throw new TypeError("Token is not bound to this connection");
    }
    const workspace = target.pathname.endsWith("/" + slug.data + "/all") ? url.slice(0, -4) : url;
    if (!workspace.endsWith("/" + slug.data) || new URL(workspace).pathname === "/") {
      throw new TypeError("Token belongs to a different workspace");
    }
    const ath = base64url.encode(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))));
    return { ath, workspace };
  }
  return Object.freeze({
    url, tokenEndpoint, thumbprint,
    tokenProof: () => sign("POST", tokenEndpoint),
    async resourceProof(token: string) { return sign("POST", url, (await access(token)).ath); },
    async approval(token: string, handle: string) {
      if (!/^apr_[a-zA-Z0-9_-]{1,120}$/.test(handle)) throw new TypeError("Invalid approval handle");
      const { workspace, ath } = await access(token);
      const address = workspace + "/approvals/" + handle;
      return { url: address, proof: await sign("GET", address, ath) };
    },
  });
}
