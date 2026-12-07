import { beforeEach, describe, expect, it } from "vitest";
import { SECURITY_HEADERS } from "@admetos/sdk/headers";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { AGENT_TOKEN_HEADER, EVENTS_AUDIENCE, EventEnvelope as Envelope, WEBHOOK_SIGNATURE_HEADER, type ActClaim, type EventEnvelope, type InstallationGrant, type OrgClaim } from "@admetos/contracts";
import { admetosVerifier, appAudience, createEvent, memoryProvider, verifyAgentToken, verifyWebhook } from "@admetos/sdk";
import { createApp, type QueueMessage } from "../src/app.js";
import { OUTBOX_LEASE_MS, OUTBOX_RETENTION_MS, drainOutbox, pruneOutbox } from "../src/outbox.js";
import { DISABLE_AFTER_FAILING_MS, MAX_DELIVERY_ATTEMPTS, SUBSCRIPTION_DISABLED_TYPE } from "../src/failures.js";
import type { InstallationDirectory } from "../src/installations.js";
import { handleDeadLetterQueue, handleQueue } from "../src/queue.js";
import { importSecretKey } from "../src/secrets.js";
import { checkWebhookEndpoint, dohResolver, isPrivateAddress, type Resolver } from "@admetos/sdk/ssrf";
import { parseTraceparent, runWithTrace, startTrace, tracedFetch } from "@admetos/sdk/trace";
import { testD1 } from "./d1.js";
import type { LimitPolicy, RateLimiter } from "@admetos/sdk/ratelimit";
import { DEFAULT_BUS_LIMITS, busLimits, type BusLimitClass } from "../src/limits.js";

const ISS = "https://accounts.admetos.org";
const ORG_A = { id: "org_aaaaaaaa", slug: "acme", name: "Acme", role: "admin" as const };
const ORG_B = { id: "org_bbbbbbbb", slug: "globex", name: "Globex", role: "admin" as const };

const keyPair = await generateKeyPair("EdDSA", { crv: "Ed25519" });
const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(keyPair.publicKey)), kid: "k1", alg: "EdDSA", use: "sig" }] });

// A fixed test key (32 bytes of 0x07); never a real one.
const TEST_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));

/** A token as Accounts issues it: an opaque client id, the app by manifest id. `app: null` omits the claim. */
async function token(opts: { app: string | null; org: OrgClaim; scope: string; aud?: string; sub?: string; act?: ActClaim }) {
  const app = opts.app === null ? {} : { app: opts.app };
  return new SignJWT({ client_id: `cl_${opts.app ?? "none"}_web`, ...app, scope: opts.scope, org: opts.org, ...(opts.act ? { act: opts.act } : {}) })
    .setProtectedHeader({ alg: "EdDSA", kid: "k1", typ: "at+jwt" })
    .setIssuer(ISS)
    .setAudience(opts.aud ?? EVENTS_AUDIENCE)
    .setSubject(opts.sub ?? "usr_tester01")
    .setJti(crypto.randomUUID())
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(keyPair.privateKey);
}

const AGENT = { id: "agt_helper0001", name: "Helper" };

/** An agent token as Accounts mints one when Govern asks (ADR 0011). Defaults: for operate, in ORG_A, fresh. */
async function agentToken(opts: { aud?: string; org?: OrgClaim; agent?: { id: string; name: string }; sub?: string; iss?: string; typ?: string; iat?: number; exp?: number; key?: CryptoKey } = {}) {
  const agent = opts.agent ?? AGENT;
  const now = Math.floor(Date.now() / 1000);
  const iat = opts.iat ?? now;
  return new SignJWT({ client_id: "cl_govern_web", app: "govern", scope: "context:read", org: { ...(opts.org ?? ORG_A), role: "agent" }, agent })
    .setProtectedHeader({ alg: "EdDSA", kid: "k1", typ: opts.typ ?? "at+jwt" })
    .setIssuer(opts.iss ?? ISS)
    .setAudience(opts.aud ?? appAudience("operate"))
    .setSubject(opts.sub ?? `agent:${agent.id}`)
    .setJti(crypto.randomUUID())
    .setIssuedAt(iat)
    .setExpirationTime(opts.exp ?? iat + 300)
    .sign(opts.key ?? keyPair.privateKey);
}

function ev(app: string, orgid: string, extra: Partial<EventEnvelope> = {}): EventEnvelope {
  return createEvent({
    source: `adm://${app}`,
    type: `com.admetos.${app}.task.created`,
    orgid,
    actortype: "user",
    actorid: "usr_tester01",
    data: { title: "Write the brief" },
    ...extra,
  });
}

type Sent = { body: QueueMessage; attempts: number };

function harness(opts: { noAgentVerifier?: boolean; limiter?: RateLimiter; limits?: LimitPolicy<BusLimitClass> } = {}) {
  const { d1, raw } = testD1();
  const sent: Sent[] = [];
  const state = {
    queueDown: false,
    clock: 1_800_000_000_000,
    secretKey: () => importSecretKey(TEST_KEY),
    dns: {} as Record<string, string[] | Error>,
    /** Installations as Accounts answers them, by `<org>/<app>`. Both test apps start installed in both orgs. */
    installs: new Map<string, InstallationGrant>(),
    accountsDown: false,
    lookups: 0,
  };
  const everything: InstallationGrant = { scopes: ["events:publish", "events:subscribe"], subscribes: ["com.admetos.*"] };
  for (const org of [ORG_A.id, ORG_B.id]) for (const a of ["operate", "stored"]) state.installs.set(`${org}/${a}`, everything);
  const installations: InstallationDirectory = {
    async grant(orgId, app) {
      state.lookups++;
      if (state.accountsDown) throw new Error("accounts unreachable");
      return state.installs.get(`${orgId}/${app}`) ?? null;
    },
  };
  const queue = {
    async send(body: QueueMessage) {
      if (state.queueDown) throw new Error("queue unavailable");
      sent.push({ body, attempts: 1 });
    },
    async sendBatch(msgs: Iterable<{ body: QueueMessage }>) {
      if (state.queueDown) throw new Error("queue unavailable");
      for (const m of msgs) sent.push({ body: m.body, attempts: 1 });
    },
  } as unknown as Queue<QueueMessage>;
  const now = () => state.clock;
  const resolve: Resolver = async (host) => {
    const r = state.dns[host] ?? ["93.184.216.34"];
    if (r instanceof Error) throw r;
    return r;
  };
  const realtime = memoryProvider();
  const verifier = admetosVerifier({ issuer: ISS, audience: EVENTS_AUDIENCE, jwks });
  const app = createApp({
    db: d1,
    queue,
    realtime,
    verify: (t) => verifier.verifyAccessToken(t),
    ...(opts.noAgentVerifier ? {} : { verifyAgentToken: (t: string, audience: string) => verifyAgentToken(t, { issuer: ISS, audience, jwks }) }),
    secretKey: () => state.secretKey(),
    installations,
    now,
    ...(opts.limiter ? { limiter: opts.limiter } : {}),
    ...(opts.limits ? { limits: opts.limits } : {}),
  });

  const posts: { url: string; body: string; signature: string | null; traceparent: string | null }[] = [];
  let respond: (url: string) => Response = () => new Response("ok");
  const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    posts.push({ url: String(input), body: String(init?.body), signature: headers.get(WEBHOOK_SIGNATURE_HEADER), traceparent: headers.get("traceparent") });
    return respond(String(input));
  }) as typeof fetch;

  async function call(method: string, path: string, tok: string | null, body?: unknown, extra: Record<string, string> = {}) {
    const headers: Record<string, string> = { "content-type": "application/json", ...extra };
    if (tok) headers.authorization = `Bearer ${tok}`;
    const res = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, json: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
  }

  /** Run every queued message once; returns what was acked and retried. */
  async function drainOnce() {
    const batch = sent.splice(0, sent.length);
    const outcome: { acked: QueueMessage[]; retried: { body: QueueMessage; delaySeconds: number | undefined }[] } = { acked: [], retried: [] };
    const messages = batch.map((m, i) => ({
      id: String(i),
      timestamp: new Date(),
      body: m.body,
      attempts: m.attempts,
      ack: () => outcome.acked.push(m.body),
      retry: (o?: { delaySeconds?: number }) => outcome.retried.push({ body: m.body, delaySeconds: o?.delaySeconds }),
    })) as unknown as Message<QueueMessage>[];
    // As index.ts wires it: webhooks go through tracedFetch.
    await handleQueue({ messages }, { db: d1, queue, realtime, fetch: tracedFetch(fakeFetch), resolve, secretKey: () => state.secretKey(), installations, now });
    return outcome;
  }
  async function drain() {
    while (sent.length) await drainOnce();
  }

  /** Run every queued message through the DLQ consumer, as if each had thrown on every attempt. */
  async function drainDeadLetterQueue() {
    const batch = sent.splice(0, sent.length);
    const messages = batch.map((m, i) => ({ id: String(i), timestamp: new Date(), body: m.body, attempts: 1, ack() {}, retry() {} })) as unknown as Message<QueueMessage>[];
    await handleDeadLetterQueue({ messages }, { db: d1, queue, now });
  }

  return {
    app, raw, sent, realtime, posts, call, drain, drainOnce, drainDeadLetterQueue, state,
    drainOutbox: () => drainOutbox(d1, queue, now),
    pruneOutbox: () => pruneOutbox(d1, now()),
    setResponse: (fn: (url: string) => Response) => (respond = fn),
  };
}

let h: ReturnType<typeof harness>;
beforeEach(() => {
  h = harness();
});

describe("security headers", () => {
  it("answers JSON, refusals and unknown routes with the platform set", async () => {
    for (const [path, init] of [["/health", {}], ["/v1/events", { method: "POST" }], ["/nope", {}]] as const) {
      const res = await h.app.request(path, init);
      for (const [name, value] of Object.entries(SECURITY_HEADERS)) expect(res.headers.get(name), `${path} ${name}`).toBe(value);
    }
  });
});

