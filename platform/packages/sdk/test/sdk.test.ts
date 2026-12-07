import { describe, expect, it } from "vitest";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import {
  admetosVerifier,
  appToken,
  authorizeUrl,
  busToken,
  EVENTS_AUDIENCE,
  TokenRequestError,
  checkManifest,
  createEvent,
  deviceLogin,
  DeviceLoginError,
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
      .setIssuer(ISS).setSubject("usr_abc12345").setAudience(EVENTS_AUDIENCE).setJti("jti-12345678")
      .setIssuedAt().setExpirationTime("5m").sign(privateKey);
    const v = admetosVerifier({ audience: EVENTS_AUDIENCE, jwks });
    const claims = await v.verifyAccessToken(token, ["events:publish"]);
    expect(claims.org.slug).toBe("acme");
    await expect(v.verifyAccessToken(token, ["wallet:charge"])).rejects.toThrow(/missing scope/);
  });
  it("rejects wrong audience, issuer, and ID tokens posing as access tokens", async () => {
    const { privateKey, jwks } = await keys();
    const base = () => new SignJWT({ client_id: "operate", scope: "openid", org })
      .setSubject("usr_abc12345").setJti("jti-12345678").setIssuedAt().setExpirationTime("5m");
    const v = admetosVerifier({ audience: EVENTS_AUDIENCE, jwks });
    const wrongAud = await base().setProtectedHeader({ alg: "EdDSA", typ: "at+jwt" }).setIssuer(ISS).setAudience("stored").sign(privateKey);
    const wrongIss = await base().setProtectedHeader({ alg: "EdDSA", typ: "at+jwt" }).setIssuer("https://evil.example").setAudience(EVENTS_AUDIENCE).sign(privateKey);
    const idToken = await base().setProtectedHeader({ alg: "EdDSA", typ: "JWT" }).setIssuer(ISS).setAudience(EVENTS_AUDIENCE).sign(privateKey);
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

describe("deviceLogin", () => {
  /** A fake issuer: answers the token endpoint from a script of responses. */
  function issuer(script: Record<string, unknown>[], deviceCode: Record<string, unknown> = {}) {
    const requests: { url: string; body: URLSearchParams }[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const body = new URLSearchParams(String(init?.body ?? ""));
      requests.push({ url, body });
      const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
      if (url.endsWith("/.well-known/openid-configuration")) {
        return json(200, { device_authorization_endpoint: `${ISS}/device/code`, token_endpoint: `${ISS}/oauth2/token` });
      }
      if (url.endsWith("/device/code")) {
        return json(200, { device_code: "dc", user_code: "ABCD-EFGH", verification_uri: `${ISS}/device`, verification_uri_complete: `${ISS}/device?user_code=ABCD-EFGH`, expires_in: 600, interval: 5, ...deviceCode });
      }
      const next = script.shift()!;
      return json("access_token" in next ? 200 : 400, next);
    }) as typeof globalThis.fetch;
    return { fetch, requests };
  }

  it("polls at the interval, backs off on slow_down, and returns the tokens", async () => {
    const { fetch, requests } = issuer([{ error: "authorization_pending" }, { error: "slow_down" }, { error: "authorization_pending" }, { access_token: "at", token_type: "Bearer", expires_in: 900 }]);
    const sleeps: number[] = [];
    const prompts: unknown[] = [];
    const tokens = await deviceLogin({
      issuer: ISS,
      clientId: "cli",
      scopes: ["openid", "org:read"],
      appId: "operate",
      prompt: (p) => void prompts.push(p),
      fetch,
      sleep: async (ms) => void sleeps.push(ms),
    });
    expect(tokens.access_token).toBe("at");
    expect(sleeps).toEqual([5000, 5000, 10000, 10000]);
    expect(prompts).toEqual([{ userCode: "ABCD-EFGH", verificationUri: `${ISS}/device`, verificationUriComplete: `${ISS}/device?user_code=ABCD-EFGH`, expiresIn: 600 }]);
    const start = requests.find((r) => r.url.endsWith("/device/code"))!;
    expect(Object.fromEntries(start.body)).toEqual({ client_id: "cli", scope: "openid org:read", resource: "urn:admetos:app:operate" });
    const poll = requests.at(-1)!;
    expect(Object.fromEntries(poll.body)).toEqual({ grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: "dc", client_id: "cli" });
  });

  it("stops on access_denied and on an expired code", async () => {
    const denied = issuer([{ error: "access_denied" }]);
    const opts = { issuer: ISS, clientId: "cli", scopes: ["openid" as const], prompt: () => {}, sleep: async () => {} };
    await expect(deviceLogin({ ...opts, fetch: denied.fetch })).rejects.toMatchObject({ code: "access_denied" });
    const expired = issuer([], { expires_in: 0 });
    const err = await deviceLogin({ ...opts, fetch: expired.fetch }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DeviceLoginError);
    expect((err as DeviceLoginError).code).toBe("expired_token");
  });
});

describe("busToken", () => {
  function capture(response: Response) {
    const calls: { url: string; headers: Headers; body: URLSearchParams }[] = [];
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), headers: new Headers(init?.headers), body: new URLSearchParams(String(init?.body)) });
      return response.clone();
    }) as typeof globalThis.fetch;
    return { calls, fetch };
  }
  const ok = () => Response.json({ access_token: "at", token_type: "Bearer", expires_in: 900, scope: "events:publish", refresh_token: "rt2" });

  it("asks the token endpoint for the bus audience with the refresh grant, as a confidential client", async () => {
    const { calls, fetch } = capture(ok());
    const tokens = await busToken({ issuer: ISS, clientId: "web-client", clientSecret: "s3cr:t", refreshToken: "rt1", fetch });
    expect(tokens).toMatchObject({ access_token: "at", refresh_token: "rt2", scope: "events:publish" });
    expect(calls[0]!.url).toBe(`${ISS}/oauth2/token`);
    expect(Object.fromEntries(calls[0]!.body)).toEqual({ grant_type: "refresh_token", refresh_token: "rt1", resource: EVENTS_AUDIENCE });
    expect(calls[0]!.headers.get("authorization")).toBe(`Basic ${btoa("web-client:s3cr%3At")}`);
  });

  it("sends a public client's id in the body and narrows scopes on request", async () => {
    const { calls, fetch } = capture(ok());
    await busToken({ issuer: ISS, clientId: "native-client", refreshToken: "rt1", scopes: ["events:publish"], fetch });
    expect(calls[0]!.headers.get("authorization")).toBeNull();
    expect(calls[0]!.body.get("client_id")).toBe("native-client");
    expect(calls[0]!.body.get("scope")).toBe("events:publish");
  });

  it("raises the issuer's OAuth error", async () => {
    const { fetch } = capture(Response.json({ error: "invalid_target", error_description: "not linked" }, { status: 400 }));
    const err = await busToken({ issuer: ISS, clientId: "c", refreshToken: "rt", fetch }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TokenRequestError);
    expect((err as TokenRequestError).code).toBe("invalid_target");
  });
});

