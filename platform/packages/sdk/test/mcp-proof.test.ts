import { base64url, calculateJwkThumbprint, decodeProtectedHeader, generateKeyPair, jwtVerify, SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { MCP_AUDIENCE } from "@admetos/contracts";
import { createGatewayClient, createGatewayProofs, generateGatewayProofKey } from "../src/mcp-client.js";

const url = "https://host.example/edge/w/acme/all";
const issuer = "https://accounts.example";
const client = { name: "Fixture", version: "1" };
const handle = "apr_" + "x".repeat(26);

async function fixture() {
  const keys = await generateGatewayProofKey();
  const proofs = await createGatewayProofs({ issuer, url, keys });
  const signer = await generateKeyPair("ES256");
  const token = (extras = {}) => new SignJWT({
    iss: issuer, aud: MCP_AUDIENCE, org: { slug: "acme" }, cnf: { jkt: proofs.thumbprint }, ...extras,
  }).setProtectedHeader({ typ: "at+jwt", alg: "ES256" }).setIssuedAt().setExpirationTime("5m").sign(signer.privateKey);
  return { keys, proofs, token };
}

describe("a connection's DPoP key", () => {
  it("keeps the signing key private across reloads and signs method, target and token", async () => {
    const { keys, proofs, token } = await fixture();
    expect(Object.isFrozen(proofs)).toBe(true);
    expect(keys.privateKey.extractable).toBe(false);
    await expect(crypto.subtle.exportKey("jwk", keys.privateKey)).rejects.toThrow();
    const restored = await createGatewayProofs({ issuer, url, keys });
    expect(restored.thumbprint).toBe(proofs.thumbprint);
    const bearer = await token();
    const ath = base64url.encode(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(bearer))));
    const decision = await proofs.approval(bearer, handle);
    expect(decision.url).toBe("https://host.example/edge/w/acme/approvals/" + handle);
    const values = [
      [await proofs.tokenProof(), issuer + "/oauth2/token", "POST", undefined],
      [await restored.resourceProof(bearer), url, "POST", ath],
      [decision.proof, decision.url, "GET", ath],
    ] as const;
    const ids = new Set<string>();
    for (const [proof, htu, htm, expected] of values) {
      const { payload, protectedHeader } = await jwtVerify(proof, keys.publicKey, { algorithms: ["ES256"], typ: "dpop+jwt" });
      expect(await calculateJwkThumbprint(protectedHeader.jwk!)).toBe(proofs.thumbprint);
      expect(protectedHeader.jwk).not.toHaveProperty("d");
      expect(payload).toMatchObject({ htu, htm });
      expect(payload.ath).toBe(expected);
      expect(payload.iat).toBeTypeOf("number");
      expect(payload.jti).toBeTypeOf("string");
      expect(JSON.stringify(payload)).not.toContain(bearer);
      ids.add(payload.jti!);
    }
    expect(ids.size).toBe(3);
  });

  it("cannot be redirected, swapped across hosts or rehydrated with a different signing key", async () => {
    const { keys, proofs, token } = await fixture();
    for (const bad of ["http://other.example", "https://user@host.example", "https://host.example/path?query=1",
      "https://host.example/path#part", "ftp://localhost/test"]) {
      await expect(createGatewayProofs({ issuer: bad, url, keys })).rejects.toThrow();
      await expect(createGatewayProofs({ issuer, url: bad, keys })).rejects.toThrow();
    }
    await expect(createGatewayProofs({ issuer, url: issuer + "/", keys })).rejects.toThrow();
    for (const candidate of [
      { ...keys, publicKey: (await generateGatewayProofKey()).publicKey },
      await generateKeyPair("ES256", { extractable: true }), await generateKeyPair("ES384"),
    ]) await expect(createGatewayProofs({ issuer, url, keys: candidate })).rejects.toThrow();
    expect(() => createGatewayClient({ url: url + "/other", proofs, client })).toThrow(/another gateway/);
    for (const extra of [{ iss: "https://elsewhere.example" }, { org: { slug: "other" } }, { cnf: {} },
      { cnf: { jkt: proofs.thumbprint, other: true } }, { org: null }, { aud: ["urn:other", MCP_AUDIENCE] }]) {
      await expect(proofs.resourceProof(await token(extra))).rejects.toThrow();
    }
    for (const id of ["a", "apr_../escape", handle + "?details=1", "apr_" + "x".repeat(121)]) {
      await expect(proofs.approval(await token(), id)).rejects.toThrow();
    }
  });

  it("uses a new proof on every parallel request and never retries with Bearer", async () => {
    const { proofs, token } = await fixture();
    const bearer = await token();
    const seen = new Set<string>();
    const api = createGatewayClient({ url, client, proofs, fetch: async (input, init) => {
      const req = new Request(input, init);
      expect(req.redirect).toBe("manual");
      expect(req.url).toBe(url);
      const value = req.headers.get("dpop")!;
      expect(decodeProtectedHeader(value).typ).toBe("dpop+jwt");
      expect(req.headers.get("authorization")).toBe("DPoP " + bearer);
      expect(seen.has(value)).toBe(false);
      seen.add(value);
      return new Response(null, { status: 401 });
    } });
    const signal = AbortSignal.timeout(5000);
    const replies = await Promise.all(Array.from({ length: 24 }, (_, id) =>
      api.request({ token: bearer, id, signal, method: "tools/list" })));
    expect(seen.size).toBe(24);
    expect(replies.every(r => r.status === 401)).toBe(true);
  });
});