describe("publish", () => {
  it("accepts, persists and enqueues a valid event", async () => {
    const e = ev("operate", ORG_A.id);
    const r = await h.call("POST", "/v1/events", await token({ app: "operate", org: ORG_A, scope: "events:publish" }), { events: [e] });
    expect(r.status).toBe(200);
    expect(r.json.accepted).toEqual([e.id]);
    const row = h.raw.prepare("SELECT orgid, type, publisher_app FROM events WHERE id = ?").get(e.id);
    expect(row).toMatchObject({ orgid: ORG_A.id, type: e.type, publisher_app: "operate" });
    expect(h.sent.map((m) => m.body)).toEqual([{ kind: "fanout", orgid: ORG_A.id, id: e.id }]);
  });

  it("is idempotent on (org, id)", async () => {
    const tok = await token({ app: "operate", org: ORG_A, scope: "events:publish" });
    const e = ev("operate", ORG_A.id);
    await h.call("POST", "/v1/events", tok, { events: [e] });
    const again = await h.call("POST", "/v1/events", tok, { events: [e] });
    expect(again.status).toBe(200);
    expect(again.json.accepted).toEqual([e.id]);
    expect(h.raw.prepare("SELECT count(*) AS n FROM events").get()).toMatchObject({ n: 1 });
    expect(h.sent).toHaveLength(1);
  });

  it("refuses an id another publisher already used", async () => {
    const e = ev("operate", ORG_A.id);
    await h.call("POST", "/v1/events", await token({ app: "operate", org: ORG_A, scope: "events:publish" }), { events: [e] });
    const other = { ...ev("stored", ORG_A.id), id: e.id };
    const r = await h.call("POST", "/v1/events", await token({ app: "stored", org: ORG_A, scope: "events:publish" }), { events: [other] });
    expect(r.status).toBe(409);
  });

  it("refuses a spoofed type or source", async () => {
    const tok = await token({ app: "marketer", org: ORG_A, scope: "events:publish" });
    const spoofType = ev("operate", ORG_A.id, { source: "adm://marketer" });
    const spoofSource = ev("marketer", ORG_A.id, { source: "adm://operate" });
    expect((await h.call("POST", "/v1/events", tok, { events: [spoofType] })).status).toBe(403);
    expect((await h.call("POST", "/v1/events", tok, { events: [spoofSource] })).status).toBe(403);
    expect(h.raw.prepare("SELECT count(*) AS n FROM events").get()).toMatchObject({ n: 0 });
  });

  it("refuses publishing into another org without consent, accepts with an active grant", async () => {
    const pub = await token({ app: "operate", org: ORG_A, scope: "events:publish" });
    const bare = ev("operate", ORG_B.id);
    expect((await h.call("POST", "/v1/events", pub, { events: [bare] })).status).toBe(403);

    const admin = await token({ app: "console", org: ORG_B, scope: "org:admin" });
    const grant = await h.call("POST", "/v1/consents", admin, { granteeOrgId: ORG_A.id, granteeApp: "operate", filter: "com.admetos.operate.*" });
    expect(grant.status).toBe(201);
    const consentid = String(grant.json.id);

    const withConsent = ev("operate", ORG_B.id, { consentid });
    const ok = await h.call("POST", "/v1/events", pub, { events: [withConsent] });
    expect(ok.status).toBe(200);
    expect(h.raw.prepare("SELECT orgid, publisher_org FROM events WHERE id = ?").get(withConsent.id)).toMatchObject({
      orgid: ORG_B.id,
      publisher_org: ORG_A.id,
    });

    // A grant for a different app, or a revoked grant, does not count.
    const stored = await token({ app: "stored", org: ORG_A, scope: "events:publish" });
    expect((await h.call("POST", "/v1/events", stored, { events: [ev("stored", ORG_B.id, { consentid })] })).status).toBe(403);
    expect((await h.call("DELETE", `/v1/consents/${consentid}`, admin)).status).toBe(204);
    expect((await h.call("POST", "/v1/events", pub, { events: [ev("operate", ORG_B.id, { consentid })] })).status).toBe(403);
  });

  it("requires a valid token and the events:publish scope", async () => {
    const e = ev("operate", ORG_A.id);
    expect((await h.call("POST", "/v1/events", null, { events: [e] })).status).toBe(401);
    const wrongAud = await token({ app: "operate", org: ORG_A, scope: "events:publish", aud: "stored" });
    expect((await h.call("POST", "/v1/events", wrongAud, { events: [e] })).status).toBe(401);
    // The app's own audience is not the bus's: an app token never publishes.
    const appToken = await token({ app: "operate", org: ORG_A, scope: "events:publish", aud: "urn:admetos:app:operate" });
    expect((await h.call("POST", "/v1/events", appToken, { events: [e] })).status).toBe(401);
    const noApp = await token({ app: null, org: ORG_A, scope: "events:publish" });
    expect((await h.call("POST", "/v1/events", noApp, { events: [e] })).status).toBe(401);
    const noScope = await token({ app: "operate", org: ORG_A, scope: "events:subscribe" });
    expect((await h.call("POST", "/v1/events", noScope, { events: [e] })).status).toBe(403);
  });

  it("rejects invalid and oversize envelopes", async () => {
    const tok = await token({ app: "operate", org: ORG_A, scope: "events:publish" });
    const e = ev("operate", ORG_A.id);
    expect((await h.call("POST", "/v1/events", tok, { events: [{ ...e, specversion: "0.3" }] })).status).toBe(400);
    expect((await h.call("POST", "/v1/events", tok, { events: [] })).status).toBe(400);
    expect((await h.call("POST", "/v1/events", tok, { events: Array.from({ length: 101 }, () => e) })).status).toBe(400);
    const big = { ...e, data: { blob: "x".repeat(70 * 1024) } };
    expect((await h.call("POST", "/v1/events", tok, { events: [big] })).status).toBe(400);
    expect(h.raw.prepare("SELECT count(*) AS n FROM events").get()).toMatchObject({ n: 0 });
  });
});

describe("cursor read", () => {
  it("returns only the caller's org, in arrival order, with type filter and cursor", async () => {
    const a = await token({ app: "operate", org: ORG_A, scope: "events:publish" });
    const b = await token({ app: "operate", org: ORG_B, scope: "events:publish" });
    const a1 = ev("operate", ORG_A.id);
    const a2 = ev("operate", ORG_A.id, { type: "com.admetos.operate.doc.updated" });
    const b1 = ev("operate", ORG_B.id);
    await h.call("POST", "/v1/events", a, { events: [a1, a2] });
    await h.call("POST", "/v1/events", b, { events: [b1] });

    const reader = await token({ app: "stored", org: ORG_A, scope: "events:subscribe" });
    const all = await h.call("GET", "/v1/events", reader);
    expect((all.json.events as EventEnvelope[]).map((e) => e.id)).toEqual([a1.id, a2.id]);

    const after = await h.call("GET", `/v1/events?after=${a1.id}`, reader);
    expect((after.json.events as EventEnvelope[]).map((e) => e.id)).toEqual([a2.id]);

    const typed = await h.call("GET", "/v1/events?type=com.admetos.operate.task.*", reader);
    expect((typed.json.events as EventEnvelope[]).map((e) => e.id)).toEqual([a1.id]);

    // Another org's id is not a cursor here.
    expect((await h.call("GET", `/v1/events?after=${b1.id}`, reader)).status).toBe(400);
    expect((await h.call("GET", "/v1/events", await token({ app: "stored", org: ORG_A, scope: "events:publish" }))).status).toBe(403);
  });
});

describe("activity", () => {
  /** The console's token: Accounts itself, as an app in the org, reading activity only. */
  const consoleToken = (org: OrgClaim, scope = "events:read") =>
    token({ app: "accounts", org: { ...org, role: "app" } as unknown as OrgClaim, scope, sub: "accounts" });

  it("lists the token's org newest first, summaries only", async () => {
    const a = await token({ app: "operate", org: ORG_A, scope: "events:publish" });
    const b = await token({ app: "operate", org: ORG_B, scope: "events:publish" });
    const a1 = ev("operate", ORG_A.id, { subject: "tsk_1", data: { title: "secret plan" } });
    const a2 = ev("operate", ORG_A.id, { type: "com.admetos.operate.task.completed", subject: "tsk_1" });
    const a3 = ev("operate", ORG_A.id, { subject: undefined, data: undefined, dataref: "https://r2.example/blob" });
    await h.call("POST", "/v1/events", a, { events: [a1, a2] });
    await h.call("POST", "/v1/events", a, { events: [a3] });
    await h.call("POST", "/v1/events", b, { events: [ev("operate", ORG_B.id)] });

    const res = await h.call("GET", "/v1/activity", await consoleToken(ORG_A));
    expect(res.status).toBe(200);
    const items = res.json.activity as Record<string, unknown>[];
    expect(items.map((i) => i.id)).toEqual([a3.id, a2.id, a1.id]);
    expect(items[1]).toEqual({ id: a2.id, type: a2.type, subject: "tsk_1", source: "adm://operate", time: a2.time, actortype: "user" });
    expect(items[0]!.subject).toBeNull();
    for (const i of items) expect(Object.keys(i).sort()).toEqual(["actortype", "id", "source", "subject", "time", "type"]);
    const text = JSON.stringify(res.json);
    for (const leak of ["secret plan", "r2.example", "usr_tester01"]) expect(text).not.toContain(leak);

    const limited = await h.call("GET", "/v1/activity?limit=1", await consoleToken(ORG_A));
    expect((limited.json.activity as { id: string }[]).map((i) => i.id)).toEqual([a3.id]);
    expect((await h.call("GET", "/v1/activity?limit=0", await consoleToken(ORG_A))).status).toBe(400);
    expect((await h.call("GET", "/v1/activity?limit=101", await consoleToken(ORG_A))).status).toBe(400);
  });

  it("needs events:read and reads only the token's org", async () => {
    await h.call("POST", "/v1/events", await token({ app: "operate", org: ORG_A, scope: "events:publish" }), { events: [ev("operate", ORG_A.id)] });
    expect((await h.call("GET", "/v1/activity", await token({ app: "stored", org: ORG_A, scope: "events:subscribe" }))).status).toBe(403);
    expect((await h.call("GET", "/v1/activity", null)).status).toBe(401);
    const other = await h.call("GET", "/v1/activity", await consoleToken(ORG_B));
    expect(other.json.activity).toEqual([]);
  });

  it("cannot read payloads or publish with the console's token", async () => {
    const tok = await consoleToken(ORG_A, "events:read realtime:subscribe");
    expect((await h.call("GET", "/v1/events", tok)).status).toBe(403);
    expect((await h.call("POST", "/v1/events", tok, { events: [ev("accounts", ORG_A.id, { actortype: "system", actorid: "accounts" })] })).status).toBe(403);
    const rt = await h.call("POST", "/v1/realtime/token", tok, { channels: [`org:${ORG_A.id}:events`] });
    expect(rt.status).toBe(200);
    expect((await h.call("POST", "/v1/realtime/token", tok, { channels: [`org:${ORG_B.id}:events`] })).status).toBe(403);
  });
});

describe("subscriptions", () => {
  it("refuses non-https and private endpoints", async () => {
    const tok = await token({ app: "stored", org: ORG_A, scope: "events:subscribe" });
    for (const endpoint of [
      "http://hooks.example.com/x",
      "https://localhost/x",
      "https://10.0.0.5/x",
      "https://169.254.169.254/latest",
      "https://192.168.1.10/x",
      "https://127.0.0.1/x",
      "https://[::1]/x",
      "https://[::ffff:10.0.0.1]/x",
      "https://2130706433/x",
      "https://user:pw@hooks.example.com/x",
    ]) {
      const r = await h.call("POST", "/v1/subscriptions", tok, { filter: "com.admetos.*", endpoint });
      expect(r.status, endpoint).toBe(400);
    }
    expect(checkWebhookEndpoint("https://hooks.example.com/admetos").ok).toBe(true);
  });

  it("creates, lists (without the secret) and deletes per org and app", async () => {
    const tok = await token({ app: "stored", org: ORG_A, scope: "events:subscribe" });
    const created = await h.call("POST", "/v1/subscriptions", tok, { filter: "com.admetos.operate.*", endpoint: "https://hooks.example.com/a" });
    expect(created.status).toBe(201);
    expect(String(created.json.secret)).toMatch(/^whsec_[0-9a-f]{64}$/);
    const list = await h.call("GET", "/v1/subscriptions", tok);
    expect(list.json.subscriptions).toEqual([expect.not.objectContaining({ secret: expect.anything() })]);

    const otherOrg = await token({ app: "stored", org: ORG_B, scope: "events:subscribe" });
    expect((await h.call("GET", "/v1/subscriptions", otherOrg)).json.subscriptions).toEqual([]);
    expect((await h.call("DELETE", `/v1/subscriptions/${created.json.id}`, otherOrg)).status).toBe(404);
    expect((await h.call("DELETE", `/v1/subscriptions/${created.json.id}`, tok)).status).toBe(204);
    expect((await h.call("GET", "/v1/subscriptions", tok)).json.subscriptions).toEqual([]);
  });
});