describe("appToken", () => {
  function capture(response: Response) {
    const calls: { url: string; headers: Headers; body: URLSearchParams }[] = [];
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), headers: new Headers(init?.headers), body: new URLSearchParams(String(init?.body)) });
      return response.clone();
    }) as typeof globalThis.fetch;
    return { calls, fetch };
  }

  it("asks for client credentials in one org, authenticating the confidential client", async () => {
    const { calls, fetch } = capture(Response.json({ access_token: "at", token_type: "Bearer", expires_in: 300, scope: "events:publish" }));
    const tokens = await appToken({ issuer: ISS, clientId: "web-client", clientSecret: "s3cr:t", org: "acme", resource: EVENTS_AUDIENCE, scopes: ["events:publish"], fetch });
    expect(tokens).toMatchObject({ access_token: "at", expires_in: 300 });
    expect(calls[0]!.url).toBe(`${ISS}/oauth2/token`);
    expect(Object.fromEntries(calls[0]!.body)).toEqual({ grant_type: "client_credentials", org: "acme", resource: EVENTS_AUDIENCE, scope: "events:publish" });
    expect(calls[0]!.headers.get("authorization")).toBe(`Basic ${btoa("web-client:s3cr%3At")}`);
  });

  it("leaves resource and scope to the issuer by default and raises its OAuth error", async () => {
    const { calls, fetch } = capture(Response.json({ error: "invalid_grant", error_description: "not installed" }, { status: 400 }));
    const err = await appToken({ issuer: ISS, clientId: "c", clientSecret: "s", org: "org_abc12345", fetch }).catch((e: unknown) => e);
    expect(Object.fromEntries(calls[0]!.body)).toEqual({ grant_type: "client_credentials", org: "org_abc12345" });
    expect(err).toBeInstanceOf(TokenRequestError);
    expect((err as TokenRequestError).code).toBe("invalid_grant");
  });
});
