import { afterEach, describe, expect, it, vi } from "vitest";
import { SignJWT, exportJWK, generateKeyPair, type JWK } from "jose";
import { ACCOUNTS_EVENT_TYPES, EVENTS_AUDIENCE } from "@admetos/contracts";
import { admetosVerifier, forgetRetiredKey, issuerKeys, JWKS_CACHE_MAX_AGE_MS } from "../src/auth.js";

const org = { id: "org_abc12345", slug: "acme", name: "Acme", role: "admin" };
const retired = (kid: string) => ({ type: ACCOUNTS_EVENT_TYPES.signingKeyRetired, data: { kid } });

/** An issuer publishing two ES256 keys, one of which an operator can stop publishing. */
async function issuer(iss: string) {
  const pair = async (kid: string) => {
    const { privateKey, publicKey } = await generateKeyPair("ES256");
    return { kid, privateKey, jwk: { ...(await exportJWK(publicKey)), kid, alg: "ES256", use: "sig" } as JWK };
  };
  const current = await pair("key-current");
  const stolen = await pair("key-stolen");
  const published = new Set([current.kid, stolen.kid]);
  let fetches = 0;
  const fetch = (async () => {
    fetches += 1;
    const keys = [current, stolen].filter((k) => published.has(k.kid)).map((k) => k.jwk);
    return new Response(JSON.stringify({ keys }), { headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
  const token = (k: typeof current) =>
    new SignJWT({ client_id: "operate", scope: "openid", org })
      .setProtectedHeader({ alg: "ES256", kid: k.kid, typ: "at+jwt" })
      .setIssuer(iss).setSubject("usr_abc12345").setAudience(EVENTS_AUDIENCE).setJti("jti-12345678")
      .setIssuedAt().setExpirationTime("5m").sign(k.privateKey);
  return { current, stolen, published, fetch, token, fetches: () => fetches };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("issuer keys (ADR 0028)", () => {
  it("refuses a retired kid as soon as the event arrives, though the set was cached", async () => {
    const iss = "https://accounts.one.example";
    const world = await issuer(iss);
    const keys = issuerKeys(iss, { fetch: world.fetch });
    const v = admetosVerifier({ issuer: iss, audience: EVENTS_AUDIENCE, jwks: keys });
    const stolen = await world.token(world.stolen);
    expect((await v.verifyAccessToken(stolen)).sub).toBe("usr_abc12345");

    // Accounts stops publishing it; a cached verifier would still accept it for the cache's age.
    world.published.delete(world.stolen.kid);
    expect((await v.verifyAccessToken(stolen)).sub).toBe("usr_abc12345");
    expect(world.fetches()).toBe(1);

    expect(forgetRetiredKey(retired(world.stolen.kid), v)).toBe(world.stolen.kid);
    await expect(v.verifyAccessToken(stolen)).rejects.toThrow();
    // Even a token minted again with that kid; the current key still verifies, from a refetched set.
    await expect(v.verifyAccessToken(await world.token(world.stolen))).rejects.toThrow();
    expect((await v.verifyAccessToken(await world.token(world.current))).sub).toBe("usr_abc12345");
    expect(world.fetches()).toBe(2);
  });

  it("refuses a retired kid within two minutes without the event", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const iss = "https://accounts.two.example";
    const world = await issuer(iss);
    const v = admetosVerifier({ issuer: iss, audience: EVENTS_AUDIENCE, jwks: issuerKeys(iss, { fetch: world.fetch }) });
    const stolen = await world.token(world.stolen);
    expect((await v.verifyAccessToken(stolen)).sub).toBe("usr_abc12345");
    world.published.delete(world.stolen.kid);

    vi.setSystemTime(Date.now() + JWKS_CACHE_MAX_AGE_MS - 1_000);
    expect((await v.verifyAccessToken(stolen)).sub).toBe("usr_abc12345");
    vi.setSystemTime(Date.now() + 2_000);
    await expect(v.verifyAccessToken(stolen)).rejects.toThrow();
    expect(JWKS_CACHE_MAX_AGE_MS).toBe(120_000);
  });

  it("reaches verifiers built without a key set, and ignores other events", async () => {
    const iss = "https://accounts.three.example";
    const world = await issuer(iss);
    vi.stubGlobal("fetch", world.fetch);
    const a = admetosVerifier({ issuer: iss, audience: EVENTS_AUDIENCE });
    const b = admetosVerifier({ issuer: iss, audience: EVENTS_AUDIENCE });
    const stolen = await world.token(world.stolen);
    expect((await a.verifyAccessToken(stolen)).sub).toBe("usr_abc12345");
    expect((await b.verifyAccessToken(stolen)).sub).toBe("usr_abc12345");
    // One set per issuer, shared.
    expect(world.fetches()).toBe(1);

    expect(forgetRetiredKey({ type: ACCOUNTS_EVENT_TYPES.memberRemoved, data: {} })).toBeNull();
    expect((await a.verifyAccessToken(stolen)).sub).toBe("usr_abc12345");
    expect(() => forgetRetiredKey({ type: ACCOUNTS_EVENT_TYPES.signingKeyRetired, data: {} })).toThrow();

    forgetRetiredKey(retired(world.stolen.kid));
    await expect(a.verifyAccessToken(stolen)).rejects.toThrow();
    await expect(b.verifyAccessToken(stolen)).rejects.toThrow();
    expect((await b.verifyAccessToken(await world.token(world.current))).sub).toBe("usr_abc12345");
  });
});

describe("issuer key trust boundaries", () => {
  it("rechecks retirement during key resolution, even for a stale in-flight document", async () => {
    const iss = "https://keys.example";
    const world = await issuer(iss);
    const stale = await world.fetch(iss);
    let resolve!: (response: Response) => void;
    let request!: () => void;
    const fetching = new Promise<void>((r) => { request = r; });
    const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
      expect(init).toMatchObject({ credentials: "omit", cache: "no-store", redirect: "manual", referrerPolicy: "no-referrer" });
      request();
      return new Promise<Response>((done) => { resolve = done; });
    });
    const keys = issuerKeys(iss, { fetch });
    const v = admetosVerifier({ issuer: iss, audience: EVENTS_AUDIENCE, jwks: keys });
    const result = v.verifyAccessToken(await world.token(world.stolen));
    await fetching;
    v.forget(world.stolen.kid);
    resolve(stale);
    await expect(result).rejects.toThrow("invalid token");
    await expect(v.verifyAccessToken(await world.token(world.stolen))).rejects.toThrow();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("keeps old retirements, ignores duplicates and fails closed on capacity exhaustion", async () => {
    const iss = "https://keys.example";
    const world = await issuer(iss);
    const keys = issuerKeys(iss, { fetch: world.fetch });
    const v = admetosVerifier({ issuer: iss, audience: EVENTS_AUDIENCE, jwks: keys });
    const token = await world.token(world.current);
    keys.forget(world.stolen.kid);
    for (let i = 1; i < 4096; i++) keys.forget("retired-" + i);
    await expect(v.verifyAccessToken(await world.token(world.stolen))).rejects.toThrow();
    await expect(v.verifyAccessToken(token)).resolves.toMatchObject({ sub: "usr_abc12345" });
    keys.forget(world.stolen.kid);
    await v.verifyAccessToken(token);
    expect(world.fetches()).toBe(1);
    keys.forget("one-more");
    await expect(v.verifyAccessToken(token)).rejects.toThrow();
    expect(world.fetches()).toBe(1);
  });

  it("requires a bounded, unambiguous public set over HTTPS", async () => {
    const iss = "https://keys.example";
    const world = await issuer(iss);
    const token = await world.token(world.current);
    for (const address of ["http://keys.example", iss + "?query", iss + "#id", "https://user@keys.example"]) {
      expect(() => issuerKeys(address)).toThrow(TypeError);
    }
    for (const data of [
      { keys: [world.current.jwk, world.current.jwk] },
      { keys: [{ ...world.current.jwk, d: "private" }] },
      { keys: [world.current.jwk], extension: "x".repeat(256 * 1024) },
    ]) {
      const jwks = issuerKeys(iss, { fetch: async () => Response.json(data) });
      const v = admetosVerifier({ issuer: iss, audience: EVENTS_AUDIENCE, jwks });
      await expect(v.verifyAccessToken(token)).rejects.toThrow("invalid token");
    }
  });

  it("requires a key id on the remote path before making a request", async () => {
    const iss = "https://keys.example";
    const world = await issuer(iss);
    const v = admetosVerifier({ issuer: iss, audience: EVENTS_AUDIENCE, jwks: issuerKeys(iss, { fetch: world.fetch }) });
    const token = await new SignJWT({ client_id: "operate", scope: "openid", org })
      .setProtectedHeader({ alg: "ES256", typ: "at+jwt" })
      .setIssuer(iss).setSubject("usr_abc12345").setAudience(EVENTS_AUDIENCE).setJti("jti-12345678")
      .setIssuedAt().setExpirationTime("5m").sign(world.current.privateKey);
    await expect(v.verifyAccessToken(token)).rejects.toThrow();
    expect(world.fetches()).toBe(0);
  });
});