describe("queue consumer", () => {
  async function setup() {
    const sub = await token({ app: "stored", org: ORG_A, scope: "events:subscribe" });
    const match = await h.call("POST", "/v1/subscriptions", sub, { filter: "com.admetos.operate.task.*", endpoint: "https://hooks.example.com/match" });
    await h.call("POST", "/v1/subscriptions", sub, { filter: "com.admetos.govern.*", endpoint: "https://hooks.example.com/other" });
    const otherOrg = await token({ app: "stored", org: ORG_B, scope: "events:subscribe" });
    await h.call("POST", "/v1/subscriptions", otherOrg, { filter: "com.admetos.*", endpoint: "https://hooks.example.com/org-b" });
    const e = ev("operate", ORG_A.id);
    await h.call("POST", "/v1/events", await token({ app: "operate", org: ORG_A, scope: "events:publish" }), { events: [e] });
    return { e, secret: String(match.json.secret) };
  }

  it("delivers a verifiable signed webhook to matching subscriptions of the same org only", async () => {
    const { e, secret } = await setup();
    await h.drain();
    expect(h.posts.map((p) => p.url)).toEqual(["https://hooks.example.com/match"]);
    const post = h.posts[0]!;
    await expect(verifyWebhook(secret, post.body, post.signature)).resolves.toBeUndefined();
    await expect(verifyWebhook("whsec_wrong", post.body, post.signature)).rejects.toThrow();
    expect(JSON.parse(post.body)).toMatchObject({ id: e.id, orgid: ORG_A.id });
    expect(h.raw.prepare("SELECT ok, status, attempt FROM deliveries").all()).toEqual([
      expect.objectContaining({ ok: 1, status: 200, attempt: 1 }),
    ]);
  });

  it("carries the publish request's trace onto the webhook when the envelope has none", async () => {
    const sub = await token({ app: "stored", org: ORG_A, scope: "events:subscribe" });
    await h.call("POST", "/v1/subscriptions", sub, { filter: "com.admetos.operate.task.*", endpoint: "https://hooks.example.com/match" });
    const pub = await token({ app: "operate", org: ORG_A, scope: "events:publish" });
    const inbound = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
    // index.ts runs every request inside withTrace; this is that trace.
    const request = startTrace(inbound);
    const e = ev("operate", ORG_A.id);
    expect(e.traceparent).toBeUndefined();
    await runWithTrace("events", request, () => h.call("POST", "/v1/events", pub, { events: [e] }));
    await h.drain();
    const post = h.posts[0]!;
    const stamped = parseTraceparent(JSON.parse(post.body).traceparent);
    expect(stamped).toMatchObject({ traceId: request.traceId, parentId: request.spanId });
    const header = parseTraceparent(post.traceparent);
    expect(header?.traceId).toBe(request.traceId);
    expect(header?.parentId).not.toBe(request.spanId);
  });

  it("keeps an envelope's own traceparent and continues it on the webhook", async () => {
    const sub = await token({ app: "stored", org: ORG_A, scope: "events:subscribe" });
    await h.call("POST", "/v1/subscriptions", sub, { filter: "com.admetos.operate.task.*", endpoint: "https://hooks.example.com/match" });
    const own = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
    const e = ev("operate", ORG_A.id, { traceparent: own });
    const pub = await token({ app: "operate", org: ORG_A, scope: "events:publish" });
    await runWithTrace("events", startTrace(), () => h.call("POST", "/v1/events", pub, { events: [e] }));
    await h.drain();
    const post = h.posts[0]!;
    expect(JSON.parse(post.body).traceparent).toBe(own);
    const header = parseTraceparent(post.traceparent)!;
    expect(header.traceId).toBe("0af7651916cd43dd8448eb211c80319c");
    expect(header.parentId).not.toBe("b7ad6b7169203331");
  });

  it("publishes to the org and app realtime channels", async () => {
    const { e } = await setup();
    await h.drain();
    expect(h.realtime.messages.map((m) => m.channel).sort()).toEqual([`org:${ORG_A.id}:app:operate`, `org:${ORG_A.id}:events`]);
    expect(h.realtime.messages[0]!.data).toMatchObject({ id: e.id, type: e.type });
  });

  it("retries a failing endpoint with backoff and records each attempt", async () => {
    await setup();
    h.setResponse(() => new Response("down", { status: 500 }));
    await h.drainOnce(); // fanout
    const first = await h.drainOnce(); // deliver attempt 1
    expect(first.retried).toEqual([{ body: expect.objectContaining({ kind: "deliver" }), delaySeconds: 30 }]);
    expect(first.acked).toEqual([]);
    expect(h.raw.prepare("SELECT ok, status FROM deliveries").all()).toEqual([expect.objectContaining({ ok: 0, status: 500 })]);
  });

  it("does not fail the event when realtime fails", async () => {
    await setup();
    h.realtime.publish = async () => {
      throw new Error("ably down");
    };
    const fan = await h.drainOnce();
    expect(fan.retried).toEqual([]);
    expect(fan.acked).toHaveLength(1);
    await h.drain();
    expect(h.posts).toHaveLength(1);
  });
});

describe("realtime token", () => {
  it("issues for own-org channels and refuses another org's", async () => {
    const tok = await token({ app: "operate", org: ORG_A, scope: "realtime:subscribe" });
    const ok = await h.call("POST", "/v1/realtime/token", tok, { channels: [`org:${ORG_A.id}:events`] });
    expect(ok.status).toBe(200);
    expect(ok.json.token).toBeTruthy();
    const bad = await h.call("POST", "/v1/realtime/token", tok, { channels: [`org:${ORG_A.id}:events`, `org:${ORG_B.id}:events`] });
    expect(bad.status).toBe(403);
    const noScope = await token({ app: "operate", org: ORG_A, scope: "events:subscribe" });
    expect((await h.call("POST", "/v1/realtime/token", noScope, { channels: [`org:${ORG_A.id}:events`] })).status).toBe(403);
  });
});

describe("consent administration", () => {
  it("requires org:admin and an admin role", async () => {
    const body = { granteeOrgId: ORG_A.id, granteeApp: "operate", filter: "com.admetos.operate.*" };
    expect((await h.call("POST", "/v1/consents", await token({ app: "console", org: ORG_B, scope: "events:publish" }), body)).status).toBe(403);
    const member = { ...ORG_B, role: "member" as const };
    expect((await h.call("POST", "/v1/consents", await token({ app: "console", org: member, scope: "org:admin" }), body)).status).toBe(403);
  });
});

describe("transactional outbox", () => {
  const pubToken = () => token({ app: "operate", org: ORG_A, scope: "events:publish" });
  const outbox = () => h.raw.prepare("SELECT orgid, event_id, sent_at FROM outbox ORDER BY event_id").all();

  it("writes the outbox row with the event and marks it sent once enqueued", async () => {
    const e = ev("operate", ORG_A.id);
    await h.call("POST", "/v1/events", await pubToken(), { events: [e] });
    expect(outbox()).toEqual([{ orgid: ORG_A.id, event_id: e.id, sent_at: h.state.clock }]);
    expect(await h.drainOutbox()).toBe(0);
  });

  it("keeps an accepted event's fan-out when the queue send fails, and the cron sends it once", async () => {
    h.state.queueDown = true;
    const e = ev("operate", ORG_A.id);
    const r = await h.call("POST", "/v1/events", await pubToken(), { events: [e] });
    expect(r.status).toBe(200);
    expect(r.json.accepted).toEqual([e.id]);
    expect(h.sent).toEqual([]);
    expect(outbox()).toEqual([{ orgid: ORG_A.id, event_id: e.id, sent_at: null }]);

    h.state.queueDown = false;
    // A retried publish of the same event is a duplicate: it enqueues nothing.
    await h.call("POST", "/v1/events", await pubToken(), { events: [e] });
    expect(h.sent).toEqual([]);
    // The publishing request still holds the lease, so the cron leaves the row alone.
    expect(await h.drainOutbox()).toBe(0);

    h.state.clock += OUTBOX_LEASE_MS;
    expect(await h.drainOutbox()).toBe(1);
    expect(h.sent.map((m) => m.body)).toEqual([{ kind: "fanout", orgid: ORG_A.id, id: e.id }]);
    expect(outbox()).toEqual([{ orgid: ORG_A.id, event_id: e.id, sent_at: h.state.clock }]);

    h.state.clock += OUTBOX_LEASE_MS;
    expect(await h.drainOutbox()).toBe(0);
    expect(h.sent).toHaveLength(1);
  });

  it("leaves rows pending when the cron's own send fails, and retries after the lease", async () => {
    h.state.queueDown = true;
    const e = ev("operate", ORG_A.id);
    await h.call("POST", "/v1/events", await pubToken(), { events: [e] });
    h.state.clock += OUTBOX_LEASE_MS;
    await expect(h.drainOutbox()).rejects.toThrow(/queue unavailable/);
    expect(outbox()).toEqual([expect.objectContaining({ sent_at: null })]);

    h.state.queueDown = false;
    expect(await h.drainOutbox()).toBe(0); // the failed drain's lease is still held
    h.state.clock += OUTBOX_LEASE_MS;
    expect(await h.drainOutbox()).toBe(1);
    expect(h.sent).toHaveLength(1);
  });

  it("prunes sent rows after the retention window and never pending ones", async () => {
    const sentEvent = ev("operate", ORG_A.id);
    await h.call("POST", "/v1/events", await pubToken(), { events: [sentEvent] });
    h.state.queueDown = true;
    const pending = ev("operate", ORG_A.id);
    await h.call("POST", "/v1/events", await pubToken(), { events: [pending] });
    h.state.queueDown = false;

    h.state.clock += OUTBOX_RETENTION_MS - 1;
    expect(await h.pruneOutbox()).toBe(0);
    h.state.clock += 2;
    expect(await h.pruneOutbox()).toBe(1);
    expect(outbox()).toEqual([expect.objectContaining({ event_id: pending.id, sent_at: null })]);
    expect(h.raw.prepare("SELECT count(*) AS n FROM events").get()).toMatchObject({ n: 2 });
  });

  it("does not fan out again when an event is republished after its outbox row was pruned", async () => {
    const e = ev("operate", ORG_A.id);
    await h.call("POST", "/v1/events", await pubToken(), { events: [e] });
    expect(h.sent).toHaveLength(1);
    h.state.clock += OUTBOX_RETENTION_MS + 1;
    expect(await h.pruneOutbox()).toBe(1);

    const r = await h.call("POST", "/v1/events", await pubToken(), { events: [e] });
    expect(r.status).toBe(200);
    expect(h.sent).toHaveLength(1);
    expect(outbox()).toEqual([]);
    h.state.clock += OUTBOX_LEASE_MS;
    expect(await h.drainOutbox()).toBe(0);
  });

  it("does not write the event without its outbox row", async () => {
    const e = ev("operate", ORG_A.id);
    // Make the outbox insert fail inside the batch: the event insert must roll back with it.
    h.raw.exec("CREATE TRIGGER outbox_boom BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT, 'boom'); END");
    const r = await h.call("POST", "/v1/events", await pubToken(), { events: [e] });
    expect(r.status).toBe(500);
    expect(h.raw.prepare("SELECT count(*) AS n FROM events").get()).toMatchObject({ n: 0 });
  });
});

