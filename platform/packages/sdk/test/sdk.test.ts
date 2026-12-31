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
  ablyBrowserFeed,
  ablyProvider,
  pkcePair,
  publishEvent,
  eventsClient,
  signWebhook,
  verifyWebhook,
  mintAgentToken,
  verifyAgentToken,
  appAudience,
} from "../src/index.js";
import { AGENT_TOKEN_GRANT, AGENT_TOKEN_HEADER, type AgentTokenClaims } from "@admetos/contracts";

const ISS = "https://accounts.admetos.org";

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
    await expect(v.verifyAccessToken(idToken)).rejects.toThrow(/typ/);
    // A token that does not say it is an access token is not one (RFC 9068).
    const untyped = await base().setProtectedHeader({ alg: "EdDSA" }).setIssuer(ISS).setAudience(EVENTS_AUDIENCE).sign(privateKey);
    await expect(v.verifyAccessToken(untyped)).rejects.toThrow(/typ/);
    const logoutTyped = await base().setProtectedHeader({ alg: "EdDSA", typ: "logout+jwt" }).setIssuer(ISS).setAudience(EVENTS_AUDIENCE).sign(privateKey);
    await expect(v.verifyAccessToken(logoutTyped)).rejects.toThrow(/typ/);
    // The media type form is the same type.
    const mediaType = await base().setProtectedHeader({ alg: "EdDSA", typ: "application/at+jwt" }).setIssuer(ISS).setAudience(EVENTS_AUDIENCE).sign(privateKey);
    expect((await v.verifyAccessToken(mediaType)).sub).toBe("usr_abc12345");
  });
  it("accepts only live access claims, bounds actor depth and never exposes a rejected payload", async () => {
    const { privateKey, jwks } = await keys();
    const v = admetosVerifier({ audience: EVENTS_AUDIENCE, jwks });
    const now = Math.floor(Date.now() / 1000);
    const token = (extra: Record<string, unknown>, start = now, end = now + 240) =>
      new SignJWT({ org, client_id: "demo", scope: "openid", ...extra })
        .setProtectedHeader({ alg: "EdDSA", typ: "at+jwt" }).setIssuer(ISS).setSubject("usr_private_value")
        .setAudience(EVENTS_AUDIENCE).setJti("jti-12345678").setIssuedAt(start).setExpirationTime(end).sign(privateKey);
    let act: unknown = { sub: "actor" };
    for (let depth = 1; depth < 10; depth++) act = { sub: "actor", act };
    await expect(v.verifyAccessToken(await token({ act }))).resolves.toMatchObject({ act });
    await expect(v.verifyAccessToken(await token({ act: { sub: "actor", act } }))).rejects.toThrow(/actor chain/);
    await expect(v.verifyAccessToken(await token({ agent: { id: "agt_abcdefgh" } }))).rejects.toThrow(/agent/);
    await expect(v.verifyAccessToken(await token({}, now + 120))).rejects.toThrow(/invalid/);
    const recent = await token({}, now - 120, now - 1);
    await expect(v.verifyAccessToken(recent)).resolves.toHaveProperty("exp", now - 1);
    const strict = admetosVerifier({ audience: EVENTS_AUDIENCE, jwks, clockToleranceSeconds: 0 });
    await expect(strict.verifyAccessToken(recent)).rejects.toThrow(/invalid/);
    await expect(strict.verifyAccessToken(await token({}, now + 12))).rejects.toThrow(/invalid/);
    for (const n of [-1, 31, 0.5, NaN, Infinity]) {
      expect(() => admetosVerifier({ audience: EVENTS_AUDIENCE, jwks, clockToleranceSeconds: n })).toThrow(/tolerance/);
    }
    const expired = await token({}, now - 300, now - 120);
    const err = await v.verifyAccessToken(expired).catch((error: unknown) => error);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toHaveProperty("payload");
    expect(err).not.toHaveProperty("cause");
    expect(String(err)).not.toContain("private_value");
  });

  it("verifies back-channel logout tokens and refuses ones with a nonce", async () => {
    const { privateKey, jwks } = await keys();
    const events = { "http://schemas.openid.net/event/backchannel-logout": {} };
    const make = (extra: Record<string, unknown>) => new SignJWT({ events, sid: "s1", ...extra })
      .setProtectedHeader({ alg: "EdDSA", typ: "logout+jwt" }).setIssuer(ISS).setAudience("operate").setJti("j1").setIssuedAt().sign(privateKey);
    const v = admetosVerifier({ audience: "operate", jwks });
    expect((await v.verifyLogoutToken(await make({}))).sid).toBe("s1");
    await expect(v.verifyLogoutToken(await make({ nonce: "n" }))).rejects.toThrow(/nonce/);
    // Without typ (an ID token, say, minted for the same client) it is not a logout token.
    const untyped = await new SignJWT({ events, sid: "s1" })
      .setProtectedHeader({ alg: "EdDSA" }).setIssuer(ISS).setAudience("operate").setJti("j1").setIssuedAt().sign(privateKey);
    await expect(v.verifyLogoutToken(untyped)).rejects.toThrow(/typ/);
  });
});

