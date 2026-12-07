import { describe, expect, it } from "vitest";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import {
  admetosVerifier,
  authorizeUrl,
  checkManifest,
  createEvent,
  eventId,
  memoryProvider,
  ablyProvider,
  pkcePair,
  publishEvent,
  signWebhook,
  verifyWebhook,
} from "../src/index.js";

const ISS = "https://accounts.admetos.com";

async function keys() {
  const { privateKey, publicKey } = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "EdDSA", use: "sig" };
  return { privateKey, jwks: createLocalJWKSet({ keys: [jwk] }) };
}

const org = { id: "org_abc12345", slug: "acme", name: "Acme", role: "admin" };

describe("access tokens", () => {
  it("verifies a valid token and enforces scopes", async () => {
    const { privateKey, jwks } = await keys();
    const token = await new SignJWT({ client_id: "operate", scope: "openid events:publish", org })
      .setProtectedHeader({ alg: "EdDSA", kid: "k1", typ: "at+jwt" })
      .setIssuer(ISS).setSubject("usr_abc12345").setAudience("events").setJti("jti-12345678")
      .setIssuedAt().setExpirationTime("5m").sign(privateKey);
    const v = admetosVerifier({ audience: "events", jwks });
    const claims = await v.verifyAccessToken(token, ["events:publish"]);
    expect(claims.org.slug).toBe("acme");
    await expect(v.verifyAccessToken(token, ["wallet:charge"])).rejects.toThrow(/missing scope/);
  });
  it("rejects wrong audience, issuer, and ID tokens posing as access tokens", async () => {
    const { privateKey, jwks } = await keys();
    const base = () => new SignJWT({ client_id: "operate", scope: "openid", org })
      .setSubject("usr_abc12345").setJti("jti-12345678").setIssuedAt().setExpirationTime("5m");
    const v = admetosVerifier({ audience: "events", jwks });
    const wrongAud = await base().setProtectedHeader({ alg: "EdDSA", typ: "at+jwt" }).setIssuer(ISS).setAudience("stored").sign(privateKey);
    const wrongIss = await base().setProtectedHeader({ alg: "EdDSA", typ: "at+jwt" }).setIssuer("https://evil.example").setAudience("events").sign(privateKey);
    const idToken = await base().setProtectedHeader({ alg: "EdDSA", typ: "JWT" }).setIssuer(ISS).setAudience("events").sign(privateKey);
    await expect(v.verifyAccessToken(wrongAud)).rejects.toThrow();
    await expect(v.verifyAccessToken(wrongIss)).rejects.toThrow();
    await expect(v.verifyAccessToken(idToken)).rejects.toThrow(/not an access token/);
  });
  it("verifies back-channel logout tokens and refuses ones with a nonce", async () => {
    const { privateKey, jwks } = await keys();
    const events = { "http://schemas.openid.net/event/backchannel-logout": {} };
    const make = (extra: Record<string, unknown>) => new SignJWT({ events, sid: "s1", ...extra })
      .setProtectedHeader({ alg: "EdDSA", typ: "logout+jwt" }).setIssuer(ISS).setAudience("operate").setJti("j1").setIssuedAt().sign(privateKey);
    const v = admetosVerifier({ audience: "operate", jwks });
    expect((await v.verifyLogoutToken(await make({}))).sid).toBe("s1");
    await expect(v.verifyLogoutToken(await make({ nonce: "n" }))).rejects.toThrow(/nonce/);
  });
});

describe("pkce and authorize url", () => {
  it("builds an S256 authorize url", async () => {
    const { verifier, challenge } = await pkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const url = new URL(authorizeUrl({ clientId: "operate", redirectUri: "https://operate.to/cb", scopes: ["openid", "email"], state: "s", nonce: "n", codeChallenge: challenge, prompt: "none" }));
    expect(url.origin + url.pathname).toBe(`${ISS}/oauth2/authorize`);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("prompt")).toBe("none");
  });
});

describe("events", () => {
  it("creates sortable ids and valid envelopes", () => {
    expect(eventId(1000) < eventId(2000)).toBe(true);
    const e = createEvent({ source: "adm://operate", type: "com.admetos.operate.task.created", orgid: "org_abc12345", actortype: "user", actorid: "usr_abc12345", data: { a: 1 } });
    expect(e.specversion).toBe("1.0");
  });
  it("refuses inline data above the ceiling", () => {
    expect(() => createEvent({ source: "adm://operate", type: "com.admetos.operate.task.created", orgid: "o", actortype: "system", actorid: "s", data: { blob: "x".repeat(70_000) } })).toThrow(/dataref/);
  });
});

describe("webhooks", () => {
  it("round-trips and rejects tampering and staleness", async () => {
    const header = await signWebhook("sec", '{"a":1}', 1000);
    await expect(verifyWebhook("sec", '{"a":1}', header, { nowSeconds: 1010 })).resolves.toBeUndefined();
    await expect(verifyWebhook("sec", '{"a":2}', header, { nowSeconds: 1010 })).rejects.toThrow(/bad signature/);
    await expect(verifyWebhook("other", '{"a":1}', header, { nowSeconds: 1010 })).rejects.toThrow(/bad signature/);
    await expect(verifyWebhook("sec", '{"a":1}', header, { nowSeconds: 5000 })).rejects.toThrow(/stale/);
  });
});

describe("realtime", () => {
  it("fans an event to the org and app channels", async () => {
    const rt = memoryProvider();
    const e = createEvent({ source: "adm://operate", type: "com.admetos.operate.task.created", orgid: "org_abc12345", actortype: "user", actorid: "u" });
    await publishEvent(rt, e);
    expect(rt.messages.map((m) => m.channel)).toEqual(["org:org_abc12345:events", "org:org_abc12345:app:operate"]);
  });
  it("never mints a token naming another org's channel", async () => {
    const rt = memoryProvider();
    await expect(rt.issueSubscribeToken({ orgId: "org_a", clientId: "c", channels: ["org:org_b:events"], ttlSeconds: 600 })).rejects.toThrow(/outside org/);
  });
  it("ably adapter sends subscribe-only capability scoped to the grant", async () => {
    const calls: { url: string; body: string }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: String(init.body) });
      return new Response(JSON.stringify({ token: "t", expires: 1 }), { status: 200 });
    }) as unknown as typeof fetch;
    const ably = ablyProvider({ apiKey: "app.key:secret", fetch: fakeFetch });
    await ably.issueSubscribeToken({ orgId: "org_a", clientId: "c", channels: ["org:org_a:events"], ttlSeconds: 600 });
    const body = JSON.parse(calls[0]!.body);
    expect(calls[0]!.url).toContain("/keys/app.key/requestToken");
    expect(JSON.parse(body.capability)).toEqual({ "org:org_a:events": ["subscribe"] });
  });
});

describe("manifest", () => {
  it("reports schema problems with paths", () => {
    const r = checkManifest({ manifestVersion: 1, id: "X" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems.some((p) => p.startsWith("id"))).toBe(true);
  });
});