describe("webhook secrets at rest", () => {
  const subToken = () => token({ app: "stored", org: ORG_A, scope: "events:subscribe" });

  async function subscribeAndPublish() {
    const created = await h.call("POST", "/v1/subscriptions", await subToken(), {
      filter: "com.admetos.operate.*",
      endpoint: "https://hooks.example.com/a",
    });
    await h.call("POST", "/v1/events", await token({ app: "operate", org: ORG_A, scope: "events:publish" }), { events: [ev("operate", ORG_A.id)] });
    return { id: String(created.json.id), secret: String(created.json.secret) };
  }
  const stored = (id: string) => (h.raw.prepare("SELECT secret FROM subscriptions WHERE id = ?").get(id) as { secret: string }).secret;

  it("stores only a v1 ciphertext, and delivery signs with the original secret", async () => {
    const { id, secret } = await subscribeAndPublish();
    expect(stored(id)).toMatch(/^v1:[A-Za-z0-9+/=]+$/);
    expect(stored(id)).not.toContain(secret.slice(6));
    await h.drain();
    expect(h.posts).toHaveLength(1);
    await expect(verifyWebhook(secret, h.posts[0]!.body, h.posts[0]!.signature)).resolves.toBeUndefined();
  });

  it("keeps legacy plaintext rows working", async () => {
    const { id } = await subscribeAndPublish();
    h.raw.prepare("UPDATE subscriptions SET secret = ? WHERE id = ?").run("whsec_legacyplaintext", id);
    await h.drain();
    await expect(verifyWebhook("whsec_legacyplaintext", h.posts[0]!.body, h.posts[0]!.signature)).resolves.toBeUndefined();
  });

  it("refuses a ciphertext copied onto another subscription", async () => {
    const a = await subscribeAndPublish();
    const b = await h.call("POST", "/v1/subscriptions", await subToken(), { filter: "com.admetos.govern.*", endpoint: "https://hooks.example.com/b" });
    h.raw.prepare("UPDATE subscriptions SET secret = ? WHERE id = ?").run(stored(String(b.json.id)), a.id);
    await h.drainOnce(); // fanout
    const out = await h.drainOnce();
    expect(out.retried).toHaveLength(1);
    expect(h.posts).toEqual([]);
  });

  it("fails closed without the key: no subscription is created, no delivery is sent", async () => {
    const { id } = await subscribeAndPublish();
    h.state.secretKey = () => importSecretKey(undefined);
    const r = await h.call("POST", "/v1/subscriptions", await subToken(), { filter: "com.admetos.*", endpoint: "https://hooks.example.com/c" });
    expect(r.status).toBe(503);
    expect(h.raw.prepare("SELECT count(*) AS n FROM subscriptions").get()).toMatchObject({ n: 1 });

    await h.drainOnce(); // fanout needs no key
    expect((await h.drainOnce()).retried).toHaveLength(1);
    // Legacy plaintext rows fail closed too: a missing key is a misconfiguration, not a downgrade.
    h.raw.prepare("UPDATE subscriptions SET secret = ? WHERE id = ?").run("whsec_legacyplaintext", id);
    const eventId = (h.raw.prepare("SELECT id FROM events").get() as { id: string }).id;
    h.sent.push({ body: { kind: "deliver", orgid: ORG_A.id, eventId, subscriptionId: id }, attempts: 2 });
    expect((await h.drainOnce()).retried).toHaveLength(1);
    expect(h.posts).toEqual([]);
  });

  it("rejects a malformed key", async () => {
    await expect(importSecretKey("not base64!")).rejects.toThrow(/base64/);
    await expect(importSecretKey(btoa("short"))).rejects.toThrow(/32 bytes/);
    await expect(importSecretKey("")).rejects.toThrow(/not configured/);
  });
});

