import { afterEach, describe, expect, it, vi } from "vitest";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWK, type JWTVerifyGetKey } from "jose";
import { ACCOUNTS_EVENT_TYPES, ADMETOS_ISSUER, EVENTS_AUDIENCE } from "@admetos/contracts";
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
  it("remembers a default-issuer retirement before the first shared verifier exists", async () => {
    const world = await issuer(ADMETOS_ISSUER);
    vi.stubGlobal("fetch", world.fetch);
    forgetRetiredKey(retired(world.stolen.kid));
    expect(world.fetches()).toBe(0);
    const v = admetosVerifier({ audience: EVENTS_AUDIENCE });
    await expect(v.verifyAccessToken(await world.token(world.stolen))).rejects.toThrow("invalid token");
    expect(world.fetches()).toBe(0);
    await expect(v.verifyAccessToken(await world.token(world.current))).resolves.toHaveProperty("sub");
    expect(world.fetches()).toBe(1);
  });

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
  it("keeps retirement on an injected resolver without mutating the host or its other resolvers", async () => {
    const iss = "https://keys.example";
    const world = await issuer(iss);
    const build = () => Object.freeze(createLocalJWKSet({ keys: [world.current.jwk, world.stolen.jwk] }));
    const jwks = build();
    const options = { issuer: iss, audience: EVENTS_AUDIENCE, jwks };
    const before = admetosVerifier(options);
    const separate = admetosVerifier({ ...options, jwks: build() });
    const token = await world.token(world.stolen);
    await before.verifyAccessToken(token);
    expect(() => before.forget("")).toThrow(TypeError);
    before.forget(world.stolen.kid);
    const after = admetosVerifier(options);
    await expect(before.verifyAccessToken(token)).rejects.toThrow("invalid token");
    await expect(after.verifyAccessToken(token)).rejects.toThrow("invalid token");
    await expect(after.verifyAccessToken(await world.token(world.current))).resolves.toHaveProperty("sub");
    await expect(separate.verifyAccessToken(token)).resolves.toHaveProperty("sub");
  });

  it("refuses a locally resolved token retired during verification", async () => {
    const iss = "https://keys.example";
    const world = await issuer(iss);
    const local = createLocalJWKSet({ keys: [world.stolen.jwk] });
    let release!: () => void;
    let announce!: () => void;
    const requested = new Promise<void>((pass) => { announce = pass; });
    const blocked = new Promise<void>((pass) => { release = pass; });
    const jwks: JWTVerifyGetKey = async (header, token) => {
      const key = await local(header, token);
      announce();
      await blocked;
      return key;
    };
    const v = admetosVerifier({ issuer: iss, audience: EVENTS_AUDIENCE, jwks });
    const pending = v.verifyAccessToken(await world.token(world.stolen));
    await requested;
    v.forget(world.stolen.kid);
    release();
    await expect(pending).rejects.toThrow("invalid token");
  });

  it("records a refusal before a host eviction failure and still reaches every target", async () => {
    const iss = "https://keys.example";
    const world = await issuer(iss);
    const local = () => createLocalJWKSet({ keys: [world.stolen.jwk] });
    const fault = vi.fn(() => { throw new Error("host detail"); });
    const a = admetosVerifier({ issuer: iss, audience: EVENTS_AUDIENCE, jwks: Object.assign(local(), { forget: fault }) });
    const b = admetosVerifier({ issuer: iss, audience: EVENTS_AUDIENCE, jwks: local() });
    const old = await world.token(world.stolen);
    await a.verifyAccessToken(old);
    await b.verifyAccessToken(old);
    expect(() => forgetRetiredKey(retired(world.stolen.kid), a, b)).toThrow("retirement did not reach all targets");
    expect(fault).toHaveBeenCalledOnce();
    await expect(a.verifyAccessToken(old)).rejects.toThrow("invalid token");
    await expect(b.verifyAccessToken(old)).rejects.toThrow("invalid token");
  });

  it("never acknowledges a pending cache hook as completed", async () => {
    const iss = "https://keys.example";
    const world = await issuer(iss);
    const jwks = Object.assign(createLocalJWKSet({ keys: [world.stolen.jwk] }), {
      async forget() { throw new Error("private hook detail"); },
    });
    const v = admetosVerifier({ issuer: iss, audience: EVENTS_AUDIENCE, jwks });
    const old = await world.token(world.stolen);
    await v.verifyAccessToken(old);
    expect(() => v.forget(world.stolen.kid)).toThrow("must be synchronous");
    await expect(v.verifyAccessToken(old)).rejects.toThrow("invalid token");
    const next = vi.fn();
    expect(() => forgetRetiredKey(retired(world.stolen.kid), jwks, { forget: next })).toThrow("did not reach all");
    expect(next).toHaveBeenCalledWith(world.stolen.kid);
  });

  it("rejects an unidentifiable signer after a retirement on a plain resolver", async () => {
    const iss = "https://keys.example";
    const world = await issuer(iss);
    const v = admetosVerifier({ issuer: iss, audience: EVENTS_AUDIENCE, jwks: createLocalJWKSet({ keys: [world.current.jwk] }) });
    const token = await new SignJWT({ client_id: "operate", scope: "openid", org })
      .setProtectedHeader({ alg: "ES256", typ: "at+jwt" })
      .setIssuer(iss).setSubject("usr_abc12345").setAudience(EVENTS_AUDIENCE).setJti("jti-12345678")
      .setIssuedAt().setExpirationTime("5m").sign(world.current.privateKey);
    await v.verifyAccessToken(token);
    v.forget(world.stolen.kid);
    await expect(v.verifyAccessToken(token)).rejects.toThrow("invalid token");
  });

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

  it("keeps key selection with the host and rejects key references before resolving", async () => {
    const iss = "https://keys.example";
    const world = await issuer(iss);
    const local = createLocalJWKSet({ keys: [world.current.jwk] });
    const resolve = vi.fn<JWTVerifyGetKey>((header, token) => local(header, token));
    const v = admetosVerifier({ issuer: iss, audience: EVENTS_AUDIENCE, jwks: resolve });
    for (const hint of [
      { jku: "https://unused.invalid" }, { x5u: "https://unused.invalid" },
      { x5c: ["unused"] }, { jwk: world.current.jwk }, { kid: "a".repeat(129) },
    ]) {
      const t = await new SignJWT({ client_id: "operate", scope: "openid", org })
        .setProtectedHeader({ alg: "ES256", typ: "at+jwt", kid: world.current.kid, ...hint })
        .setIssuer(iss).setSubject("usr_abc12345").setAudience(EVENTS_AUDIENCE).setJti("jti-12345678")
        .setIssuedAt().setExpirationTime("5m").sign(world.current.privateKey);
      await expect(v.verifyAccessToken(t)).rejects.toThrow("invalid token");
    }
    expect(resolve).not.toHaveBeenCalled();
    await v.verifyAccessToken(await world.token(world.current));
    expect(resolve).toHaveBeenCalledOnce();
    v.forget(world.current.kid);
    await expect(v.verifyAccessToken(await world.token(world.current))).rejects.toThrow("invalid token");
    expect(resolve).toHaveBeenCalledOnce();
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
      ...["d", "k", "p", "q", "dp", "dq", "qi", "oth"].map(k => ({ keys: [{ ...world.current.jwk, [k]: "private" }] })),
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