describe("verifier audiences", () => {
  const access = async (privateKey: CryptoKey, aud: string) =>
    new SignJWT({ client_id: "client_7f3k", scope: "openid", org })
      .setProtectedHeader({ alg: "EdDSA", typ: "at+jwt" }).setIssuer(ISS).setSubject("usr_abc12345").setAudience(aud)
      .setJti("jti-12345678").setIssuedAt().setExpirationTime("5m").sign(privateKey);
  const logout = async (privateKey: CryptoKey, aud: string) =>
    new SignJWT({ events: { "http://schemas.openid.net/event/backchannel-logout": {} }, sid: "s1" })
      .setProtectedHeader({ alg: "EdDSA", typ: "logout+jwt" }).setIssuer(ISS).setAudience(aud).setJti("j1").setIssuedAt().sign(privateKey);

  it("verifies access tokens for appAudience(id), and reads a bare manifest id the same way", async () => {
    const { privateKey, jwks } = await keys();
    const real = await access(privateKey, appAudience("operate"));
    for (const audience of [appAudience("operate"), "operate", ["operate"]]) {
      const v = admetosVerifier({ audience, jwks });
      expect((await v.verifyAccessToken(real)).org.slug, JSON.stringify(audience)).toBe("acme");
      await expect(v.verifyAccessToken(await access(privateKey, "operate"))).rejects.toThrow();
      await expect(v.verifyAccessToken(await access(privateKey, appAudience("stored")))).rejects.toThrow();
    }
    expect(admetosVerifier({ audience: EVENTS_AUDIENCE, jwks })).toBeTruthy();
  });

  it("verifies logout tokens for the client id when one is given", async () => {
    const { privateKey, jwks } = await keys();
    const v = admetosVerifier({ audience: appAudience("operate"), clientId: "client_7f3k", jwks });
    expect((await v.verifyLogoutToken(await logout(privateKey, "client_7f3k"))).sid).toBe("s1");
    await expect(v.verifyLogoutToken(await logout(privateKey, appAudience("operate")))).rejects.toThrow();
    await expect(v.verifyLogoutToken(await logout(privateKey, "someone-else"))).rejects.toThrow();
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

describe("events client", () => {
  const e = createEvent({ source: "adm://operate", type: "com.admetos.operate.task.created", orgid: "org_abc12345", actortype: "agent", actorid: "agt_helper0001" });
  function bus() {
    const calls: { url: string; headers: Headers; body: unknown }[] = [];
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe("manual");
      expect(init?.credentials).toBe("omit");
      calls.push({ url: String(input), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
      return Response.json({ accepted: [e.id] });
    }) as typeof globalThis.fetch;
    return { calls, client: eventsClient({ baseUrl: "https://events.example.com", token: async () => "machine-token", fetch }) };
  }
  it("attaches the agent token as a header, never in the envelope", async () => {
    const { calls, client } = bus();
    await expect(client.publish(e, { agentToken: "agent-token" })).resolves.toEqual({ accepted: [e.id] });
    expect(calls[0]!.url).toBe("https://events.example.com/v1/events");
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer machine-token");
    expect(calls[0]!.headers.get(AGENT_TOKEN_HEADER)).toBe("agent-token");
    expect(JSON.stringify(calls[0]!.body)).not.toContain("agent-token");
    expect(calls[0]!.body).toEqual({ events: [e] });
  });
  it("sends no agent header without one, and refuses an empty one", async () => {
    const { calls, client } = bus();
    await client.publish([e]);
    expect(calls[0]!.headers.has(AGENT_TOKEN_HEADER)).toBe(false);
    await expect(client.publish(e, { agentToken: "" })).rejects.toThrow(/agentToken is empty/);
    expect(calls).toHaveLength(1);
  });
  it("surfaces the bus's refusal", async () => {
    const fetch = (async () => Response.json({ error: "invalid agent token" }, { status: 401 })) as typeof globalThis.fetch;
    const client = eventsClient({ baseUrl: "https://events.example.com", token: "t", fetch });
    await expect(client.publish(e, { agentToken: "stale" })).rejects.toThrow(/publish failed: 401 .*invalid agent token/);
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
  it("ably browser feed is one SSE URL carrying the token, never the key", () => {
    const feed = ablyBrowserFeed();
    const url = new URL(feed.url("tok.en", ["org:org_a:events"]));
    expect(feed.origin).toBe("https://realtime.ably.io");
    expect(url.origin + url.pathname).toBe("https://realtime.ably.io/sse");
    expect(url.searchParams.get("channels")).toBe("org:org_a:events");
    expect(url.searchParams.get("accessToken")).toBe("tok.en");
    expect(url.searchParams.has("key")).toBe(false);
    expect(() => feed.url("t", ["not a channel"])).toThrow(/invalid channel/);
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
        return json(200, { issuer: ISS, device_authorization_endpoint: `${ISS}/device/code`, token_endpoint: `${ISS}/oauth2/token` });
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

describe("agent tokens", () => {
  const AUD = appAudience("operate");
  const agentOrg = { ...org, role: "agent" };
  const agent = { id: "agt_live_abc12345", name: "Ledger bot" };

  /** A stand-in for Accounts: checks the grant request and signs what it would sign. */
  async function fakeIssuer() {
    const k = await keys();
    const calls: { headers: Headers; body: URLSearchParams }[] = [];
    const sign = (claims: Record<string, unknown>, opts: { typ?: string; aud?: string | string[]; ttl?: number; sub?: string } = {}) =>
      new SignJWT({ client_id: "govern-client", app: "govern", scope: "context:read", org: agentOrg, agent, ...claims })
        .setProtectedHeader({ alg: "EdDSA", kid: "k1", typ: opts.typ ?? "at+jwt" })
        .setIssuer(ISS).setSubject(opts.sub ?? `agent:${agent.id}`).setAudience(opts.aud ?? AUD).setJti("jti-12345678")
        .setIssuedAt().setExpirationTime(`${opts.ttl ?? 300}s`).sign(k.privateKey);
    const fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = new URLSearchParams(String(init?.body));
      calls.push({ headers: new Headers(init?.headers), body });
      if (body.get("grant_type") !== AGENT_TOKEN_GRANT) return Response.json({ error: "unsupported_grant_type" }, { status: 400 });
      if (body.get("org") !== "acme") return Response.json({ error: "invalid_grant", error_description: "Govern is not installed in that organization" }, { status: 400 });
      const access_token = await sign({ agent: { id: body.get("agent_id"), name: body.get("agent_name") } }, { aud: body.get("resource")!, sub: `agent:${body.get("agent_id")}` });
      return Response.json({ access_token, token_type: "Bearer", expires_in: 300, scope: "context:read" });
    }) as typeof globalThis.fetch;
    return { ...k, calls, fetch, sign };
  }

  it("mints through the agent grant as Govern's confidential client, and the app verifies it offline", async () => {
    const iss = await fakeIssuer();
    const tokens = await mintAgentToken({ issuer: ISS, clientId: "govern-client", clientSecret: "s", org: "acme", agent, appId: "operate", scopes: ["context:read"], fetch: iss.fetch });
    expect(Object.fromEntries(iss.calls[0]!.body)).toEqual({
      grant_type: AGENT_TOKEN_GRANT,
      org: "acme",
      agent_id: agent.id,
      agent_name: agent.name,
      resource: AUD,
      scope: "context:read",
    });
    expect(iss.calls[0]!.headers.get("authorization")).toBe(`Basic ${btoa("govern-client:s")}`);
    const claims: AgentTokenClaims = await verifyAgentToken(tokens.access_token, { issuer: ISS, audience: AUD, jwks: iss.jwks, needs: ["context:read"] });
    expect(claims).toMatchObject({ sub: `agent:${agent.id}`, agent, org: { role: "agent" } });
    await expect(verifyAgentToken(tokens.access_token, { issuer: ISS, audience: AUD, jwks: iss.jwks, needs: ["wallet:charge"] })).rejects.toThrow(/missing scope/);
  });

  it("raises the issuer's refusal", async () => {
    const iss = await fakeIssuer();
    const err = await mintAgentToken({ issuer: ISS, clientId: "govern-client", clientSecret: "s", org: "globex", agent, appId: "operate", fetch: iss.fetch }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TokenRequestError);
    expect((err as TokenRequestError).code).toBe("invalid_grant");
  });

  it("refuses a person's token, another audience, a long-lived token and a forged subject as an agent token", async () => {
    const iss = await fakeIssuer();
    const opts = { issuer: ISS, audience: AUD, jwks: iss.jwks };
    const personToken = await new SignJWT({ client_id: "operate", scope: "openid", org })
      .setProtectedHeader({ alg: "EdDSA", typ: "at+jwt" }).setIssuer(ISS).setSubject("usr_abc12345").setAudience(AUD)
      .setJti("jti-12345678").setIssuedAt().setExpirationTime("5m").sign(iss.privateKey);
    await expect(verifyAgentToken(personToken, opts)).rejects.toThrow(/not an agent token/);
    await expect(verifyAgentToken(await iss.sign({}, { aud: appAudience("stored") }), opts)).rejects.toThrow();
    await expect(verifyAgentToken(await iss.sign({}, { ttl: 3600 }), opts)).rejects.toThrow(/lifetime/);
    for (const invalid of [
      { app: "other" }, { sid: "session" }, { act: { sub: "actor" } },
      { scope: "org:admin" }, { scope: "constructor" }, { scope: "" },
      { org: { ...agentOrg, membershipVersion: 3 } },
      { org: { ...agentOrg, installation: { id: "inst", generation: 1 } } },
      { org: { ...agentOrg, teams: ["team_staff"] } },
    ]) await expect(verifyAgentToken(await iss.sign(invalid), opts)).rejects.toThrow(/not an agent/);
    const now = Math.floor(Date.now() / 1000);
    for (const [iat, exp] of [[now + 90, now + 180], [now - 120, now - 1], [now + 2, now + 1]] as const) {
      const token = await new SignJWT({ client_id: "govern-client", app: "govern", scope: "context:read", org: agentOrg, agent })
        .setProtectedHeader({ alg: "EdDSA", kid: "k1", typ: "at+jwt" }).setIssuer(ISS)
        .setSubject(`agent:${agent.id}`).setAudience(AUD).setJti("jti-12345678")
        .setIssuedAt(iat).setExpirationTime(exp).sign(iss.privateKey);
      if (exp < now) {
        await expect(verifyAgentToken(token, opts)).resolves.toHaveProperty("exp", exp);
        await expect(verifyAgentToken(token, { ...opts, clockToleranceSeconds: 0 })).rejects.toThrow(/invalid/);
      } else {
        await expect(verifyAgentToken(token, opts)).rejects.toThrow(/lifetime/);
      }
    }
    await expect(verifyAgentToken(await iss.sign({}, { sub: "agent:agt_someone1234" }), opts)).rejects.toThrow(/not an agent token/);
    await expect(verifyAgentToken(await iss.sign({}, { typ: "JWT" }), opts)).rejects.toThrow();
  });

  it("reads a bare manifest id as the app audience for agent tokens too", async () => {
    const iss = await fakeIssuer();
    expect(AUD).toBe(appAudience("operate"));
    const claims = await verifyAgentToken(await iss.sign({}), { issuer: ISS, audience: "operate", jwks: iss.jwks });
    expect(claims.sub).toBe(`agent:${agent.id}`);
  });

  it("keeps agent tokens out of routes that verify people and apps", async () => {
    const iss = await fakeIssuer();
    const v = admetosVerifier({ issuer: ISS, audience: AUD, jwks: iss.jwks });
    await expect(v.verifyAccessToken(await iss.sign({}))).rejects.toThrow(/agent token/);
  });
});