describe("actor check", () => {
  const publish = async (tok: string, extra: Partial<EventEnvelope>) =>
    (await h.call("POST", "/v1/events", tok, { events: [ev("operate", ORG_A.id, extra)] })).status;

  it("lets a user token publish only as that user, or as its own app for system events", async () => {
    const tok = await token({ app: "operate", org: ORG_A, scope: "events:publish" });
    expect(await publish(tok, { actortype: "user", actorid: "usr_tester01" })).toBe(200);
    expect(await publish(tok, { actortype: "user", actorid: "usr_someoneelse" })).toBe(403);
    expect(await publish(tok, { actortype: "agent", actorid: "usr_tester01" })).toBe(403);
    expect(await publish(tok, { actortype: "agent", actorid: "agt_madeup0001" })).toBe(403);
    expect(await publish(tok, { actortype: "system", actorid: "operate" })).toBe(200);
    expect(await publish(tok, { actortype: "system", actorid: "govern" })).toBe(403);
  });

  it("makes a delegated token publish as the acting agent, never as the user or the system", async () => {
    const tok = await token({ app: "operate", org: ORG_A, scope: "events:publish", act: { sub: "agt_helper0001" } });
    expect(await publish(tok, { actortype: "agent", actorid: "agt_helper0001" })).toBe(200);
    expect(await publish(tok, { actortype: "user", actorid: "usr_tester01" })).toBe(403);
    expect(await publish(tok, { actortype: "agent", actorid: "agt_other00001" })).toBe(403);
    expect(await publish(tok, { actortype: "system", actorid: "operate" })).toBe(403);
  });

  it("lets an installation's machine token publish only as its own app, as system", async () => {
    // Client credentials: sub is the client id, the org role is "app", no act, no sid.
    const machine = { ...ORG_A, role: "app" as const };
    const tok = await token({ app: "operate", org: machine, scope: "events:publish org:admin", sub: "cl_operate_web" });
    expect(await publish(tok, { actortype: "system", actorid: "operate" })).toBe(200);
    expect(await publish(tok, { actortype: "system", actorid: "govern" })).toBe(403);
    expect(await publish(tok, { actortype: "user", actorid: "cl_operate_web" })).toBe(403);
    expect(await publish(tok, { actortype: "user", actorid: "usr_tester01" })).toBe(403);
    // Even if a machine token carried org:admin, the app role is not an admin role.
    expect((await h.call("GET", "/v1/consents", tok)).status).toBe(403);
  });

  describe("an app's machine token with the agent's token attached", () => {
    const machineToken = (org: OrgClaim = ORG_A) => token({ app: "operate", org: { ...org, role: "app" }, scope: "events:publish", sub: "cl_operate_web" });
    const send = async (tok: string, events: EventEnvelope[], agent?: string) =>
      h.call("POST", "/v1/events", tok, { events }, agent === undefined ? {} : { [AGENT_TOKEN_HEADER]: agent });
    const agentEv = (extra: Partial<EventEnvelope> = {}) => ev("operate", ORG_A.id, { actortype: "agent", actorid: AGENT.id, ...extra });

    it("publishes as the agent the token names, and never stores the token", async () => {
      const at = await agentToken();
      const r = await send(await machineToken(), [agentEv(), ev("operate", ORG_A.id, { actortype: "system", actorid: "operate" })], at);
      expect(r.status).toBe(200);
      const rows = h.raw.prepare("SELECT envelope FROM events ORDER BY seq").all() as { envelope: string }[];
      expect(JSON.parse(rows[0]!.envelope)).toMatchObject({ actortype: "agent", actorid: AGENT.id });
      for (const row of rows) expect(row.envelope).not.toContain(at);
    });

    it("refuses an agent actor without the agent's token, naming the header", async () => {
      const r = await send(await machineToken(), [agentEv()]);
      expect(r.status).toBe(403);
      expect(String(r.json.error)).toContain(AGENT_TOKEN_HEADER);
    });

    it("refuses a token that does not verify for the publishing app, with 401 and nothing stored", async () => {
      const foreign = await generateKeyPair("EdDSA", { crv: "Ed25519" });
      const old = Math.floor(Date.now() / 1000) - 600;
      const bad = [
        await agentToken({ aud: appAudience("stored") }),
        await agentToken({ aud: EVENTS_AUDIENCE }),
        await agentToken({ iss: "https://evil.example.com" }),
        await agentToken({ typ: "JWT" }),
        await agentToken({ iat: old, exp: old + 300 }),
        await agentToken({ iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 }),
        await agentToken({ key: foreign.privateKey }),
        await agentToken({ sub: "agent:agt_someone0001" }),
        await token({ app: "operate", org: ORG_A, scope: "events:publish", aud: appAudience("operate") }),
        "not-a-jwt",
      ];
      for (const at of bad) {
        const r = await send(await machineToken(), [agentEv()], at);
        expect(r.status, at).toBe(401);
        expect(String(r.json.error)).toMatch(/^invalid agent token/);
      }
      expect(h.raw.prepare("SELECT count(*) AS n FROM events").get()).toMatchObject({ n: 0 });
    });

    it("accepts a token just past expiry, inside the small clock skew", async () => {
      const iat = Math.floor(Date.now() / 1000) - 310;
      expect((await send(await machineToken(), [agentEv()], await agentToken({ iat, exp: iat + 300 }))).status).toBe(200);
    });

    it("refuses another agent, another workspace, or an event outside the token's workspace", async () => {
      const at = await agentToken();
      const other = await send(await machineToken(), [agentEv({ actorid: "agt_other00001" })], at);
      expect(other.status).toBe(403);
      expect(String(other.json.error)).toContain(AGENT.id);
      const elsewhere = await send(await machineToken(), [agentEv()], await agentToken({ org: ORG_B }));
      expect(elsewhere.status).toBe(403);
      expect((await send(await machineToken(), [agentEv({ orgid: ORG_B.id })], at)).status).toBe(403);
    });

    it("refuses the header on a person's token, and with no agent event to vouch for", async () => {
      const at = await agentToken();
      const person = await token({ app: "operate", org: ORG_A, scope: "events:publish" });
      expect((await send(person, [ev("operate", ORG_A.id)], at)).status).toBe(400);
      expect((await send(await machineToken(), [ev("operate", ORG_A.id, { actortype: "system", actorid: "operate" })], at)).status).toBe(400);
    });

    it("fails closed when the bus has no agent token verifier", async () => {
      h = harness({ noAgentVerifier: true });
      expect((await send(await machineToken(), [agentEv()], await agentToken())).status).toBe(503);
      expect((await send(await machineToken(), [agentEv()])).status).toBe(403);
    });

    it("still refuses user actors from a machine token", async () => {
      const r = await send(await machineToken(), [agentEv(), ev("operate", ORG_A.id)], await agentToken());
      expect(r.status).toBe(403);
      expect(String(r.json.error)).toMatch(/^events\[1\]: an app's machine token cannot publish as a user/);
    });
  });

  it("uses the outermost act in a delegation chain", async () => {
    const tok = await token({ app: "operate", org: ORG_A, scope: "events:publish", act: { sub: "agt_latest0001", act: { sub: "agt_earlier001" } } });
    expect(await publish(tok, { actortype: "agent", actorid: "agt_latest0001" })).toBe(200);
    expect(await publish(tok, { actortype: "agent", actorid: "agt_earlier001" })).toBe(403);
  });

  it("refuses the whole batch when one event forges its actor", async () => {
    const tok = await token({ app: "operate", org: ORG_A, scope: "events:publish" });
    const good = ev("operate", ORG_A.id);
    const forged = ev("operate", ORG_A.id, { actorid: "usr_someoneelse" });
    const r = await h.call("POST", "/v1/events", tok, { events: [good, forged] });
    expect(r.status).toBe(403);
    expect(String(r.json.error)).toMatch(/^events\[1\]/);
    expect(h.raw.prepare("SELECT count(*) AS n FROM events").get()).toMatchObject({ n: 0 });
  });
});

describe("delivery-time SSRF re-check", () => {
  async function setup(endpoint = "https://hooks.example.com/a") {
    await h.call("POST", "/v1/subscriptions", await token({ app: "stored", org: ORG_A, scope: "events:subscribe" }), { filter: "com.admetos.*", endpoint });
    await h.call("POST", "/v1/events", await token({ app: "operate", org: ORG_A, scope: "events:publish" }), { events: [ev("operate", ORG_A.id)] });
    await h.drainOnce(); // fanout
  }
  const deliveries = () => h.raw.prepare("SELECT ok, status, error FROM deliveries").all() as { ok: number; status: number | null; error: string | null }[];

  for (const addrs of [
    ["10.0.0.1"],
    ["127.0.0.1"],
    ["169.254.169.254"],
    ["100.64.0.1"],
    ["224.0.0.1"],
    ["::1"],
    ["fe80::1"],
    ["fd00:ec2::254"],
    ["ff02::1"],
    ["::ffff:127.0.0.1"],
    ["93.184.216.34", "192.168.1.1"],
  ]) {
    it(`refuses a host that now resolves to ${addrs.join(", ")} and records it`, async () => {
      await setup();
      h.state.dns["hooks.example.com"] = addrs;
      const out = await h.drainOnce();
      expect(out.acked).toHaveLength(1);
      expect(out.retried).toEqual([]);
      expect(h.posts).toEqual([]);
      expect(deliveries()).toEqual([{ ok: 0, status: null, error: expect.stringMatching(/^refused: .*non-public address/) }]);
    });
  }

  it("retries when the lookup fails or the name does not resolve, without posting", async () => {
    await setup();
    h.state.dns["hooks.example.com"] = new Error("DoH HTTP 503");
    const first = await h.drainOnce();
    expect(first.retried).toHaveLength(1);
    expect(deliveries()[0]).toMatchObject({ ok: 0, error: expect.stringMatching(/dns lookup failed.*DoH HTTP 503/) });

    h.sent.push({ body: first.retried[0]!.body, attempts: 2 });
    h.state.dns["hooks.example.com"] = [];
    expect((await h.drainOnce()).retried).toHaveLength(1);
    expect(deliveries()[1]).toMatchObject({ ok: 0, error: expect.stringMatching(/does not resolve/) });
    expect(h.posts).toEqual([]);
  });

  it("delivers to a host that resolves only to public addresses", async () => {
    await setup();
    h.state.dns["hooks.example.com"] = ["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"];
    expect((await h.drainOnce()).acked).toHaveLength(1);
    expect(h.posts).toHaveLength(1);
  });

  it("refuses redirects without following them", async () => {
    await setup();
    h.setResponse(() => new Response(null, { status: 302, headers: { location: "https://169.254.169.254/latest" } }));
    const out = await h.drainOnce();
    expect(out.acked).toHaveLength(1);
    expect(h.posts.map((p) => p.url)).toEqual(["https://hooks.example.com/a"]);
    expect(deliveries()).toEqual([{ ok: 0, status: 302, error: expect.stringMatching(/^refused: .*redirects are not followed/) }]);
  });

  it("classifies addresses", () => {
    for (const a of ["93.184.216.34", "1.1.1.1", "2606:4700:4700::1111", "2a00:1450:4001:80b::200e", "2002:5db8:d822::1"]) {
      expect(isPrivateAddress(a), a).toBe(false);
    }
    for (const a of [
      "0.0.0.0", "10.1.2.3", "100.127.255.255", "127.0.0.1", "169.254.169.254", "172.16.0.1", "192.168.0.1", "198.51.100.7", "255.255.255.255",
      "::", "::1", "::ffff:a00:1", "::ffff:10.0.0.1", "::10.0.0.1", "64:ff9b::a00:1", "fc00::1", "fd12:3456::1", "fe80::1%eth0", "fec0::1",
      "ff02::1", "2001:db8::1", "2001:0:4136:e378::1", "2002:a00:1::1", "100::1", "not-an-ip", "1:2:3:4:5:6:7:8:9", "1::2::3",
    ]) {
      expect(isPrivateAddress(a), a).toBe(true);
    }
  });
});

describe("DNS-over-HTTPS resolver", () => {
  function fakeDoh(answers: Record<string, unknown>) {
    const calls: { url: string; accept: string | null }[] = [];
    const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push({ url: String(input), accept: new Headers(init?.headers).get("accept") });
      const body = answers[url.searchParams.get("type")!];
      return body instanceof Response ? body : Response.json(body);
    }) as typeof fetch;
    return { f, calls };
  }

  it("returns A and AAAA addresses and ignores CNAMEs", async () => {
    const { f, calls } = fakeDoh({
      A: { Status: 0, Answer: [{ type: 5, data: "edge.example.net." }, { type: 1, data: "93.184.216.34" }] },
      AAAA: { Status: 0, Answer: [{ type: 28, data: "2606:2800:220:1::1" }] },
    });
    expect(await dohResolver(f)("hooks.example.com")).toEqual(["93.184.216.34", "2606:2800:220:1::1"]);
    expect(calls.map((c) => c.url).sort()).toEqual([
      "https://cloudflare-dns.com/dns-query?name=hooks.example.com&type=A",
      "https://cloudflare-dns.com/dns-query?name=hooks.example.com&type=AAAA",
    ]);
    expect(calls.every((c) => c.accept === "application/dns-json")).toBe(true);
  });

  it("treats NXDOMAIN as no addresses and other failures as errors", async () => {
    expect(await dohResolver(fakeDoh({ A: { Status: 3 }, AAAA: { Status: 3 } }).f)("gone.example.com")).toEqual([]);
    await expect(dohResolver(fakeDoh({ A: { Status: 2 }, AAAA: { Status: 0 } }).f)("x.example.com")).rejects.toThrow(/status 2/);
    await expect(
      dohResolver(fakeDoh({ A: new Response("no", { status: 502 }), AAAA: { Status: 0 } }).f)("x.example.com"),
    ).rejects.toThrow(/HTTP 502/);
  });
});

describe("the shared graph", () => {
  const TASK = "urn:admetos:operate:task:t1";
  const CALL = "urn:admetos:podium:call:c1";
  const CONTACT = "urn:admetos:scalar:contact:p1";
  const at = (s: number) => new Date(Date.UTC(2026, 11, 7, 12, 0, s)).toISOString();

  function objEvent(app: string, orgid: string, subject: string, type: string, time: string, data?: unknown) {
    return ev(app, orgid, { type: `com.admetos.${app}.${type}`, subject, time, ...(data === undefined ? { data: undefined } : { data: data as Record<string, unknown> }) });
  }
  const pub = (app: string, org = ORG_A) => token({ app, org, scope: "events:publish" });
  const reader = (org = ORG_A, scope = "events:read") => token({ app: "accounts", org, scope });
  async function publish(app: string, e: EventEnvelope, org = ORG_A) {
    const r = await h.call("POST", "/v1/events", await pub(app, org), { events: [e] });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
  }
  const object = async (urn: string, org = ORG_A) => h.call("GET", `/v1/objects/${urn}`, await reader(org));
  const links = async (query: string, org = ORG_A) => h.call("GET", `/v1/links?${query}`, await reader(org));

  it("keeps the newest card per record, by event time, whatever the arrival order", async () => {
    await publish("operate", objEvent("operate", ORG_A.id, TASK, "task.updated", at(2), { object: { is: "work", title: "Second", state: "active" } }));
    await publish("operate", objEvent("operate", ORG_A.id, TASK, "task.created", at(1), { object: { is: "work", title: "First", state: "open" } }));
    let r = await object(TASK);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ urn: TASK, app: "operate", kind: "task", card: { is: "work", title: "Second", state: "active" }, time: at(2) });
    await publish("operate", objEvent("operate", ORG_A.id, TASK, "task.updated", at(3), { object: { is: "work", title: "Third", state: "done" } }));
    r = await object(TASK);
    expect((r.json.card as { title: string }).title).toBe("Third");
  });

  it("is the workspace's: another org never sees a card or a link", async () => {
    await publish("operate", objEvent("operate", ORG_A.id, TASK, "task.created", at(1), { object: { is: "work", title: "Acme only", state: "open" }, links: [{ rel: "from", urn: CALL }] }));
    expect((await object(TASK, ORG_B)).status).toBe(404);
    const l = await links(`urn=${CALL}`, ORG_B);
    expect(l.json).toMatchObject({ outgoing: [], incoming: [] });
    // The same URN in org B is org B's own record.
    await publish("operate", objEvent("operate", ORG_B.id, TASK, "task.created", at(1), { object: { is: "work", title: "Globex", state: "open" } }), ORG_B);
    expect(((await object(TASK, ORG_B)).json.card as { title: string }).title).toBe("Globex");
    expect(((await object(TASK)).json.card as { title: string }).title).toBe("Acme only");
  });

  it("refuses to index a card an app publishes about another app's record, and still accepts the event", async () => {
    const spoof = objEvent("operate", ORG_A.id, CONTACT, "task.updated", at(1), { object: { is: "person", title: "Spoofed" }, links: [{ rel: "about", urn: TASK }] });
    await publish("operate", spoof);
    expect(h.raw.prepare("SELECT id FROM events WHERE id = ?").get(spoof.id)).toBeTruthy();
    expect((await object(CONTACT)).status).toBe(404);
    expect((await links(`urn=${TASK}`)).json.incoming).toEqual([]);
    // A delete about another app's record drops nothing either.
    await publish("scalar", objEvent("scalar", ORG_A.id, CONTACT, "contact.created", at(1), { object: { is: "person", title: "Ada" } }));
    await publish("operate", objEvent("operate", ORG_A.id, CONTACT, "task.deleted", at(2)));
    expect(((await object(CONTACT)).json.card as { title: string }).title).toBe("Ada");
  });

  it("indexes nothing from invalid object data, but accepts the event", async () => {
    const bad = objEvent("operate", ORG_A.id, TASK, "task.created", at(1), { object: { is: "work", title: "No state" }, links: [{ rel: "from", urn: CALL }] });
    await publish("operate", bad);
    expect(h.raw.prepare("SELECT id FROM events WHERE id = ?").get(bad.id)).toBeTruthy();
    expect((await object(TASK)).status).toBe(404);
    expect((await links(`urn=${TASK}`)).json.outgoing).toEqual([]);
    // A subject that is not a URN, or none at all, indexes nothing.
    await publish("operate", ev("operate", ORG_A.id, { subject: "task-1", data: { object: { is: "work", title: "x", state: "open" } } }));
    expect(h.raw.prepare("SELECT count(*) AS n FROM objects").get()).toEqual({ n: 0 });
  });

  it("answers backlinks with the other record's card, and pages both directions", async () => {
    await publish("podium", objEvent("podium", ORG_A.id, CALL, "call.ended", at(1), { object: { is: "meeting", title: "Weekly sync" } }));
    await publish("operate", objEvent("operate", ORG_A.id, TASK, "task.created", at(2), {
      object: { is: "work", title: "Send the deck", state: "open" },
      links: [
        { rel: "from", urn: CALL, is: "meeting", title: "Weekly" },
        { rel: "about", urn: CONTACT, is: "person", title: "Ada" },
      ],
    }));
    const out = await links(`urn=${TASK}`);
    expect(out.status).toBe(200);
    expect(out.json.outgoing).toEqual([
      expect.objectContaining({ rel: "about", urn: CONTACT, is: "person", title: "Ada" }),
      expect.objectContaining({ rel: "from", urn: CALL, is: "meeting", title: "Weekly", object: { is: "meeting", title: "Weekly sync" } }),
    ]);
    expect((out.json.outgoing as { object?: unknown }[])[0]!.object).toBeUndefined();
    const back = await links(`urn=${CALL}`);
    expect(back.json.incoming).toEqual([expect.objectContaining({ rel: "from", urn: TASK, object: { is: "work", title: "Send the deck", state: "open" } })]);
    expect(back.json.outgoing).toEqual([]);

    // Pages: one at a time in one direction, then the cursor runs out.
    const first = await links(`urn=${TASK}&direction=outgoing&limit=1`);
    expect((first.json.outgoing as { urn: string }[]).map((l) => l.urn)).toEqual([CONTACT]);
    expect(first.json.incoming).toBeUndefined();
    const cursor = (first.json.next as { outgoing: string }).outgoing;
    const second = await links(`urn=${TASK}&direction=outgoing&limit=1&after=${cursor}`);
    expect((second.json.outgoing as { urn: string }[]).map((l) => l.urn)).toEqual([CALL]);
    expect((second.json.next as { outgoing: string | null }).outgoing).toBeNull();
    expect((await links(`urn=${TASK}&after=${cursor}`)).status).toBe(400);
    expect((await links(`urn=${TASK}&direction=outgoing&after=garbage`)).status).toBe(400);
    expect((await links("urn=not-a-urn")).status).toBe(400);
  });

  it("a newer statement of a link replaces its hint; an older one does not", async () => {
    await publish("operate", objEvent("operate", ORG_A.id, TASK, "task.updated", at(5), { links: [{ rel: "from", urn: CALL, title: "New" }] }));
    await publish("operate", objEvent("operate", ORG_A.id, TASK, "task.updated", at(4), { links: [{ rel: "from", urn: CALL, title: "Old" }] }));
    expect((await links(`urn=${TASK}&direction=outgoing`)).json.outgoing).toEqual([expect.objectContaining({ title: "New", time: at(5) })]);
  });

  it("a delete drops the card and its outgoing links, keeps incoming ones, and cannot be undone by an older event", async () => {
    await publish("operate", objEvent("operate", ORG_A.id, TASK, "task.created", at(1), { object: { is: "work", title: "Doomed", state: "open" }, links: [{ rel: "from", urn: CALL }] }));
    await publish("scalar", objEvent("scalar", ORG_A.id, CONTACT, "contact.updated", at(1), { object: { is: "person", title: "Ada" }, links: [{ rel: "about", urn: TASK }] }));
    await publish("operate", objEvent("operate", ORG_A.id, TASK, "task.deleted", at(3)));
    expect((await object(TASK)).status).toBe(404);
    const l = await links(`urn=${TASK}`);
    expect(l.json.outgoing).toEqual([]);
    // Scalar's statement about the task is Scalar's; it stays, now without a card for the task.
    expect(l.json.incoming).toEqual([expect.objectContaining({ rel: "about", urn: CONTACT })]);
    expect((await links(`urn=${CONTACT}`)).json.outgoing).toEqual([expect.not.objectContaining({ object: expect.anything() })]);

    // An update stamped before the delete, arriving after it, brings back nothing.
    await publish("operate", objEvent("operate", ORG_A.id, TASK, "task.updated", at(2), { object: { is: "work", title: "Zombie", state: "open" }, links: [{ rel: "from", urn: CALL }] }));
    expect((await object(TASK)).status).toBe(404);
    expect((await links(`urn=${TASK}&direction=outgoing`)).json.outgoing).toEqual([]);
    // A record recreated after its delete is live again.
    await publish("operate", objEvent("operate", ORG_A.id, TASK, "task.created", at(4), { object: { is: "work", title: "Back", state: "open" } }));
    expect(((await object(TASK)).json.card as { title: string }).title).toBe("Back");
  });

  it("is read with events:read, like activity", async () => {
    await publish("operate", objEvent("operate", ORG_A.id, TASK, "task.created", at(1), { object: { is: "work", title: "T", state: "open" } }));
    expect((await h.call("GET", `/v1/objects/${TASK}`, await reader(ORG_A, "events:subscribe"))).status).toBe(403);
    expect((await h.call("GET", `/v1/links?urn=${TASK}`, await reader(ORG_A, "events:publish"))).status).toBe(403);
    expect((await h.call("GET", `/v1/objects/${TASK}`, null)).status).toBe(401);
    expect((await h.call("GET", "/v1/objects/urn:admetos:operate", await reader())).status).toBe(400);
  });

  it("a duplicate publish re-indexes nothing new", async () => {
    const e = objEvent("operate", ORG_A.id, TASK, "task.created", at(1), { object: { is: "work", title: "Once", state: "open" } });
    await publish("operate", e);
    await publish("operate", objEvent("operate", ORG_A.id, TASK, "task.updated", at(2), { object: { is: "work", title: "Twice", state: "open" } }));
    await publish("operate", e);
    expect(((await object(TASK)).json.card as { title: string }).title).toBe("Twice");
  });
});

describe("installations", () => {
  const subTok = (app = "stored", org: OrgClaim = ORG_A) => token({ app, org, scope: "events:subscribe" });
  const machine = (app: string, scope: string) => token({ app, org: { ...ORG_A, role: "app" }, scope, sub: `cl_${app}_web` });
  const subRow = (id: string) => h.raw.prepare("SELECT disabled_at, disabled_reason FROM subscriptions WHERE id = ?").get(id) as { disabled_at: number | null; disabled_reason: string | null };

  async function subscribeAndPublish(filter = "com.admetos.operate.*") {
    const created = await h.call("POST", "/v1/subscriptions", await subTok(), { filter, endpoint: "https://hooks.example.com/a" });
    expect(created.status).toBe(201);
    await h.call("POST", "/v1/events", await token({ app: "operate", org: ORG_A, scope: "events:publish" }), { events: [ev("operate", ORG_A.id)] });
    return String(created.json.id);
  }

  it("stops delivery the moment the workspace removes the app, including deliveries already queued", async () => {
    const id = await subscribeAndPublish();
    await h.drainOnce(); // fanout: the delivery is on the queue
    expect(h.sent.map((m) => m.body.kind)).toEqual(["deliver"]);
    h.state.installs.delete(`${ORG_A.id}/stored`);
    const out = await h.drainOnce();
    expect(out.acked).toHaveLength(1);
    expect(h.posts).toEqual([]);
    expect(subRow(id)).toMatchObject({ disabled_reason: "uninstalled" });
    // Nothing is owed to an app that was removed, so nothing is dead-lettered either.
    expect(h.raw.prepare("SELECT count(*) AS n FROM dead_letters").get()).toMatchObject({ n: 0 });
  });

  it("fans out to no app that is no longer installed, and turns its subscriptions off", async () => {
    const id = await subscribeAndPublish();
    h.state.installs.delete(`${ORG_A.id}/stored`);
    await h.drainOnce(); // fanout
    expect(h.sent).toEqual([]);
    expect(subRow(id)).toMatchObject({ disabled_reason: "uninstalled" });
  });

  it("refuses a removed app's tokens: no publishing with a machine token, no subscribing, no reading the log", async () => {
    h.state.installs.delete(`${ORG_A.id}/operate`);
    const pub = await h.call("POST", "/v1/events", await machine("operate", "events:publish"), {
      events: [ev("operate", ORG_A.id, { actortype: "system", actorid: "operate" })],
    });
    expect(pub.status).toBe(403);
    expect(pub.json.error).toBe("operate is not installed in this workspace");
    const sub = await h.call("POST", "/v1/subscriptions", await machine("operate", "events:subscribe"), { filter: "com.admetos.*", endpoint: "https://hooks.example.com/a" });
    expect(sub.status).toBe(403);
    expect((await h.call("GET", "/v1/events", await machine("operate", "events:subscribe"))).status).toBe(403);
    // The same app's subscriptions in another org, where it is installed, are untouched.
    expect((await h.call("POST", "/v1/subscriptions", await subTok("operate", ORG_B), { filter: "com.admetos.*", endpoint: "https://hooks.example.com/b" })).status).toBe(201);
  });

  it("refuses a machine token whose installation no longer grants events:publish", async () => {
    h.state.installs.set(`${ORG_A.id}/operate`, { scopes: ["events:subscribe"], subscribes: ["com.admetos.*"] });
    const r = await h.call("POST", "/v1/events", await machine("operate", "events:publish"), {
      events: [ev("operate", ORG_A.id, { actortype: "system", actorid: "operate" })],
    });
    expect(r.status).toBe(403);
  });

  it("fails closed when Accounts cannot be asked", async () => {
    await subscribeAndPublish();
    h.state.accountsDown = true;
    expect((await h.call("POST", "/v1/subscriptions", await subTok(), { filter: "com.admetos.*", endpoint: "https://hooks.example.com/c" })).status).toBe(503);
    const pub = await h.call("POST", "/v1/events", await machine("operate", "events:publish"), {
      events: [ev("operate", ORG_A.id, { actortype: "system", actorid: "operate" })],
    });
    expect(pub.status).toBe(503);
    const fan = await h.drainOnce();
    expect(fan.retried).toHaveLength(1);
    expect(h.posts).toEqual([]);

    h.state.accountsDown = false;
    h.sent.push({ body: fan.retried[0]!.body, attempts: 2 });
    await h.drainOnce(); // fanout, now answered
    h.state.accountsDown = true;
    const del = await h.drainOnce();
    expect(del.retried).toHaveLength(1);
    expect(h.posts).toEqual([]);
  });

  it("keeps a reinstalled app's subscriptions off until it enables them", async () => {
    const id = await subscribeAndPublish();
    const grant = h.state.installs.get(`${ORG_A.id}/stored`)!;
    h.state.installs.delete(`${ORG_A.id}/stored`);
    await h.drain();
    h.state.installs.set(`${ORG_A.id}/stored`, grant);

    const listed = await h.call("GET", "/v1/subscriptions", await subTok());
    expect(listed.json.subscriptions).toEqual([expect.objectContaining({ id, status: "disabled", disabledReason: "uninstalled" })]);
    const enabled = await h.call("POST", `/v1/subscriptions/${id}/enable`, await subTok());
    expect(enabled.status).toBe(200);
    expect(enabled.json).toMatchObject({ id, status: "active", disabledReason: null });

    await h.call("POST", "/v1/events", await token({ app: "operate", org: ORG_A, scope: "events:publish" }), { events: [ev("operate", ORG_A.id)] });
    await h.drain();
    expect(h.posts).toHaveLength(1);
  });

  it("turns off a subscription the installation no longer grants, when the manifest narrows", async () => {
    const id = await subscribeAndPublish();
    h.state.installs.set(`${ORG_A.id}/stored`, { scopes: ["events:subscribe"], subscribes: ["com.admetos.govern.*"] });
    await h.drain();
    expect(h.posts).toEqual([]);
    expect(subRow(id)).toMatchObject({ disabled_reason: "not_granted" });
    expect((await h.call("POST", `/v1/subscriptions/${id}/enable`, await subTok())).status).toBe(403);
  });

  it("asks Accounts once per app and org in a queue batch", async () => {
    await h.call("POST", "/v1/subscriptions", await subTok(), { filter: "com.admetos.operate.*", endpoint: "https://hooks.example.com/a" });
    await h.call("POST", "/v1/subscriptions", await subTok(), { filter: "com.admetos.operate.task.*", endpoint: "https://hooks.example.com/b" });
    await h.call("POST", "/v1/events", await token({ app: "operate", org: ORG_A, scope: "events:publish" }), { events: [ev("operate", ORG_A.id)] });
    h.state.lookups = 0;
    await h.drainOnce(); // fanout: two subscriptions of one app
    expect(h.state.lookups).toBe(1);
  });
});

describe("least privilege for subscribers", () => {
  const install = (app: string, subscribes: string[], org = ORG_A.id) => h.state.installs.set(`${org}/${app}`, { scopes: ["events:subscribe"], subscribes });
  const subscribe = async (app: string, filter: string) =>
    h.call("POST", "/v1/subscriptions", await token({ app, org: ORG_A, scope: "events:subscribe" }), { filter, endpoint: "https://hooks.example.com/a" });

  it("lets an app subscribe only inside what it declared and the workspace granted, first-party apps included", async () => {
    install("govern", ["com.admetos.operate.task.*", "com.admetos.stored.memory.created"]);
    expect((await subscribe("govern", "com.admetos.operate.task.*")).status).toBe(201);
    expect((await subscribe("govern", "com.admetos.operate.task.completed")).status).toBe(201);
    expect((await subscribe("govern", "com.admetos.stored.memory.created")).status).toBe(201);

    for (const filter of ["com.admetos.operate.*", "com.admetos.*", "com.admetos.stored.memory.*", "com.admetos.podium.call.ended"]) {
      const r = await subscribe("govern", filter);
      expect(r.status, filter).toBe(403);
      expect(r.json.error).toBe(
        `govern may not receive ${filter}: subscribe only to types the app's manifest declares and this workspace granted at install (com.admetos.operate.task.*, com.admetos.stored.memory.created)`,
      );
      expect(r.json.granted).toEqual(["com.admetos.operate.task.*", "com.admetos.stored.memory.created"]);
    }
  });

  it("refuses an installed app that was granted no event types, and an app that is not installed", async () => {
    install("notes", []);
    expect((await subscribe("notes", "com.admetos.operate.*")).json.error).toMatch(/granted at install \(no event types\)$/);
    const r = await subscribe("strangers", "com.admetos.operate.*");
    expect(r.status).toBe(403);
    expect(r.json.error).toBe("strangers is not installed in this workspace");
  });

  it("bounds the cursor read by the same grant", async () => {
    const pub = await token({ app: "operate", org: ORG_A, scope: "events:publish" });
    const task = ev("operate", ORG_A.id);
    const doc = ev("operate", ORG_A.id, { type: "com.admetos.operate.doc.updated" });
    await h.call("POST", "/v1/events", pub, { events: [task, doc] });
    install("govern", ["com.admetos.operate.task.*"]);
    const reader = await token({ app: "govern", org: ORG_A, scope: "events:subscribe" });
    expect(((await h.call("GET", "/v1/events", reader)).json.events as EventEnvelope[]).map((e) => e.id)).toEqual([task.id]);
    expect((await h.call("GET", "/v1/events?type=com.admetos.operate.task.created", reader)).status).toBe(200);
    expect((await h.call("GET", "/v1/events?type=com.admetos.operate.*", reader)).status).toBe(403);
    install("notes", []);
    expect((await h.call("GET", "/v1/events", await token({ app: "notes", org: ORG_A, scope: "events:subscribe" }))).status).toBe(403);
  });

  it("leaves activity and the shared graph as they are", async () => {
    const reader = await token({ app: "strangers", org: ORG_A, scope: "events:read" });
    expect((await h.call("GET", "/v1/activity", reader)).status).toBe(200);
    expect((await h.call("GET", `/v1/links?urn=${encodeURIComponent("urn:admetos:operate:task:t1")}`, reader)).status).toBe(200);
    expect((await h.call("GET", `/v1/objects/${encodeURIComponent("urn:admetos:operate:task:t1")}`, reader)).status).toBe(404);
  });
});

describe("failed deliveries", () => {
  const subTok = (app = "stored", org: OrgClaim = ORG_A) => token({ app, org, scope: "events:subscribe" });
  const publish = async (n = 1) => {
    const events = Array.from({ length: n }, () => ev("operate", ORG_A.id));
    await h.call("POST", "/v1/events", await token({ app: "operate", org: ORG_A, scope: "events:publish" }), { events });
    return events;
  };
  const subscribe = async () =>
    String((await h.call("POST", "/v1/subscriptions", await subTok(), { filter: "com.admetos.operate.*", endpoint: "https://hooks.example.com/a" })).json.id);
  /** Mark every queued delivery as on its last attempt, then run the batch. */
  const lastAttempt = async () => {
    for (const m of h.sent) if (m.body.kind === "deliver") m.attempts = MAX_DELIVERY_ATTEMPTS;
    return h.drainOnce();
  };
  const subRow = (id: string) =>
    h.raw.prepare("SELECT disabled_reason, consecutive_failures, failing_since FROM subscriptions WHERE id = ?").get(id) as {
      disabled_reason: string | null;
      consecutive_failures: number;
      failing_since: number | null;
    };

  it("retries up to the last attempt, then records a dead letter only the subscribing app can see", async () => {
    const id = await subscribe();
    const [e] = await publish();
    h.setResponse(() => new Response("down", { status: 500 }));
    await h.drainOnce(); // fanout
    for (let attempt = 1; attempt < MAX_DELIVERY_ATTEMPTS; attempt++) {
      const out = await h.drainOnce();
      expect(out.retried, `attempt ${attempt}`).toHaveLength(1);
      h.sent.push({ body: out.retried[0]!.body, attempts: attempt + 1 });
    }
    const last = await h.drainOnce();
    expect(last.acked).toHaveLength(1);
    expect(last.retried).toEqual([]);
    expect(h.posts).toHaveLength(MAX_DELIVERY_ATTEMPTS);

    const list = await h.call("GET", "/v1/failed-deliveries", await subTok());
    expect(list.status).toBe(200);
    expect(list.json.failures).toEqual([
      expect.objectContaining({ id: expect.stringMatching(/^dl_\d+$/), subscriptionId: id, eventId: e!.id, type: e!.type, attempts: 5, status: 500, error: "HTTP 500", redeliveredAt: null }),
    ]);
    expect((await h.call("GET", `/v1/failed-deliveries?subscription=${id}`, await subTok())).json.failures).toHaveLength(1);
    expect((await h.call("GET", "/v1/failed-deliveries", await subTok("operate"))).json.failures).toEqual([]);
    expect((await h.call("GET", "/v1/failed-deliveries", await subTok("stored", ORG_B))).json.failures).toEqual([]);
    expect(subRow(id)).toMatchObject({ disabled_reason: null, consecutive_failures: 1 });
  });

  it("dead-letters at once a failure retrying cannot fix", async () => {
    await subscribe();
    await publish();
    h.setResponse(() => new Response("gone", { status: 410 }));
    await h.drainOnce(); // fanout
    expect((await h.drainOnce()).acked).toHaveLength(1);
    const list = await h.call("GET", "/v1/failed-deliveries", await subTok());
    expect(list.json.failures).toEqual([expect.objectContaining({ attempts: 1, status: 410, error: "HTTP 410" })]);
  });

  it("redelivers on request with fresh retries, and a success clears the dead letter and the failure count", async () => {
    const id = await subscribe();
    await publish();
    h.setResponse(() => new Response("down", { status: 503 }));
    await h.drainOnce(); // fanout
    await lastAttempt();
    const [failure] = (await h.call("GET", "/v1/failed-deliveries", await subTok())).json.failures as { id: string }[];

    expect((await h.call("POST", `/v1/failed-deliveries/${failure!.id}/redeliver`, await subTok("operate"))).status).toBe(404);
    const r = await h.call("POST", `/v1/failed-deliveries/${failure!.id}/redeliver`, await subTok());
    expect(r.status).toBe(202);
    expect(r.json.redelivered).toEqual([failure!.id]);
    expect(h.sent).toEqual([{ body: expect.objectContaining({ kind: "deliver", subscriptionId: id }), attempts: 1 }]);
    expect((await h.call("GET", "/v1/failed-deliveries", await subTok())).json.failures).toEqual([expect.objectContaining({ redeliveredAt: h.state.clock })]);

    h.setResponse(() => new Response("ok"));
    await h.drain();
    expect((await h.call("GET", "/v1/failed-deliveries", await subTok())).json.failures).toEqual([]);
    expect(subRow(id)).toMatchObject({ consecutive_failures: 0, failing_since: null });
  });

  it("redelivers a subscription's outstanding failures in one call", async () => {
    const id = await subscribe();
    await publish(3);
    h.setResponse(() => new Response("down", { status: 500 }));
    await h.drainOnce(); // fanout
    await lastAttempt();
    const r = await h.call("POST", `/v1/subscriptions/${id}/redeliver`, await subTok());
    expect(r.status).toBe(202);
    expect(r.json.redelivered).toHaveLength(3);
    expect(h.sent).toHaveLength(3);
    // Already asked for: a second call has nothing new to send.
    expect((await h.call("POST", `/v1/subscriptions/${id}/redeliver`, await subTok())).json.redelivered).toEqual([]);
    expect((await h.call("POST", `/v1/subscriptions/${id}/redeliver`, await subTok("operate"))).status).toBe(404);
  });

  it("turns a subscription off after ten exhausted deliveries in a row, and announces it in the log", async () => {
    const id = await subscribe();
    await publish(10);
    h.setResponse(() => new Response("down", { status: 500 }));
    await h.drainOnce(); // fanout
    await lastAttempt();
    expect(subRow(id)).toMatchObject({ disabled_reason: "failing", consecutive_failures: 10 });

    const notice = h.raw.prepare("SELECT envelope, publisher_app FROM events WHERE type = ?").get(SUBSCRIPTION_DISABLED_TYPE) as { envelope: string; publisher_app: string };
    expect(notice.publisher_app).toBe("events");
    const e = Envelope.parse(JSON.parse(notice.envelope));
    expect(e).toMatchObject({ source: "adm://events", subject: id, orgid: ORG_A.id, actortype: "system", actorid: "events" });
    expect(e.data).toEqual({ subscriptionId: id, app: "stored", reason: "failing", consecutiveFailures: 10, failingSince: new Date(h.state.clock).toISOString() });
    expect(JSON.stringify(e)).not.toContain("hooks.example.com");
    expect(h.sent).toEqual([{ body: { kind: "fanout", orgid: ORG_A.id, id: e.id }, attempts: 1 }]);
    // Activity shows it like any event.
    const activity = await h.call("GET", "/v1/activity", await token({ app: "stored", org: ORG_A, scope: "events:read" }));
    expect((activity.json.activity as { type: string }[])[0]!.type).toBe(SUBSCRIPTION_DISABLED_TYPE);

    // Off means off: new events are not delivered, and the app sees why.
    await h.drain();
    h.posts.length = 0;
    await publish();
    await h.drain();
    expect(h.posts).toEqual([]);
    const listed = await h.call("GET", "/v1/subscriptions", await subTok());
    expect(listed.json.subscriptions).toEqual([expect.objectContaining({ id, status: "disabled", disabledReason: "failing", consecutiveFailures: 10 })]);
  });

  it("does not count failures across a success", async () => {
    const id = await subscribe();
    await publish(9);
    h.setResponse(() => new Response("down", { status: 500 }));
    await h.drainOnce(); // fanout
    await lastAttempt();
    h.setResponse(() => new Response("ok"));
    await publish();
    await h.drain();
    h.setResponse(() => new Response("down", { status: 500 }));
    await publish();
    await h.drainOnce(); // fanout
    await lastAttempt();
    expect(subRow(id)).toMatchObject({ disabled_reason: null, consecutive_failures: 1 });
  });

  it("turns a subscription off after 24 hours of failure", async () => {
    const id = await subscribe();
    h.setResponse(() => new Response("down", { status: 500 }));
    await publish();
    await h.drainOnce(); // fanout
    await lastAttempt();
    h.state.clock += DISABLE_AFTER_FAILING_MS;
    await publish();
    await h.drainOnce(); // fanout
    await lastAttempt();
    expect(subRow(id)).toMatchObject({ disabled_reason: "failing", consecutive_failures: 2 });
  });

  it("re-enables only on an explicit call, and redelivery waits for it", async () => {
    const id = await subscribe();
    await publish(10);
    h.setResponse(() => new Response("down", { status: 500 }));
    await h.drainOnce(); // fanout
    await lastAttempt();
    await h.drain();
    const [failure] = (await h.call("GET", "/v1/failed-deliveries", await subTok())).json.failures as { id: string }[];
    expect((await h.call("POST", `/v1/failed-deliveries/${failure!.id}/redeliver`, await subTok())).status).toBe(409);
    expect((await h.call("POST", `/v1/subscriptions/${id}/enable`, await subTok("operate"))).status).toBe(404);

    const enabled = await h.call("POST", `/v1/subscriptions/${id}/enable`, await subTok());
    expect(enabled.json).toMatchObject({ status: "active", consecutiveFailures: 0 });
    expect(subRow(id)).toMatchObject({ disabled_reason: null, consecutive_failures: 0, failing_since: null });
    h.setResponse(() => new Response("ok"));
    expect((await h.call("POST", `/v1/subscriptions/${id}/redeliver`, await subTok())).json.redelivered).toHaveLength(10);
    await h.drain();
    // Ten failed last attempts, then ten redeliveries.
    expect(h.posts).toHaveLength(20);
    expect((await h.call("GET", "/v1/failed-deliveries", await subTok())).json.failures).toEqual([]);
  });

  it("never re-enables a subscription the app deleted", async () => {
    const id = await subscribe();
    expect((await h.call("DELETE", `/v1/subscriptions/${id}`, await subTok())).status).toBe(204);
    expect((await h.call("POST", `/v1/subscriptions/${id}/enable`, await subTok())).status).toBe(404);
    expect((await h.call("GET", "/v1/subscriptions", await subTok())).json.subscriptions).toEqual([]);
  });

  it("records a delivery that reached the dead-letter queue", async () => {
    const id = await subscribe();
    const [e] = await publish();
    await h.drainOnce(); // fanout
    await h.drainDeadLetterQueue();
    const list = await h.call("GET", "/v1/failed-deliveries", await subTok());
    expect(list.json.failures).toEqual([expect.objectContaining({ subscriptionId: id, eventId: e!.id, attempts: MAX_DELIVERY_ATTEMPTS, error: "delivery could not be processed" })]);
  });

  it("pages the list", async () => {
    await subscribe();
    await publish(3);
    h.setResponse(() => new Response("gone", { status: 410 }));
    await h.drain();
    const first = await h.call("GET", "/v1/failed-deliveries?limit=2", await subTok());
    expect(first.json.failures).toHaveLength(2);
    const rest = await h.call("GET", `/v1/failed-deliveries?limit=2&after=${first.json.next}`, await subTok());
    expect(rest.json.failures).toHaveLength(1);
    expect(rest.json.next).toBeNull();
  });
});

describe("rate limits", () => {
  const SMALL: LimitPolicy<BusLimitClass> = {
    windowSeconds: 60,
    defaults: { publish: { principal: 2, org: 3 }, manage: { principal: 2, org: 3 } },
    orgs: {},
  };

  async function raw(r: ReturnType<typeof harness>, method: string, path: string, tok: string, body?: unknown) {
    const res = await r.app.request(path, { method, headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, retryAfter: res.headers.get("retry-after"), json: (await res.json().catch(() => ({}))) as Record<string, unknown> };
  }

  it("limits publishing per app, answers 429 with Retry-After, and refills", async () => {
    const r = harness({ limits: SMALL });
    const tok = await token({ app: "operate", org: ORG_A, scope: "events:publish" });
    for (let i = 0; i < 2; i++) expect((await raw(r, "POST", "/v1/events", tok, { events: [ev("operate", ORG_A.id)] })).status).toBe(200);
    const refused = await raw(r, "POST", "/v1/events", tok, { events: [ev("operate", ORG_A.id)] });
    expect(refused).toEqual({ status: 429, retryAfter: "30", json: { error: "rate limited", retryAfter: 30 } });
    // Nothing of the refused request was stored or queued.
    expect(r.sent).toHaveLength(2);
    r.state.clock += 30_000;
    expect((await raw(r, "POST", "/v1/events", tok, { events: [ev("operate", ORG_A.id)] })).status).toBe(200);
  });

  it("gives every app its own bucket and caps the org across apps", async () => {
    const r = harness({ limits: SMALL });
    const operate = await token({ app: "operate", org: ORG_A, scope: "events:publish" });
    const stored = await token({ app: "stored", org: ORG_A, scope: "events:publish" });
    for (let i = 0; i < 2; i++) await raw(r, "POST", "/v1/events", operate, { events: [ev("operate", ORG_A.id)] });
    expect((await raw(r, "POST", "/v1/events", operate, { events: [ev("operate", ORG_A.id)] })).status).toBe(429);
    expect((await raw(r, "POST", "/v1/events", stored, { events: [ev("stored", ORG_A.id)] })).status).toBe(200);
    // Stored has room of its own, the org's three are spent.
    expect((await raw(r, "POST", "/v1/events", stored, { events: [ev("stored", ORG_A.id)] })).status).toBe(429);
    // Another org is untouched.
    const other = await token({ app: "operate", org: ORG_B, scope: "events:publish" });
    expect((await raw(r, "POST", "/v1/events", other, { events: [ev("operate", ORG_B.id)] })).status).toBe(200);
  });

  it("limits subscription management apart from publishing", async () => {
    const r = harness({ limits: SMALL });
    const tok = await token({ app: "operate", org: ORG_A, scope: "events:subscribe events:publish" });
    expect((await raw(r, "POST", "/v1/subscriptions", tok, { filter: "com.admetos.*", endpoint: "https://hooks.example.com/a" })).status).toBe(201);
    expect((await raw(r, "GET", "/v1/subscriptions", tok)).status).toBe(200);
    const refused = await raw(r, "GET", "/v1/failed-deliveries", tok);
    expect(refused.status).toBe(429);
    expect(refused.retryAfter).toBe("30");
    expect((await raw(r, "DELETE", "/v1/subscriptions/sub_x", tok)).status).toBe(429);
    expect((await raw(r, "POST", "/v1/events", tok, { events: [ev("operate", ORG_A.id)] })).status).toBe(200);
  });

  it("counts only verified callers", async () => {
    const r = harness({ limits: SMALL });
    for (let i = 0; i < 5; i++) expect((await raw(r, "POST", "/v1/events", "not-a-token", { events: [] })).status).toBe(401);
    const tok = await token({ app: "operate", org: ORG_A, scope: "events:publish" });
    expect((await raw(r, "POST", "/v1/events", tok, { events: [ev("operate", ORG_A.id)] })).status).toBe(200);
  });

  it("fails open when the limiter cannot answer", async () => {
    const broken: RateLimiter = { take: async () => Promise.reject(new Error("rate limiter timed out")) };
    const r = harness({ limits: SMALL, limiter: broken });
    const tok = await token({ app: "operate", org: ORG_A, scope: "events:publish" });
    for (let i = 0; i < 5; i++) expect((await raw(r, "POST", "/v1/events", tok, { events: [ev("operate", ORG_A.id)] })).status).toBe(200);
  });

  it("never counts deliveries or their retries", async () => {
    const r = harness({ limits: SMALL });
    const sub = await token({ app: "stored", org: ORG_A, scope: "events:subscribe" });
    expect((await raw(r, "POST", "/v1/subscriptions", sub, { filter: "com.admetos.*", endpoint: "https://hooks.example.com/b" })).status).toBe(201);
    const pub = await token({ app: "operate", org: ORG_A, scope: "events:publish" });
    expect((await raw(r, "POST", "/v1/events", pub, { events: [ev("operate", ORG_A.id), ev("operate", ORG_A.id)] })).status).toBe(200);
    // A refused delivery is retried by the queue, never by a request the limiter sees.
    r.setResponse(() => new Response("busy", { status: 503 }));
    await r.drain();
    const attempts = r.posts.length;
    expect(attempts).toBeGreaterThanOrEqual(2);
    for (const p of r.posts) expect(p.url).toBe("https://hooks.example.com/b");
    // Stored's one remaining management request is still there.
    expect((await raw(r, "GET", "/v1/subscriptions", sub)).status).toBe(200);
  });

  it("reads per-org overrides from configuration", () => {
    const limits = busLimits(JSON.stringify({ [ORG_A.id]: { publish: { org: 5000 } } }));
    expect(limits.orgs[ORG_A.id]).toEqual({ publish: { org: 5000 } });
    expect(limits.defaults).toEqual(DEFAULT_BUS_LIMITS.defaults);
    expect(() => busLimits("{\"x\": 1}")).toThrow();
  });
});
