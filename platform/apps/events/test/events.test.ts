import { beforeEach, describe, expect, it } from "vitest";
import { agentRegistryClient } from "@admetos/sdk/agents";
import { SECURITY_HEADERS } from "@admetos/sdk/headers";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { ConsumerBatch, ConsumerBinding, CALL_APPROVAL_EVENT_TYPES, MAX_QUIET_SECONDS, QUIET_TYPE, type CallApprovalReactor, QuietNotice, ACCOUNTS_EVENT_TYPES, AGENT_TOKEN_HEADER, EVENTS_AUDIENCE, accountsUrn, EventEnvelope as Envelope, WEBHOOK_SIGNATURE_HEADER, type ActClaim, type EventEnvelope, type InstallationGrant, type OrgClaim } from "@admetos/contracts";
import { admetosVerifier, appAudience, createEvent, memoryProvider, verifyAgentToken, verifyWebhook } from "@admetos/sdk";
import { createApp, type QueueMessage } from "../src/app.js";
import { OUTBOX_LEASE_MS, OUTBOX_RETENTION_MS, drainOutbox, pruneOutbox } from "../src/outbox.js";
import { MAX_DELIVERY_ATTEMPTS, PAUSE_AFTER_FAILING_MS, SUBSCRIPTION_PAUSED_TYPE, SUBSCRIPTION_RESUMED_TYPE } from "../src/failures.js";
import { INFLIGHT_STALE_MS, PAUSE_BASE_MS, tickBackpressure } from "../src/backpressure.js";
import type { InstallationDirectory } from "../src/installations.js";
import { derivedTraceparent, handleDeadLetterQueue, handleQueue, isCallApproval } from "../src/queue.js";
import { flushSpans, installRecorder, spanRecorder } from "@admetos/sdk/spans";
import { importSecretKey } from "../src/secrets.js";
import { checkWebhookEndpoint, dohResolver, isPrivateAddress, type Resolver } from "@admetos/sdk/ssrf";
import { parseTraceparent, runWithTrace, startTrace, tracedFetch } from "@admetos/sdk/trace";
import { testD1 } from "./d1.js";
import { ERASED, ORG_PURGE_GRACE_MS, forget } from "../src/forget.js";
import { MAX_CLAIMS, MAX_IDENTITY } from "../src/node.js";
import { QuietTimer, fireQuiet, memoryQuietTimers, type QuietState } from "../src/quiet.js";
import { deriveEvent, memoryDedupeStore, processOnce, deliveryKey } from "@admetos/sdk/safety";
import { chainFingerprint, parseOriginChain } from "@admetos/contracts";
import type { LimitPolicy, RateLimiter } from "@admetos/sdk/ratelimit";
import {
  DEFAULT_BUS_LIMITS,
  DEFAULT_INFLIGHT_LIMIT,
  MAX_INFLIGHT_LIMIT,
  busLimits,
  inflightLimitFor,
  parseInflightLimits,
  UNLINKED_WINDOW_MS,
  type BusLimitClass,
  type UnlinkedClass,
} from "../src/limits.js";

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

function harness(
  opts: {
    noAgentVerifier?: boolean;
    limiter?: RateLimiter;
    limits?: LimitPolicy<BusLimitClass>;
    hopLimits?: Record<string, number>;
    inflightLimits?: Record<string, number>;
    unlinkedBudget?: LimitPolicy<UnlinkedClass>;
    noQuietTimers?: boolean;
  } = {},
) {
  const { d1, raw } = testD1();
  const quiet = memoryQuietTimers();
  const quietTimers = opts.noQuietTimers ? {} : { quietTimers: quiet };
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
    /** Installations the workspace removed, by `<org>/<app>`: what Accounts' `removedGrant` answers for that id. */
    removed: new Map<string, { id: string; grant: InstallationGrant; removedAt: number }>(),
    /** What Accounts' approval notices were handed, and whether it is failing. */
    approvals: [] as { orgId: string; type: string; subject?: string | undefined }[],
    approvalsDown: false,
  };
  const approvals: CallApprovalReactor = {
    async apply(orgId, e) {
      if (state.approvalsDown) throw new Error("accounts unreachable");
      state.approvals.push({ orgId, type: e.type, subject: e.subject });
    },
  };
  const everything: InstallationGrant = { scopes: ["events:publish", "events:subscribe"], subscribes: ["com.admetos.*"] };
  for (const org of [ORG_A.id, ORG_B.id]) for (const a of ["operate", "stored"]) state.installs.set(`${org}/${a}`, everything);
  const installations: InstallationDirectory = {
    async grant(orgId, app) {
      state.lookups++;
      if (state.accountsDown) throw new Error("accounts unreachable");
      return state.installs.get(`${orgId}/${app}`) ?? null;
    },
    async removedGrant(orgId, app, id) {
      if (state.accountsDown) throw new Error("accounts unreachable");
      const r = state.removed.get(`${orgId}/${app}`);
      return r && r.id === id && !state.installs.has(`${orgId}/${app}`) ? { ...r.grant, removedAt: r.removedAt } : null;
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
    ...(opts.hopLimits ? { hopLimits: opts.hopLimits } : {}),
    ...(opts.inflightLimits ? { inflightLimits: opts.inflightLimits } : {}),
    ...(opts.unlinkedBudget ? { unlinkedBudget: opts.unlinkedBudget } : {}),
    ...quietTimers,
  });
  const inflightLimits = opts.inflightLimits ?? {};

  const posts: { url: string; body: string; signature: string | null; traceparent: string | null }[] = [];
  let respond: (url: string) => Response | Promise<Response> = () => new Response("ok");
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
    await handleQueue({ messages }, { db: d1, queue, realtime, fetch: tracedFetch(fakeFetch), resolve, secretKey: () => state.secretKey(), installations, now, inflightLimits, ...quietTimers, approvals });
    return outcome;
  }
  async function drain() {
    while (sent.length) await drainOnce();
  }

  /** Run every queued message through the DLQ consumer, as if each had thrown on every attempt. */
  async function drainDeadLetterQueue() {
    const batch = sent.splice(0, sent.length);
    const messages = batch.map((m, i) => ({ id: String(i), timestamp: new Date(), body: m.body, attempts: 1, ack() {}, retry() {} })) as unknown as Message<QueueMessage>[];
    await handleDeadLetterQueue({ messages }, { db: d1, queue, now, inflightLimits });
  }

  return {
    app, raw, d1, queue, sent, realtime, posts, call, drain, drainOnce, drainDeadLetterQueue, state, quiet,
    fireQuiet: () => quiet.fire(d1, queue, now()),
    drainOutbox: () => drainOutbox(d1, queue, now),
    pruneOutbox: () => pruneOutbox(d1, now()),
    tick: () => tickBackpressure(d1, queue, now(), (org) => inflightLimitFor(inflightLimits, org)),
    setResponse: (fn: (url: string) => Response | Promise<Response>) => (respond = fn),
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
    const a2 = ev("operate", ORG_A.id, { type: "com.admetos.operate.task.completed", subject: "tsk_1", traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01" });
    const a3 = ev("operate", ORG_A.id, { subject: undefined, data: undefined, dataref: "https://r2.example/blob" });
    await h.call("POST", "/v1/events", a, { events: [a1, a2] });
    await h.call("POST", "/v1/events", a, { events: [a3] });
    await h.call("POST", "/v1/events", b, { events: [ev("operate", ORG_B.id)] });

    const res = await h.call("GET", "/v1/activity", await consoleToken(ORG_A));
    expect(res.status).toBe(200);
    const items = res.json.activity as Record<string, unknown>[];
    expect(items.map((i) => i.id)).toEqual([a3.id, a2.id, a1.id]);
    // The trace id is the envelope's traceparent's, so the console can name the trace its deliveries share.
    expect(items[1]).toEqual({ id: a2.id, type: a2.type, subject: "tsk_1", source: "adm://operate", time: a2.time, actortype: "user", traceId: "0af7651916cd43dd8448eb211c80319c" });
    expect(items[0]!.subject).toBeNull();
    expect(items[0]!.traceId).toBeNull();
    for (const i of items) expect(Object.keys(i).sort()).toEqual(["actortype", "id", "source", "subject", "time", "traceId", "type"]);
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

  /** Spans as a fake OTLP collector receives them. */
  function fakeCollector() {
    const bodies: string[] = [];
    installRecorder(
      spanRecorder({
        endpoint: "https://collector.example/v1/traces",
        fetch: (async (_input: RequestInfo | URL, init?: RequestInit) => {
          bodies.push(String(init?.body));
          return new Response("{}");
        }) as typeof fetch,
      }),
    );
    type Span = { traceId: string; spanId: string; parentSpanId?: string; name: string; kind: number; status: { code: number }; attributes: { key: string; value: Record<string, string> }[] };
    const spans = () =>
      bodies.flatMap((b) => (JSON.parse(b) as { resourceSpans: { scopeSpans: { spans: Span[] }[] }[] }).resourceSpans.flatMap((r) => r.scopeSpans.flatMap((x) => x.spans)));
    const attr = (span: Span, key: string) => Object.values(span.attributes.find((a) => a.key === key)?.value ?? {})[0];
    return { bodies, spans, attr };
  }

  it("records a delivery and its retry as two attempt spans of one trace (ADR 0029)", async () => {
    const c = fakeCollector();
    try {
      const sub = await token({ app: "stored", org: ORG_A, scope: "events:subscribe" });
      await h.call("POST", "/v1/subscriptions", sub, { filter: "com.admetos.operate.task.*", endpoint: "https://hooks.example.com/match/s3cr3t-path" });
      const publisher = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
      const e = ev("operate", ORG_A.id, { traceparent: publisher });
      await h.call("POST", "/v1/events", await token({ app: "operate", org: ORG_A, scope: "events:publish" }), { events: [e] });
      h.setResponse(() => new Response("down", { status: 503 }));
      await h.drainOnce(); // fanout
      const first = await h.drainOnce(); // attempt 1 fails
      expect(first.retried).toHaveLength(1);
      h.setResponse(() => new Response("ok"));
      h.sent.push({ body: first.retried[0]!.body, attempts: 2 });
      expect((await h.drainOnce()).acked).toHaveLength(1); // attempt 2 lands
      await flushSpans();

      const spans = c.spans();
      const attempts = spans.filter((s) => s.name === "events.deliver");
      expect(attempts).toHaveLength(2);
      for (const a of attempts) {
        expect(a).toMatchObject({ traceId: "0af7651916cd43dd8448eb211c80319c", parentSpanId: "b7ad6b7169203331", kind: 5 });
        expect(c.attr(a, "admetos.org")).toBe(ORG_A.id);
        expect(c.attr(a, "admetos.app")).toBe("stored");
        expect(c.attr(a, "admetos.event.type")).toBe(e.type);
        expect(c.attr(a, "admetos.event.id")).toBe(e.id);
      }
      expect(attempts.map((a) => c.attr(a, "admetos.delivery.attempt"))).toEqual(["1", "2"]);
      expect(attempts.map((a) => c.attr(a, "http.response.status_code"))).toEqual(["503", "200"]);
      expect(attempts.map((a) => a.status.code)).toEqual([2, 0]);
      expect(attempts[0]!.spanId).not.toBe(attempts[1]!.spanId);

      // Each POST is a client span under its own attempt, and its traceparent names that span.
      const posts = spans.filter((s) => s.name === "POST");
      expect(posts.map((p) => p.parentSpanId)).toEqual(attempts.map((a) => a.spanId));
      expect(h.posts.map((p) => parseTraceparent(p.traceparent)!.parentId)).toEqual(posts.map((p) => p.spanId));
      expect(new Set(spans.map((s) => s.traceId))).toEqual(new Set(["0af7651916cd43dd8448eb211c80319c"]));
      // The receiver's path, the signature and the payload never reach the collector.
      const exported = c.bodies.join("");
      for (const leak of ["s3cr3t-path", "Write the brief", h.posts[0]!.signature!]) expect(exported).not.toContain(leak);
    } finally {
      installRecorder(undefined);
    }
  });

  it("puts every attempt at an event without a traceparent in one trace derived from its id", async () => {
    const c = fakeCollector();
    try {
      const { e } = await setup();
      h.setResponse(() => new Response("down", { status: 500 }));
      await h.drainOnce(); // fanout
      const first = await h.drainOnce();
      h.sent.push({ body: first.retried[0]!.body, attempts: 2 });
      await h.drainOnce();
      await flushSpans();
      const derived = parseTraceparent(await derivedTraceparent(ORG_A.id, e.id))!;
      const attempts = c.spans().filter((s) => s.name === "events.deliver");
      expect(attempts).toHaveLength(2);
      for (const a of attempts) expect(a).toMatchObject({ traceId: derived.traceId, parentSpanId: derived.parentId });
      for (const p of h.posts) expect(parseTraceparent(p.traceparent)!.traceId).toBe(derived.traceId);
    } finally {
      installRecorder(undefined);
    }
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

describe("approval notices", () => {
  it("hands each of Govern's approval events to Accounts once, retried on its own, and nothing else", async () => {
    const everything = { scopes: ["events:publish", "events:subscribe"], subscribes: ["com.admetos.*"] };
    h.state.installs.set(`${ORG_A.id}/govern`, everything);
    const pub = await token({ app: "govern", org: ORG_A, scope: "events:publish" });
    const subject = "urn:admetos:govern:call_approval:apr_01jq8x2m4n6p8r0t2v4x6z8b0f";
    const asked = ev("govern", ORG_A.id, { type: CALL_APPROVAL_EVENT_TYPES.requested, subject, data: { object: { title: "Deploy" } } });
    const other = ev("govern", ORG_A.id);
    expect((await h.call("POST", "/v1/events", pub, { events: [asked, other] })).status).toBe(200);
    h.state.approvalsDown = true;
    const first = await h.drainOnce(); // fan-outs
    expect(first.retried).toEqual([]);
    const second = await h.drainOnce(); // the approval message alone
    expect(second.retried.map((r) => r.body.kind)).toEqual(["approval"]);
    h.state.approvalsDown = false;
    h.sent.push({ body: second.retried[0]!.body, attempts: 2 });
    await h.drain();
    expect(h.state.approvals).toEqual([{ orgId: ORG_A.id, type: CALL_APPROVAL_EVENT_TYPES.requested, subject }]);
  });

  it("acts only on Govern's own events", () => {
    expect(isCallApproval({ type: CALL_APPROVAL_EVENT_TYPES.decided }, "govern")).toBe(true);
    expect(isCallApproval({ type: CALL_APPROVAL_EVENT_TYPES.decided }, "operate")).toBe(false);
    expect(isCallApproval({ type: "com.admetos.govern.agent.status_changed" }, "govern")).toBe(false);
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
    const { retried } = await h.drainOnce();
    expect(retried).toHaveLength(1);
    // Legacy plaintext rows fail closed too: a missing key is a misconfiguration, not a downgrade.
    h.raw.prepare("UPDATE subscriptions SET secret = ? WHERE id = ?").run("whsec_legacyplaintext", id);
    // A retry retains its original reservation, just as it does on the service queue.
    h.sent.push({ body: retried[0]!.body, attempts: 2 });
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
    expect((await links(`urn=${TASK}&view=full`)).json).toEqual(out.json);
    const compact = (await links(`urn=${TASK}&view=related`)).json;
    expect(compact.outgoing).toEqual([
      { rel: "about", urn: CONTACT, is: "person", title: "Ada", time: at(2) },
      { rel: "from", urn: CALL, object: { is: "meeting", title: "Weekly sync" }, time: at(2) },
    ]);
    expect(compact.next).toEqual(out.json.next);
    expect((await links(`urn=${TASK}&view=unknown`)).status).toBe(400);
    const back = await links(`urn=${CALL}`);
    expect(back.json.incoming).toEqual([expect.objectContaining({ rel: "from", urn: TASK, object: { is: "work", title: "Send the deck", state: "open" } })]);
    expect(back.json.outgoing).toEqual([]);

    // Pages: one at a time in one direction, then the cursor runs out.
    const first = await links(`urn=${TASK}&direction=outgoing&limit=1`);
    expect((first.json.outgoing as { urn: string }[]).map((l) => l.urn)).toEqual([CONTACT]);
    expect(first.json.incoming).toBeUndefined();
    const cursor = (first.json.next as { outgoing: string }).outgoing;
    expect((await links(`urn=${TASK}&view=related&direction=outgoing&limit=1`)).json.next).toEqual(first.json.next);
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

describe("the Graph: nodes, neighbours, search (ADR 0067)", () => {
  const TASK = "urn:admetos:operate:task:t1";
  const PROJECT = "urn:admetos:operate:project:p1";
  const CALL = "urn:admetos:podium:call:c1";
  const CONTACT = "urn:admetos:scalar:contact:ada";
  const MEMBER = "urn:admetos:podium:person:ada";
  const GOV = "urn:admetos:govern:agent:agt_1";
  const OPS_AGENT = "urn:admetos:operate:agent:a1";
  const CLAIM = "urn:admetos:operate:claim:k1";
  const GRADED = "urn:admetos:operate:claim:k2";
  const at = (s: number) => new Date(Date.UTC(2026, 11, 7, 12, 0, s)).toISOString();

  const objEvent = (app: string, subject: string, type: string, time: string, data: unknown, orgid = ORG_A.id) =>
    ev(app, orgid, { type: `com.admetos.${app}.${type}`, subject, time, data: data as Record<string, unknown> });
  const pub = (app: string, org = ORG_A) => token({ app, org, scope: "events:publish" });
  const reader = (org = ORG_A, scope = "events:read") => token({ app: "accounts", org, scope });
  async function publish(app: string, e: EventEnvelope, org = ORG_A) {
    const r = await h.call("POST", "/v1/events", await pub(app, org), { events: [e] });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
  }
  const get = async (path: string, org = ORG_A) => h.call("GET", path, await reader(org));

  /** A task in a project, made from a call, about Ada, who Podium also knows; a claim about the task. */
  async function seed(org = ORG_A) {
    const o = org.id;
    await publish("operate", objEvent("operate", PROJECT, "project.created", at(1), { object: { is: "work", title: "Launch", state: "active" } }, o), org);
    await publish("podium", objEvent("podium", CALL, "call.ended", at(1), { object: { is: "meeting", title: "Weekly sync" } }, o), org);
    await publish("podium", objEvent("podium", MEMBER, "person.updated", at(1), { object: { is: "person", title: "Ada L." } }, o), org);
    await publish("scalar", objEvent("scalar", CONTACT, "contact.updated", at(2), { object: { is: "person", title: "Ada Lovelace" }, links: [{ rel: "same_as", urn: MEMBER }] }, o), org);
    await publish("operate", objEvent("operate", TASK, "task.created", at(3), {
      object: { is: "work", title: "Send the deck", state: "open" },
      links: [{ rel: "part_of", urn: PROJECT }, { rel: "from", urn: CALL }, { rel: "about", urn: MEMBER }],
    }, o), org);
    await publish("operate", objEvent("operate", CLAIM, "claim.made", at(4), { object: { is: "claim", title: "The deck goes out by Friday", state: "open" }, links: [{ rel: "about", urn: TASK }] }, o), org);
    await publish("operate", objEvent("operate", GRADED, "claim.graded", at(5), { object: { is: "claim", title: "Old claim", state: "graded", outcome: "met" }, links: [{ rel: "about", urn: TASK }] }, o), org);
  }

  it("reads a node with its recent events and open claims", async () => {
    await seed();
    const r = await get(`/v1/graph/nodes/${TASK}`);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ urn: TASK, id: TASK, urns: [TASK], card: { is: "work", title: "Send the deck", state: "open" } });
    expect((r.json.recent as { type: string; subject: string }[]).map((e) => e.type)).toEqual(["com.admetos.operate.task.created"]);
    // Summaries only: no payload leaves on this route.
    expect(JSON.stringify(r.json.recent)).not.toContain("Send the deck");
    expect(r.json.claims).toEqual([{ urn: CLAIM, card: { is: "claim", title: "The deck goes out by Friday", state: "open" }, time: at(4) }]);
    expect((await get(`/v1/graph/nodes/urn:admetos:operate:task:nope`)).status).toBe(404);
    expect((await get(`/v1/graph/nodes/not-a-urn`)).status).toBe(400);
  });

  it("reads records joined by same_as, either direction and transitively, as one node", async () => {
    await seed();
    // Operate's agent says it is Govern's; Govern's says nothing back. Still one node, named by Govern's record.
    await publish("govern", objEvent("govern", GOV, "agent.updated", at(1), { object: { is: "agent", title: "Helper", status: "active" } }));
    await publish("operate", objEvent("operate", OPS_AGENT, "agent.updated", at(2), { object: { is: "agent", title: "Ops helper" }, links: [{ rel: "same_as", urn: GOV }] }));
    for (const u of [GOV, OPS_AGENT]) {
      const r = await get(`/v1/graph/nodes/${u}`);
      expect(r.json).toMatchObject({ id: GOV, urns: [GOV, OPS_AGENT].sort(), card: { title: "Helper" } });
      expect((r.json.records as unknown[]).length).toBe(2);
    }
    // Ada via Podium or Scalar is one node, named by the smaller URN; the task that names Podium's record reaches her from either.
    const ada = await get(`/v1/graph/nodes/${CONTACT}`);
    expect(ada.json).toMatchObject({ urn: CONTACT, id: MEMBER, urns: [MEMBER, CONTACT], card: { title: "Ada L." } });
    const around = await get(`/v1/graph/neighbours?urn=${CONTACT}`);
    expect(around.json).toMatchObject({ root: MEMBER, truncated: false });
    expect(around.json.edges).toEqual([{ from: TASK, rel: "about", to: MEMBER }]);
  });

  it("offers a brief projection with the same root names, edge set and cut as the default view", async () => {
    await seed();
    const base = `/v1/graph/neighbours?urn=${CONTACT}&depth=2`;
    for (const limit of [2, 60]) {
      const path = base + "&limit=" + limit;
      const regular = (await get(path)).json;
      expect((await get(path + "&view=full")).json).toEqual(regular);
      const compact = (await get(path + "&view=brief")).json;
      expect(compact).toEqual({
        ...regular,
        nodes: (regular.nodes as { id: string; depth: number; card?: unknown; urns: string[] }[]).map(
          ({ id, depth, urns, card }) => depth === 0 ? { id, depth, urns } : { id, depth, card },
        ),
      });
      expect(compact.truncated).toBe(limit === 2);
      expect((compact.nodes as unknown[])[0]).toEqual({ id: MEMBER, depth: 0, urns: [MEMBER, CONTACT] });
      expect(JSON.stringify(compact)).not.toContain("Ada Lovelace");
    }
    expect((await get(base + "&view=invalid")).status).toBe(400);
  });

  it("walks neighbours breadth first, to the depth asked and no further", async () => {
    await seed();
    const one = await get(`/v1/graph/neighbours?urn=${PROJECT}`);
    expect((one.json.nodes as { id: string; depth: number }[]).map((n) => [n.id, n.depth])).toEqual([[PROJECT, 0], [TASK, 1]]);
    const two = await get(`/v1/graph/neighbours?urn=${PROJECT}&depth=2`);
    const ids = (two.json.nodes as { id: string; depth: number }[]).map((n) => [n.id, n.depth]);
    expect(ids).toEqual([[PROJECT, 0], [TASK, 1], [MEMBER, 2], [CALL, 2], [CLAIM, 2], [GRADED, 2]].sort((a, b) => (a[1] as number) - (b[1] as number) || (a[0]! < b[0]! ? -1 : 1)));
    expect(two.json.edges).toEqual(
      expect.arrayContaining([
        { from: TASK, rel: "part_of", to: PROJECT },
        { from: TASK, rel: "about", to: MEMBER },
        { from: CLAIM, rel: "about", to: TASK },
      ]),
    );
    // A node cap cuts the walk, keeps the nearest, and says so.
    const capped = await get(`/v1/graph/neighbours?urn=${PROJECT}&depth=2&limit=2`);
    expect(capped.json).toMatchObject({ truncated: true });
    expect((capped.json.nodes as { id: string }[]).map((n) => n.id)).toEqual([PROJECT, TASK]);
    for (const e of capped.json.edges as { from: string; to: string }[]) expect([PROJECT, TASK]).toEqual(expect.arrayContaining([e.from, e.to]));
    expect((await get(`/v1/graph/neighbours?urn=${PROJECT}&depth=4`)).status).toBe(400);
    expect((await get(`/v1/graph/neighbours?urn=${PROJECT}&limit=201`)).status).toBe(400);
  });

  it("searches by kind, app and title words, one result per node", async () => {
    await seed();
    const people = await get("/v1/graph/search?is=person");
    expect((people.json.nodes as { id: string; urns: string[] }[]).map((n) => [n.id, n.urns])).toEqual([[MEMBER, [MEMBER, CONTACT]]]);
    const deck = await get("/v1/graph/search?q=DECK%20send");
    expect((deck.json.nodes as { id: string }[]).map((n) => n.id)).toEqual([TASK]);
    expect((await get("/v1/graph/search?q=100%25")).json.nodes).toEqual([]);
    const podium = await get("/v1/graph/search?app=podium");
    expect((podium.json.nodes as { id: string }[]).map((n) => n.id).sort()).toEqual([CALL, MEMBER].sort());
    expect((await get("/v1/graph/search?is=planet")).status).toBe(400);
  });

  it("never crosses orgs", async () => {
    await seed(ORG_A);
    // Globex has its own Ada under the same URN, linked to nothing, and a same_as Acme cannot see.
    await publish("scalar", objEvent("scalar", CONTACT, "contact.updated", at(9), { object: { is: "person", title: "Globex Ada" }, links: [{ rel: "same_as", urn: "urn:admetos:scalar:contact:other" }] }, ORG_B.id), ORG_B);
    expect((await get(`/v1/graph/nodes/${TASK}`, ORG_B)).status).toBe(404);
    const b = await get(`/v1/graph/nodes/${CONTACT}`, ORG_B);
    expect(b.json).toMatchObject({ card: { title: "Globex Ada" }, urns: [CONTACT, "urn:admetos:scalar:contact:other"] });
    expect(b.json.claims).toEqual([]);
    expect((await get(`/v1/graph/neighbours?urn=${CONTACT}&depth=3`, ORG_B)).json).toMatchObject({ edges: [], nodes: [{ id: CONTACT }] });
    expect((await get("/v1/graph/search?q=deck", ORG_B)).json.nodes).toEqual([]);
    const a = await get(`/v1/graph/nodes/${CONTACT}`);
    expect(a.json).toMatchObject({ card: { title: "Ada L." }, urns: [MEMBER, CONTACT] });
  });

  it("replaying the same event changes nothing", async () => {
    await seed();
    const before = [await get(`/v1/graph/nodes/${TASK}`), await get(`/v1/graph/neighbours?urn=${TASK}&depth=2`)].map((r) => r.json);
    const again = objEvent("operate", TASK, "task.created", at(3), { object: { is: "work", title: "Send the deck", state: "open" }, links: [{ rel: "part_of", urn: PROJECT }] });
    await publish("operate", again);
    await publish("operate", again);
    const after = [await get(`/v1/graph/nodes/${TASK}`), await get(`/v1/graph/neighbours?urn=${TASK}&depth=2`)].map((r) => r.json);
    expect(after[1]).toEqual(before[1]);
    // Only the replayed event itself, accepted once, is new history.
    expect((after[0]!.recent as unknown[]).length).toBe((before[0]!.recent as unknown[]).length + 1);
    expect({ ...after[0], recent: [] }).toEqual({ ...before[0], recent: [] });
  });

  it("is read with events:read only", async () => {
    await seed();
    for (const path of [`/v1/graph/nodes/${TASK}`, `/v1/graph/neighbours?urn=${TASK}`, "/v1/graph/search"]) {
      expect((await h.call("GET", path, await reader(ORG_A, "events:subscribe"))).status).toBe(403);
      expect((await h.call("GET", path, null)).status).toBe(401);
    }
  });
});

describe("who may read a record in the graph (ObjectAudience)", () => {
  const PROJECT = "urn:admetos:operate:project:p1";
  const SECRET = "urn:admetos:operate:task:private1";
  const OPEN = "urn:admetos:operate:task:open1";
  const CLAIM = "urn:admetos:operate:claim:k1";
  const FOLDER = "urn:admetos:drive:folder:f1";
  const TEAM = "tem_" + "a".repeat(26);
  const OWNER = "usr_owner0001";
  const at = (s: number) => new Date(Date.UTC(2026, 11, 7, 12, 0, s)).toISOString();
  const objEvent = (app: string, subject: string, type: string, time: string, data: unknown) =>
    ev(app, ORG_A.id, { type: `com.admetos.${app}.${type}`, subject, time, data: data as Record<string, unknown> });
  async function publish(app: string, e: EventEnvelope) {
    const r = await h.call("POST", "/v1/events", await token({ app, org: ORG_A, scope: "events:publish" }), { events: [e] });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
  }
  const as = {
    owner: () => token({ app: "accounts", org: { ...ORG_A, role: "member" }, scope: "events:read", sub: OWNER }),
    teammate: () => token({ app: "accounts", org: { ...ORG_A, role: "member", teams: [TEAM] }, scope: "events:read", sub: "usr_teammate1" }),
    member: () => token({ app: "accounts", org: { ...ORG_A, role: "member" }, scope: "events:read", sub: "usr_someone01" }),
    admin: () => token({ app: "accounts", org: ORG_A, scope: "events:read", sub: "usr_admin0001" }),
    // An installation reading for nobody in particular: the MCP gateway's graph token, a Slack unfurl.
    machine: () => token({ app: "messaging", org: { ...ORG_A, role: "app" }, scope: "events:read", sub: "messaging" }),
    ownApp: () => token({ app: "operate", org: { ...ORG_A, role: "app" }, scope: "events:read", sub: "operate" }),
  };
  type Who = keyof typeof as;
  const get = async (who: Who, path: string) => h.call("GET", path, await as[who]());

  /** A project with an open task and a task only its owner and one team may read, a claim about the private one. */
  async function seed() {
    await publish("operate", objEvent("operate", PROJECT, "project.created", at(1), { object: { is: "work", title: "Launch", state: "active" } }));
    await publish("operate", objEvent("operate", OPEN, "task.created", at(2), { object: { is: "work", title: "Book the venue", state: "open" }, links: [{ rel: "part_of", urn: PROJECT }] }));
    await publish("operate", objEvent("operate", SECRET, "task.created", at(3), {
      object: { is: "work", title: "Negotiate the Smith severance", state: "open" },
      links: [{ rel: "part_of", urn: PROJECT, title: "Launch" }],
      audience: { principals: [OWNER], teams: [TEAM] },
    }));
    await publish("operate", objEvent("operate", OPEN, "task.updated", at(4), { links: [{ rel: "mentions", urn: SECRET, is: "work", title: "Negotiate the Smith severance" }] }));
    await publish("operate", objEvent("operate", CLAIM, "claim.made", at(5), { object: { is: "claim", title: "Smith signs by Friday", state: "open" }, links: [{ rel: "about", urn: SECRET }], audience: { principals: [OWNER] } }));
  }

  it("serves a restricted card only to its audience and its own app", async () => {
    await seed();
    for (const who of ["owner", "teammate", "ownApp"] as const) {
      const r = await get(who, `/v1/objects/${SECRET}`);
      expect(r.status, who).toBe(200);
      expect((r.json.card as { title: string }).title).toBe("Negotiate the Smith severance");
    }
    // Not an admin either: a private space is private to its people, whatever their role.
    for (const who of ["member", "admin", "machine"] as const) expect((await get(who, `/v1/objects/${SECRET}`)).status, who).toBe(404);
    // The workspace's cards are everyone's, as before.
    for (const who of ["member", "machine"] as const) expect((await get(who, `/v1/objects/${OPEN}`)).status, who).toBe(200);
  });

  it("leaves the record out of every link, node, neighbourhood and search a reader outside it gets", async () => {
    await seed();
    for (const who of ["member", "machine"] as const) {
      expect((await get(who, `/v1/links?urn=${SECRET}`)).status, who).toBe(404);
      const project = await get(who, `/v1/links?urn=${PROJECT}&direction=incoming`);
      expect((project.json.incoming as { urn: string }[]).map((l) => l.urn), who).toEqual([OPEN]);
      const open = await get(who, `/v1/links?urn=${OPEN}&direction=outgoing`);
      expect(JSON.stringify(open.json), who).not.toContain("Smith");
      expect((await get(who, `/v1/graph/nodes/${SECRET}`)).status, who).toBe(404);
      expect((await get(who, `/v1/graph/neighbours?urn=${SECRET}`)).status, who).toBe(404);
      const around = await get(who, `/v1/graph/neighbours?urn=${PROJECT}&depth=3`);
      expect(JSON.stringify(around.json), who).not.toContain(SECRET);
      expect(JSON.stringify(around.json), who).not.toContain("Smith");
      expect((await get(who, "/v1/graph/search?q=smith")).json.nodes, who).toEqual([]);
      const node = await get(who, `/v1/graph/nodes/${OPEN}`);
      expect(node.status).toBe(200);
      expect(node.json.claims, who).toEqual([]);
    }
    // Its audience reads all of it.
    const around = await get("owner", `/v1/graph/neighbours?urn=${PROJECT}&depth=2`);
    expect((around.json.nodes as { id: string }[]).map((n) => n.id)).toEqual(expect.arrayContaining([SECRET, CLAIM]));
    expect(((await get("owner", "/v1/graph/search?q=smith")).json.nodes as { id: string }[]).map((n) => n.id).sort()).toEqual([CLAIM, SECRET].sort());
    expect(((await get("teammate", "/v1/graph/search?q=smith")).json.nodes as { id: string }[]).map((n) => n.id)).toEqual([SECRET]);
    expect(((await get("teammate", `/v1/links?urn=${PROJECT}&direction=incoming`)).json.incoming as { urn: string }[]).map((l) => l.urn).sort()).toEqual([OPEN, SECRET].sort());
    expect(JSON.stringify((await get("teammate", `/v1/links?urn=${OPEN}&direction=outgoing`)).json)).toContain("Smith");
    // The claim names the owner alone: the team reads the task, not the claim.
    expect(((await get("owner", `/v1/graph/nodes/${SECRET}`)).json.claims as { urn: string }[]).map((c) => c.urn)).toEqual([CLAIM]);
    expect((await get("teammate", `/v1/graph/nodes/${SECRET}`)).json.claims).toEqual([]);
  });

  it("follows the newest card: a record made public is everyone's, and made private again is not", async () => {
    await seed();
    await publish("operate", objEvent("operate", SECRET, "task.updated", at(10), { object: { is: "work", title: "Severance agreed", state: "done" } }));
    expect((await get("member", `/v1/objects/${SECRET}`)).status).toBe(200);
    await publish("operate", objEvent("operate", SECRET, "task.updated", at(11), { object: { is: "work", title: "Reopened", state: "open" }, audience: { principals: [OWNER] } }));
    expect((await get("member", `/v1/objects/${SECRET}`)).status).toBe(404);
    expect((await get("teammate", `/v1/objects/${SECRET}`)).status).toBe(404);
  });

  it("leaves events about a restricted record out of the activity feed for a reader outside it, deleted or not", async () => {
    await seed();
    const subjects = async (who: Who) => ((await get(who, "/v1/activity?limit=100")).json.activity as { subject: string | null }[]).map((a) => a.subject);
    for (const who of ["member", "admin", "machine"] as const) {
      expect(await subjects(who), who).not.toContain(SECRET);
      expect(await subjects(who), who).not.toContain(CLAIM);
      expect(await subjects(who), who).toContain(OPEN);
    }
    expect(await subjects("teammate")).toContain(SECRET);
    expect(await subjects("teammate")).not.toContain(CLAIM);
    expect(await subjects("owner")).toEqual(expect.arrayContaining([SECRET, CLAIM]));
    await publish("operate", objEvent("operate", SECRET, "task.deleted", at(20), {}));
    expect(await subjects("member")).not.toContain(SECRET);
    expect((await subjects("owner")).filter((u) => u === SECRET)).toHaveLength(2);
  });

  it("keeps a record private when its delete arrives before its card", async () => {
    await publish("operate", objEvent("operate", PROJECT, "project.created", at(1), { object: { is: "work", title: "Launch", state: "active" }, links: [{ rel: "mentions", urn: SECRET, title: "Negotiate the Smith severance" }] }));
    // The delete overtakes the card.
    await publish("operate", objEvent("operate", SECRET, "task.deleted", at(9), {}));
    await publish("operate", objEvent("operate", SECRET, "task.created", at(3), { object: { is: "work", title: "Negotiate the Smith severance", state: "open" }, audience: { principals: [OWNER] } }));
    for (const who of ["member", "machine"] as const) {
      expect(JSON.stringify((await get(who, `/v1/links?urn=${PROJECT}&direction=outgoing`)).json), who).not.toContain("Smith");
      expect(((await get(who, "/v1/activity?limit=100")).json.activity as { subject: string | null }[]).map((a) => a.subject), who).not.toContain(SECRET);
    }
    expect(JSON.stringify((await get("owner", `/v1/links?urn=${PROJECT}&direction=outgoing`)).json)).toContain("Smith");
    // A delete that names the audience restricts the tombstone itself.
    const OTHER = "urn:admetos:operate:task:private2";
    await publish("operate", objEvent("operate", OTHER, "task.deleted", at(9), { audience: { principals: [OWNER] } }));
    expect(((await get("member", "/v1/activity?limit=100")).json.activity as { subject: string | null }[]).map((a) => a.subject)).not.toContain(OTHER);
  });

  it("pages links over what the reader may read, so no cursor names a record they were not shown", async () => {
    await seed();
    const walk = async (who: Who) => {
      const urns: string[] = [];
      const cursors: string[] = [];
      let after: string | null = null;
      for (let i = 0; i < 10; i++) {
        const r = await get(who, `/v1/links?urn=${OPEN}&direction=outgoing&limit=1${after ? `&after=${after}` : ""}`);
        expect(r.status, who).toBe(200);
        urns.push(...(r.json.outgoing as { urn: string }[]).map((l) => l.urn));
        after = (r.json.next as { outgoing: string | null }).outgoing;
        if (!after) break;
        cursors.push(atob(after.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (after.length % 4)) % 4)));
      }
      return { urns, cursors: cursors.join(" ") };
    };
    const member = await walk("member");
    expect(member.urns).toEqual([PROJECT]);
    expect(member.cursors).not.toContain(SECRET);
    const owner = await walk("owner");
    expect(owner.urns).toEqual([SECRET, PROJECT]);
  });

  it("leaves a restricted record's URN out of the fitness ranking for a reader outside it", async () => {
    const AGT = "agt_privateagent1";
    const GOV = `urn:admetos:govern:agent:${AGT}`;
    const OPS = "urn:admetos:operate:agent:hidden1";
    const CLAIMED = "urn:admetos:operate:claim:kf1";
    await publish("operate", objEvent("operate", OPS, "agent.updated", at(1), { object: { is: "agent", title: "Severance bot" }, links: [{ rel: "same_as", urn: GOV }], audience: { principals: [OWNER] } }));
    const made = new Date(h.state.clock - 2 * 86_400_000).toISOString();
    const claim = { version: 1, id: CLAIMED, subject: OPEN, claimant: { kind: "agent", id: AGT }, delegation: [], statement: "Done", check: { kind: "probe", probe: "operate.outcome", version: "1" }, madeAt: made, dueAt: new Date(h.state.clock + 5 * 86_400_000).toISOString() };
    const verdict = { version: 1, claim: CLAIMED, outcome: "met", grader: { kind: "probe", id: "operate.outcome", version: "1" }, observed: 1, at: new Date(h.state.clock - 86_400_000).toISOString() };
    await publish("operate", objEvent("operate", CLAIMED, "claim.graded", new Date(h.state.clock - 86_400_000).toISOString(), { claim, verdict, object: { is: "claim", title: "Done", state: "graded", outcome: "met" } }));
    const member = await get("member", "/v1/fitness/agents");
    expect(member.status).toBe(200);
    expect(JSON.stringify(member.json)).not.toContain(OPS);
    expect(JSON.stringify(member.json)).not.toContain("Severance bot");
    expect((member.json.agents as { id: string }[]).map((a) => a.id)).toEqual([GOV]);
    expect(JSON.stringify((await get("owner", "/v1/fitness/agents")).json)).toContain(OPS);
  });

  it("does not let restricted matches use up a search", async () => {
    await publish("operate", objEvent("operate", "urn:admetos:operate:task:visible1", "task.created", at(1), { object: { is: "work", title: "Quarterly review", state: "open" } }));
    // More than the whole scan a limit of 1 reads (MAX_IDENTITY plus a page, in pages of 30).
    for (let i = 0; i < MAX_IDENTITY + 70; i++) {
      await publish("operate", objEvent("operate", `urn:admetos:operate:task:hidden${i}`, "task.created", at(2 + i), { object: { is: "work", title: `Quarterly review ${i}`, state: "open" }, audience: { principals: [OWNER] } }));
    }
    const found = await get("member", "/v1/graph/search?q=quarterly&limit=1");
    expect((found.json.nodes as { id: string }[]).map((n) => n.id)).toEqual(["urn:admetos:operate:task:visible1"]);
    expect(((await get("owner", "/v1/graph/search?q=quarterly&limit=1")).json.nodes as { id: string }[])[0]!.id).not.toBe("urn:admetos:operate:task:visible1");
  });

  it("does not let restricted claims use up a node's claims", async () => {
    await seed();
    await publish("operate", objEvent("operate", "urn:admetos:operate:claim:public1", "claim.made", at(6), { object: { is: "claim", title: "The venue is booked", state: "open" }, links: [{ rel: "about", urn: OPEN }] }));
    for (let i = 0; i < MAX_CLAIMS; i++) {
      await publish("operate", objEvent("operate", `urn:admetos:operate:claim:private${i}`, "claim.made", at(10 + i), { object: { is: "claim", title: `Private ${i}`, state: "open" }, links: [{ rel: "about", urn: OPEN }], audience: { principals: [OWNER] } }));
    }
    const member = await get("member", `/v1/graph/nodes/${OPEN}`);
    expect((member.json.claims as { urn: string }[]).map((c) => c.urn)).toEqual(["urn:admetos:operate:claim:public1"]);
    const own = await get("owner", `/v1/graph/nodes/${OPEN}`);
    expect(own.json.claims).toHaveLength(MAX_CLAIMS);
    expect(own.json.truncated).toBe(true);
    expect(member.json.truncated).toBeUndefined();
  });

  it("does not let restricted neighbours use up a step of the neighbourhood", async () => {
    const ROOT = "urn:admetos:operate:project:wide1";
    const VISIBLE = "urn:admetos:operate:task:zz-visible";
    await publish("operate", objEvent("operate", ROOT, "project.created", at(1), { object: { is: "work", title: "Wide", state: "active" } }));
    await publish("operate", objEvent("operate", VISIBLE, "task.created", at(2), { object: { is: "work", title: "Open", state: "open" }, links: [{ rel: "part_of", urn: ROOT }] }));
    // More restricted neighbours than one step reads (500 links), all ordered before the visible one.
    for (let b = 0; b < 6; b++) {
      const events = Array.from({ length: 100 }, (_, i) =>
        objEvent("operate", `urn:admetos:operate:task:a${String(b * 100 + i).padStart(4, "0")}`, "task.created", at(3), {
          object: { is: "work", title: "Private", state: "open" },
          links: [{ rel: "part_of", urn: ROOT }],
          audience: { principals: [OWNER] },
        }),
      );
      const r = await h.call("POST", "/v1/events", await token({ app: "operate", org: ORG_A, scope: "events:publish" }), { events });
      expect(r.status, JSON.stringify(r.json)).toBe(200);
    }
    const around = await get("member", `/v1/graph/neighbours?urn=${ROOT}`);
    expect((around.json.nodes as { id: string }[]).map((n) => n.id)).toEqual([ROOT, VISIBLE]);
  });

  it("keeps a restricted run's verification out of a public agent's fitness for a reader outside it", async () => {
    const AGT = "agt_publicagent01";
    const GOV = `urn:admetos:govern:agent:${AGT}`;
    const OPS = "urn:admetos:operate:agent:public1";
    await publish("operate", objEvent("operate", OPS, "agent.updated", at(1), { object: { is: "agent", title: "Deck builder" }, links: [{ rel: "same_as", urn: GOV }] }));
    const run = (id: string, suite: string, audience?: unknown) =>
      objEvent("poggle", `urn:admetos:poggle:verification:${id}`, "verification.passed", new Date(h.state.clock - 86_400_000).toISOString(), {
        subjectUrn: OPS,
        suite,
        verdict: "pass",
        object: { is: "run", title: `Run ${id}`, state: "succeeded" },
        links: [{ rel: "about", urn: OPS }],
        ...(audience ? { audience } : {}),
      });
    await publish("poggle", run("r1", "deck-quality"));
    await publish("poggle", run("r2", "severance-review", { principals: [OWNER] }));
    for (const path of [`/v1/fitness/agents/${OPS}`, "/v1/fitness/agents"]) {
      const member = JSON.stringify((await get("member", path)).json);
      expect(member, path).toContain("deck-quality");
      expect(member, path).not.toContain("severance-review");
      expect(JSON.stringify((await get("owner", path)).json), path).toContain("severance-review");
    }
  });

  it("keeps a deleted restricted record restricted: its tombstone, the links to it and its history stay hidden", async () => {
    await seed();
    await publish("operate", objEvent("operate", SECRET, "task.deleted", at(20), {}));
    for (const who of ["member", "machine"] as const) {
      // The open task still holds its link to the deleted one, with the title it was given.
      const open = await get(who, `/v1/links?urn=${OPEN}&direction=outgoing`);
      expect(open.status, who).toBe(200);
      expect(JSON.stringify(open.json), who).not.toContain(SECRET);
      expect(JSON.stringify(open.json), who).not.toContain("Smith");
      expect((await get(who, `/v1/links?urn=${SECRET}`)).status, who).toBe(404);
      expect((await get(who, `/v1/graph/nodes/${SECRET}`)).status, who).toBe(404);
      const around = await get(who, `/v1/graph/neighbours?urn=${OPEN}&depth=2`);
      expect(JSON.stringify(around.json), who).not.toContain(SECRET);
    }
    // Its audience still sees the link to it and its history.
    expect(JSON.stringify((await get("owner", `/v1/links?urn=${OPEN}&direction=outgoing`)).json)).toContain(SECRET);
    const node = await get("owner", `/v1/graph/nodes/${SECRET}`);
    expect(node.status).toBe(200);
    expect((node.json.recent as { type: string }[]).map((e) => e.type)).toContain("com.admetos.operate.task.deleted");
  });

  it("keeps a remembered Drive folder's events out of the node's recent events", async () => {
    await publish("drive", objEvent("drive", FOLDER, "folder.updated", at(1), { object: { is: "document", title: "Board notes" } }));
    const memory = ev("drive", ORG_A.id, { type: "com.admetos.drive.memory.file_added", subject: FOLDER, time: at(2), data: { org: ORG_A.id, fileId: "fil_1", folderId: "fld_1", versionId: "ver_1" } });
    await publish("drive", memory);
    const node = await get("member", `/v1/graph/nodes/${FOLDER}`);
    expect(node.status).toBe(200);
    expect((node.json.recent as { type: string }[]).map((e) => e.type)).toEqual(["com.admetos.drive.folder.updated"]);
  });
});

describe("forgetting what Accounts says to (ADR 0020)", () => {
  const ADA = "usr_ada000001";
  const TASK = "urn:admetos:operate:task:t1";
  const accountsTok = (org: OrgClaim) => {
    h.state.installs.set(`${org.id}/accounts`, { scopes: ["events:publish"], subscribes: [] });
    return token({ app: "accounts", org: { ...org, role: "app" } as unknown as OrgClaim, scope: "events:publish", sub: "accounts" });
  };
  const accountsEvent = (org: OrgClaim, type: string, subject: string, data: Record<string, unknown>) =>
    createEvent({ source: "adm://accounts", type, subject, orgid: org.id, actortype: "system", actorid: "accounts", data });
  async function asAccounts(org: OrgClaim, e: EventEnvelope) {
    const r = await h.call("POST", "/v1/events", await accountsTok(org), { events: [e] });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
  }
  /** Ada does things in a workspace: a task with a card, a comment that follows from it (her id in its chain), a subscription. */
  async function seed(org: OrgClaim) {
    const tok = await token({ app: "operate", org: { ...org, role: "member" }, scope: "events:publish events:subscribe", sub: ADA });
    const first = ev("operate", org.id, { actorid: ADA, subject: TASK, data: { object: { is: "work", title: "Ada's task", state: "open" } } });
    expect((await h.call("POST", "/v1/events", tok, { events: [first] })).status).toBe(200);
    const follow = createEvent({ source: "adm://operate", type: "com.admetos.operate.comment.created", orgid: org.id, actortype: "system", actorid: "operate", causationid: first.id, data: {} });
    expect((await h.call("POST", "/v1/events", await token({ app: "operate", org: { ...org, role: "app" } as unknown as OrgClaim, scope: "events:publish", sub: "operate" }), { events: [follow] })).status).toBe(200);
    expect((await h.call("POST", "/v1/subscriptions", await token({ app: "operate", org, scope: "events:subscribe" }), { filter: "com.admetos.operate.*", endpoint: "https://hooks.example.com/a" })).status).toBe(201);
    return { first, follow };
  }
  const rowsFor = (orgid: string) => {
    const tables = ["events", "outbox", "subscriptions", "objects", "links", "erasures"];
    return Object.fromEntries(tables.map((t) => [t, (h.raw.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE orgid = ?`).get(orgid) as { n: number }).n]));
  };
  const envelope = (orgid: string, id: string) => JSON.parse((h.raw.prepare("SELECT envelope FROM events WHERE orgid = ? AND id = ?").get(orgid, id) as { envelope: string }).envelope) as EventEnvelope;

  it("takes an erased person's id out of the workspace's events, and only that workspace's", async () => {
    const a = await seed(ORG_A);
    const b = await seed(ORG_B);
    expect(envelope(ORG_A.id, a.follow.id).originchain).toContain(`user:${ADA}#`);
    await asAccounts(ORG_A, accountsEvent(ORG_A, ACCOUNTS_EVENT_TYPES.personErased, accountsUrn("person", ADA), { org: ORG_A.id, userId: ADA, by: ADA }));
    // Small steps until it is done.
    for (let i = 0; i < 5; i++) await forget(h.d1, h.state.clock, 1);
    expect(envelope(ORG_A.id, a.first.id).actorid).toBe(ERASED);
    expect(envelope(ORG_A.id, a.follow.id).originchain).toContain(`user:${ERASED}#`);
    expect(JSON.stringify(h.raw.prepare("SELECT envelope FROM events WHERE orgid = ?").all(ORG_A.id))).not.toContain(ADA.slice(4) + '"');
    expect(envelope(ORG_A.id, a.first.id).id).toBe(a.first.id);
    expect((h.raw.prepare("SELECT done_at FROM erasures WHERE orgid = ?").get(ORG_A.id) as { done_at: number | null }).done_at).not.toBeNull();
    // Globex never heard it.
    expect(envelope(ORG_B.id, b.first.id).actorid).toBe(ADA);
    expect(envelope(ORG_B.id, b.follow.id).originchain).toContain(`user:${ADA}#`);
  });

  it("purges an unfinished workspace before rechecking finished ones", async () => {
    await seed(ORG_A);
    await asAccounts(ORG_A, accountsEvent(ORG_A, ACCOUNTS_EVENT_TYPES.organizationDeleted, accountsUrn("organization", ORG_A.id), { org: ORG_A.id, by: "usr_owner0001" }));
    h.state.clock += ORG_PURGE_GRACE_MS;
    // More finished workspaces, due earlier, than one run takes.
    for (let i = 0; i < 20; i++) h.raw.prepare("INSERT INTO org_purges (orgid, requested_at, purge_after, done_at) VALUES (?, 0, 1, ?)").run(`org_done${i}`, h.state.clock - 1000);
    await forget(h.d1, h.state.clock);
    expect(rowsFor(ORG_A.id).events).toBe(0);
  });

  it("acts only on Accounts' word, about the workspace it is published in", async () => {
    await seed(ORG_A);
    // Another org named in the data is not this one.
    await asAccounts(ORG_A, accountsEvent(ORG_A, ACCOUNTS_EVENT_TYPES.organizationDeleted, accountsUrn("organization", ORG_B.id), { org: ORG_B.id, by: "usr_owner0001" }));
    expect(h.raw.prepare("SELECT * FROM org_purges").all()).toEqual([]);
    // No other app may publish Accounts' events at all.
    const forged = createEvent({ source: "adm://operate", type: ACCOUNTS_EVENT_TYPES.organizationDeleted, orgid: ORG_A.id, actortype: "system", actorid: "operate", data: { org: ORG_A.id, by: "x" } });
    expect((await h.call("POST", "/v1/events", await token({ app: "operate", org: { ...ORG_A, role: "app" } as unknown as OrgClaim, scope: "events:publish", sub: "operate" }), { events: [forged] })).status).toBe(403);
    expect(h.raw.prepare("SELECT * FROM org_purges").all()).toEqual([]);
    // Nor may Accounts' token for one workspace speak for another under a consent grant.
    const admin = await token({ app: "console", org: ORG_B, scope: "org:admin" });
    const grant = await h.call("POST", "/v1/consents", admin, { granteeOrgId: ORG_A.id, granteeApp: "accounts", filter: "com.admetos.accounts.*" });
    expect(grant.status).toBe(201);
    const consentid = String(grant.json.id);
    const viaConsent = (type: string, subject: string, data: Record<string, unknown>) => ({ ...accountsEvent(ORG_B, type, subject, data), consentid });
    await asAccounts(ORG_A, viaConsent(ACCOUNTS_EVENT_TYPES.organizationDeleted, accountsUrn("organization", ORG_B.id), { org: ORG_B.id, by: "usr_owner0001" }));
    await asAccounts(ORG_A, viaConsent(ACCOUNTS_EVENT_TYPES.personErased, accountsUrn("person", ADA), { org: ORG_B.id, userId: ADA, by: ADA }));
    expect(h.raw.prepare("SELECT * FROM org_purges").all()).toEqual([]);
    expect(h.raw.prepare("SELECT * FROM erasures").all()).toEqual([]);
  });

  it("deletes everything a deleted workspace left, after its last events had time to go out, then takes nothing more", async () => {
    await seed(ORG_A);
    await seed(ORG_B);
    // A consumer holding more pending rows than one purge step takes.
    h.raw.prepare("INSERT INTO consumers (id, orgid, app, name, filter, ack_floor, max_attempts, lease_ms, created_at) VALUES ('cns_a', ?, 'operate', 'work', '*', 0, 5, 30000, 0)").run(ORG_A.id);
    for (let seq = 1; seq <= 5; seq++) h.raw.prepare("INSERT INTO consumer_pending (consumer_id, seq, event_id, subject, attempts, leased_until) VALUES ('cns_a', ?, ?, ?, 0, 0)").run(seq, `evt_${seq}`, TASK);
    const pending = () => (h.raw.prepare("SELECT COUNT(*) AS n FROM consumer_pending WHERE consumer_id = 'cns_a'").get() as { n: number }).n;
    await asAccounts(ORG_A, accountsEvent(ORG_A, ACCOUNTS_EVENT_TYPES.organizationDeleted, accountsUrn("organization", ORG_A.id), { org: ORG_A.id, by: "usr_owner0001" }));
    // Within the grace nothing goes: the deletion itself is still being delivered.
    await forget(h.d1, h.state.clock + ORG_PURGE_GRACE_MS - 1);
    expect(rowsFor(ORG_A.id).events).toBeGreaterThan(0);
    h.state.clock += ORG_PURGE_GRACE_MS;
    for (let i = 0; i < 4; i++) await forget(h.d1, h.state.clock, 2);
    expect(Object.values(rowsFor(ORG_A.id)).every((n) => n === 0), JSON.stringify(rowsFor(ORG_A.id))).toBe(true);
    expect(pending()).toBe(0);
    expect((h.raw.prepare("SELECT COUNT(*) AS n FROM consumers WHERE orgid = ?").get(ORG_A.id) as { n: number }).n).toBe(0);
    expect((h.raw.prepare("SELECT done_at FROM org_purges WHERE orgid = ?").get(ORG_A.id) as { done_at: number | null }).done_at).not.toBeNull();
    expect(rowsFor(ORG_B.id).events).toBe(2);
    const late = await h.call("POST", "/v1/events", await token({ app: "operate", org: ORG_A, scope: "events:publish" }), { events: [ev("operate", ORG_A.id)] });
    expect(late.status).toBe(410);
    expect((await h.call("POST", "/v1/events", await token({ app: "operate", org: ORG_B, scope: "events:publish" }), { events: [ev("operate", ORG_B.id)] })).status).toBe(200);
  });
});

describe("the fitness ledger over HTTP (ADR 0068)", () => {
  const AGT_ID = "agt_builder0001";
  const GOV = `urn:admetos:govern:agent:${AGT_ID}`;
  const OPS = "urn:admetos:operate:agent:a1";
  const TASK = "urn:admetos:operate:task:t1";
  const day = 86_400_000;
  const reader = (org = ORG_A, scope = "events:read") => token({ app: "accounts", org, scope });
  const get = async (path: string, org = ORG_A) => h.call("GET", path, await reader(org));
  async function publish(app: string, e: EventEnvelope, org = ORG_A) {
    const r = await h.call("POST", "/v1/events", await token({ app, org, scope: "events:publish" }), { events: [e] });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
  }
  async function seed(org = ORG_A) {
    const made = new Date(h.state.clock - 2 * day).toISOString();
    await publish("operate", ev("operate", org.id, { type: "com.admetos.operate.agent.updated", subject: OPS, data: { object: { is: "agent", title: "Deck builder" }, links: [{ rel: "same_as", urn: GOV }] } }), org);
    const id = "urn:admetos:operate:claim:k1";
    const claim = { version: 1, id, subject: TASK, claimant: { kind: "agent", id: AGT_ID }, delegation: [], statement: "The deck goes out", check: { kind: "probe", probe: "operate.outcome", version: "1" }, madeAt: made, dueAt: new Date(h.state.clock + 5 * day).toISOString() };
    const verdict = { version: 1, claim: id, outcome: "met", grader: { kind: "probe", id: "operate.outcome", version: "1" }, observed: 1, at: new Date(h.state.clock - day).toISOString() };
    await publish("operate", ev("operate", org.id, { type: "com.admetos.operate.claim.graded", subject: id, data: { claim, verdict, object: { is: "claim", title: "The deck goes out", state: "graded", outcome: "met" }, links: [{ rel: "about", urn: TASK }] } }), org);
  }

  it("answers one agent under any of its names, and a ranked list", async () => {
    await seed();
    const one = await get(`/v1/fitness/agents/${OPS}`);
    expect(one.status).toBe(200);
    expect(one.json).toMatchObject({ id: GOV, title: "Deck builder", agentIds: [AGT_ID], claims: { made: 0, counts: { met: 1 } }, fitness: { state: "insufficient" } });
    expect((await get(`/v1/fitness/agents/${GOV}?days=7`)).json).toMatchObject({ id: GOV, claims: { counts: { met: 1 } } });
    const list = await get("/v1/fitness/agents?limit=5");
    expect((list.json.agents as { id: string }[]).map((a) => a.id)).toEqual([GOV]);
    expect(list.json.truncated).toBe(false);
  });

  it("refuses bad input, is not about non-agents, and is bound to the token's org", async () => {
    await seed();
    expect((await get(`/v1/fitness/agents/${TASK}`)).status).toBe(404);
    expect((await get("/v1/fitness/agents/not-a-urn")).status).toBe(400);
    expect((await get(`/v1/fitness/agents/${OPS}?days=0`)).status).toBe(400);
    expect((await get(`/v1/fitness/agents/${OPS}?days=366`)).status).toBe(400);
    expect((await get("/v1/fitness/agents?limit=101")).status).toBe(400);
    expect((await get(`/v1/fitness/agents/${OPS}`, ORG_B)).status).toBe(404);
    expect((await get("/v1/fitness/agents", ORG_B)).json.agents).toEqual([]);
    for (const path of [`/v1/fitness/agents/${OPS}`, "/v1/fitness/agents"]) {
      expect((await h.call("GET", path, await reader(ORG_A, "events:subscribe"))).status).toBe(403);
      expect((await h.call("GET", path, null)).status).toBe(401);
    }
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

  it("gives a remembered folder's events to Stored alone, on every read path", async () => {
    h.state.installs.set(`${ORG_A.id}/drive`, { scopes: ["events:publish", "events:subscribe"], subscribes: ["com.admetos.*"] });
    for (const app of ["stored", "operate"]) {
      const r = await h.call("POST", "/v1/subscriptions", await subTok(app), { filter: "com.admetos.drive.*", endpoint: `https://hooks.example.com/${app}` });
      expect(r.status).toBe(201);
    }
    const memory = ev("drive", ORG_A.id, { type: "com.admetos.drive.memory.file_added", actortype: "system", actorid: "drive", data: { fileId: "fil_x" } });
    const created = ev("drive", ORG_A.id, { type: "com.admetos.drive.file.created", actortype: "system", actorid: "drive", data: { fileId: "fil_x" } });
    expect((await h.call("POST", "/v1/events", await machine("drive", "events:publish"), { events: [memory, created] })).status).toBeLessThan(300);
    await h.drain();
    const to = (app: string) => h.posts.filter((p) => p.url.includes(`/${app}`)).map((p) => (JSON.parse(p.body) as { type: string }).type).sort();
    expect(to("stored")).toEqual(["com.admetos.drive.file.created", "com.admetos.drive.memory.file_added"]);
    expect(to("operate")).toEqual(["com.admetos.drive.file.created"]);
    const read = async (app: string) => ((await h.call("GET", "/v1/events", await subTok(app))).json.events as { type: string }[]).map((e) => e.type);
    expect(await read("stored")).toContain("com.admetos.drive.memory.file_added");
    expect(await read("operate")).not.toContain("com.admetos.drive.memory.file_added");
    expect(await read("operate")).toContain("com.admetos.drive.file.created");
    // Pull: the event Operate may not receive is acknowledged unseen, so its floor still moves past it.
    for (const app of ["stored", "operate"]) expect((await h.call("PUT", "/v1/consumers/work", await subTok(app), { filter: "com.admetos.drive.*", start: "beginning" })).status).toBe(201);
    const pulled = async (app: string) => {
      const r = await h.call("POST", "/v1/consumers/work/pull", await subTok(app), { max: 10 });
      const got = r.json.events as { id: string; event: { type: string } }[];
      await h.call("POST", "/v1/consumers/work/ack", await subTok(app), { ids: got.map((g) => g.id) });
      return got.map((g) => g.event.type).sort();
    };
    expect(await pulled("stored")).toEqual(["com.admetos.drive.file.created", "com.admetos.drive.memory.file_added"]);
    expect(await pulled("operate")).toEqual(["com.admetos.drive.file.created"]);
    const consumer = await h.call("GET", "/v1/consumers/work", await subTok("operate"));
    expect(consumer.json.lag).toMatchObject({ pending: 0 });
    // Neither the org's realtime channel nor its activity view carries it.
    expect(h.realtime.messages.map((m) => (m.data as { type: string }).type)).not.toContain("com.admetos.drive.memory.file_added");
    expect(h.realtime.messages.map((m) => (m.data as { type: string }).type)).toContain("com.admetos.drive.file.created");
    const activity = await h.call("GET", "/v1/activity", await token({ app: "operate", org: { ...ORG_A, role: "owner" }, scope: "events:read" }));
    expect((activity.json.activity as { type: string }[]).map((a) => a.type)).toEqual(["com.admetos.drive.file.created"]);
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

describe("an app's removal reaches the app it removed", () => {
  const subTok = (app = "stored", org: OrgClaim = ORG_A) => token({ app, org, scope: "events:subscribe" });
  /** Accounts' platform token in an org: it publishes there installed or not (specs/events.md, "Platform publishers"). */
  const accountsTok = (org: OrgClaim) => {
    h.state.installs.set(`${org.id}/accounts`, { scopes: ["events:publish"], subscribes: [] });
    return token({ app: "accounts", org: { ...org, role: "app" } as unknown as OrgClaim, scope: "events:publish", sub: "accounts" });
  };
  const subRow = (id: string) => h.raw.prepare("SELECT disabled_reason FROM subscriptions WHERE id = ?").get(id) as { disabled_reason: string | null } | undefined;
  const postsTo = (host: string) => h.posts.filter((p) => new URL(p.url).host === host).map((p) => JSON.parse(p.body) as EventEnvelope);

  async function subscribe(app: string, filter: string, host: string, org: OrgClaim = ORG_A) {
    const r = await h.call("POST", "/v1/subscriptions", await subTok(app, org), { filter, endpoint: `https://${host}/events` });
    expect(r.status).toBe(201);
    return String(r.json.id);
  }

  /** What Accounts does: remove the installation, then publish installation.removed about it. */
  async function removeApp(app: string, org: OrgClaim = ORG_A, id = `inst_${app}_${org.slug}`) {
    const key = `${org.id}/${app}`;
    h.state.removed.set(key, { id, grant: h.state.installs.get(key)!, removedAt: h.state.clock });
    h.state.installs.delete(key);
    h.state.clock += 1000;
    return publishRemoval(app, org, id);
  }

  async function publishRemoval(app: string, org: OrgClaim, id: string, data: Record<string, unknown> = {}) {
    const e = createEvent({
      source: "adm://accounts",
      type: ACCOUNTS_EVENT_TYPES.installationRemoved,
      subject: accountsUrn("installation", id),
      orgid: org.id,
      actortype: "system",
      actorid: "accounts",
      data: { org: org.id, appId: app, installationId: id, by: "usr_owner0001", ...data },
    });
    expect((await h.call("POST", "/v1/events", await accountsTok(org), { events: [e] })).status).toBe(200);
    return e;
  }

  it("sends the removed app exactly its installation.removed, once, and deletes the subscription", async () => {
    const goodbye = await subscribe("stored", "com.admetos.accounts.*", "stored.example");
    const work = await subscribe("stored", "com.admetos.operate.*", "stored-work.example");
    const removal = await removeApp("stored");
    await h.drain();

    expect(postsTo("stored.example").map((e) => e.id)).toEqual([removal.id]);
    expect(postsTo("stored-work.example")).toEqual([]);
    expect(subRow(goodbye)).toBeUndefined();
    // Its other subscriptions are turned off as for any removal, and can be enabled after a reinstall.
    await h.call("POST", "/v1/events", await token({ app: "operate", org: ORG_A, scope: "events:publish" }), { events: [ev("operate", ORG_A.id)] });
    await h.drain();
    expect(subRow(work)).toEqual({ disabled_reason: "uninstalled" });
    expect(postsTo("stored-work.example")).toEqual([]);
  });

  it("still reaches a subscription a delivery turned off once the app was gone", async () => {
    const goodbye = await subscribe("stored", "com.admetos.*", "stored.example");
    // An event published before the removal, delivered after it, meets the app uninstalled and turns it off.
    await h.call("POST", "/v1/events", await token({ app: "operate", org: ORG_A, scope: "events:publish" }), { events: [ev("operate", ORG_A.id)] });
    await h.drainOnce();
    const removal = await removeApp("stored");
    await h.drainOnce(); // the earlier delivery: dropped, the subscription off
    expect(subRow(goodbye)).toEqual({ disabled_reason: "uninstalled" });
    await h.drain();
    expect(postsTo("stored.example").map((e) => e.type)).toEqual([removal.type]);
    expect(subRow(goodbye)).toBeUndefined();
  });

  it("does not wake a subscription turned off by an earlier removal", async () => {
    const id = await subscribe("stored", "com.admetos.accounts.*", "stored.example");
    const grant = h.state.installs.get(`${ORG_A.id}/stored`)!;
    h.state.installs.delete(`${ORG_A.id}/stored`);
    await h.call("POST", "/v1/events", await accountsTok(ORG_A), { events: [createEvent({ source: "adm://accounts", type: ACCOUNTS_EVENT_TYPES.memberRemoved, orgid: ORG_A.id, actortype: "system", actorid: "accounts", data: {} })] });
    await h.drain(); // turned off: removed long ago
    h.state.clock += 60_000;
    h.state.installs.set(`${ORG_A.id}/stored`, grant); // installed again, not re-enabled
    await removeApp("stored");
    await h.drain();
    expect(postsTo("stored.example")).toEqual([]);
    expect(subRow(id)).toEqual({ disabled_reason: "uninstalled" });
  });

  it("goes to every other subscribed app as before", async () => {
    await subscribe("stored", "com.admetos.accounts.installation.*", "stored.example");
    await subscribe("operate", "com.admetos.accounts.*", "operate.example");
    const removal = await removeApp("stored");
    await h.drain();
    expect(postsTo("operate.example").map((e) => e.id)).toEqual([removal.id]);
    expect(postsTo("stored.example").map((e) => e.id)).toEqual([removal.id]);
    // Operate's subscription is an ordinary one: it stays.
    expect(h.raw.prepare("SELECT count(*) AS n FROM subscriptions WHERE app = 'operate' AND disabled_at IS NULL").get()).toEqual({ n: 1 });
  });

  it("sends the removed app nothing afterwards, of any type", async () => {
    await subscribe("stored", "com.admetos.*", "stored.example");
    await removeApp("stored");
    await h.drain();
    expect(postsTo("stored.example")).toHaveLength(1);
    await h.call("POST", "/v1/events", await accountsTok(ORG_A), {
      events: [createEvent({ source: "adm://accounts", type: ACCOUNTS_EVENT_TYPES.organizationDeleted, orgid: ORG_A.id, actortype: "system", actorid: "accounts", data: { org: ORG_A.id, by: "usr_owner0001" } })],
    });
    await h.call("POST", "/v1/events", await token({ app: "operate", org: ORG_A, scope: "events:publish" }), { events: [ev("operate", ORG_A.id)] });
    // Another app's removal is not the removed app's either.
    await removeApp("operate");
    await h.drain();
    expect(postsTo("stored.example")).toHaveLength(1);
  });

  it("is idempotent: a redelivered fan-out or delivery, or the event published again, sends nothing more", async () => {
    await subscribe("stored", "com.admetos.accounts.*", "stored.example");
    const removal = await removeApp("stored");
    const fanout = h.sent[0]!.body;
    await h.drainOnce();
    const deliver = h.sent[0]!.body;
    expect(deliver).toMatchObject({ kind: "deliver", final: true });
    await h.drain();
    h.sent.push({ body: fanout, attempts: 2 }, { body: deliver, attempts: 2 });
    await h.drain();
    expect((await h.call("POST", "/v1/events", await accountsTok(ORG_A), { events: [removal] })).status).toBe(200);
    await h.drain();
    expect(postsTo("stored.example")).toHaveLength(1);
  });

  it("never sends one workspace's removal to the app in another", async () => {
    await subscribe("stored", "com.admetos.accounts.*", "stored-a.example", ORG_A);
    await subscribe("stored", "com.admetos.accounts.*", "stored-b.example", ORG_B);
    const removal = await removeApp("stored", ORG_B);
    await h.drain();
    expect(postsTo("stored-b.example").map((e) => e.id)).toEqual([removal.id]);
    expect(postsTo("stored-a.example")).toEqual([]);
    // Nor does an event in A naming B's installation open a final delivery in A.
    const inA = await subscribe("stored", "com.admetos.accounts.*", "stored-a2.example", ORG_A);
    h.state.removed.set(`${ORG_A.id}/stored`, { id: "inst_stored_a", grant: h.state.installs.get(`${ORG_A.id}/stored`)!, removedAt: h.state.clock });
    h.state.installs.delete(`${ORG_A.id}/stored`);
    h.state.clock += 1000;
    await publishRemoval("stored", ORG_A, (removal.data as { installationId: string }).installationId);
    await h.drain();
    expect(postsTo("stored-a.example")).toEqual([]);
    expect(postsTo("stored-a2.example")).toEqual([]);
    expect(subRow(inA)).toEqual({ disabled_reason: "uninstalled" });
  });

  it("sends nothing for a removal whose payload or subject does not match the installation", async () => {
    await subscribe("stored", "com.admetos.accounts.*", "stored.example");
    const id = "inst_stored_acme";
    h.state.removed.set(`${ORG_A.id}/stored`, { id, grant: h.state.installs.get(`${ORG_A.id}/stored`)!, removedAt: h.state.clock });
    h.state.installs.delete(`${ORG_A.id}/stored`);
    h.state.clock += 1000;
    await publishRemoval("stored", ORG_A, id, { org: ORG_B.id });
    await publishRemoval("stored", ORG_A, "inst_somebody_else", { installationId: id });
    await publishRemoval("operate", ORG_A, id);
    await h.drain();
    expect(postsTo("stored.example")).toEqual([]);
  });

  it("retries a failing endpoint like any delivery, then deletes the subscription", async () => {
    const id = await subscribe("stored", "com.admetos.accounts.*", "stored.example");
    h.setResponse(() => new Response("down", { status: 503 }));
    await removeApp("stored");
    await h.drainOnce(); // fanout
    for (let attempt = 1; attempt <= MAX_DELIVERY_ATTEMPTS; attempt++) {
      const out = await h.drainOnce();
      if (attempt < MAX_DELIVERY_ATTEMPTS) {
        expect(out.retried).toHaveLength(1);
        h.sent.push({ body: out.retried[0]!.body, attempts: attempt + 1 });
      } else expect(out.retried).toEqual([]);
    }
    expect(h.posts).toHaveLength(MAX_DELIVERY_ATTEMPTS);
    expect(subRow(id)).toBeUndefined();
    expect(h.raw.prepare("SELECT count(*) AS n FROM dead_letters").get()).toEqual({ n: 0 });
  });

  it("deletes the subscription when the queue gives the final delivery up", async () => {
    const id = await subscribe("stored", "com.admetos.accounts.*", "stored.example");
    await removeApp("stored");
    await h.drainOnce(); // fanout
    await h.drainDeadLetterQueue();
    expect(subRow(id)).toBeUndefined();
  });

  it("sends nothing on this path to an app installed again before it went out", async () => {
    const id = await subscribe("stored", "com.admetos.accounts.*", "stored.example");
    const grant = h.state.installs.get(`${ORG_A.id}/stored`)!;
    await removeApp("stored");
    await h.drainOnce(); // fanout: the final delivery is queued
    h.state.installs.set(`${ORG_A.id}/stored`, grant);
    await h.drain();
    expect(h.posts).toEqual([]);
    expect(subRow(id)).toEqual({ disabled_reason: null });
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
    h.raw.prepare("SELECT disabled_reason, consecutive_failures, failing_since, paused_until, pause_count FROM subscriptions WHERE id = ?").get(id) as {
      disabled_reason: string | null;
      consecutive_failures: number;
      failing_since: number | null;
      paused_until: number | null;
      pause_count: number;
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

  it("marks and audits only the replay that actually fits and leaves a full subscription retryable", async () => {
    const id = await subscribe();
    const events = await publish(3);
    h.setResponse(() => new Response("down", {status:410}));
    await h.drain();
    const ids = (h.raw.prepare("SELECT seq FROM dead_letters ORDER BY seq").all()).map(r => `dl_${r.seq}`);
    expect(ids).toHaveLength(3);
    h.raw.prepare("UPDATE subscriptions SET paused_until=? WHERE id=?").run(h.state.clock+60_000, id);
    h.raw.prepare(`WITH RECURSIVE old(i) AS (VALUES (1) UNION ALL SELECT i+1 FROM old WHERE i<9999)
      INSERT INTO held_deliveries(orgid,subscription_id,event_id,held_at)
      SELECT ?,?,'waiting'||i,? FROM old`).run(ORG_A.id,id,h.state.clock);
    const auth = await subTok();
    const replay = () => h.call("POST", `/v1/subscriptions/${id}/redeliver`, auth);
    expect((await replay()).json.redelivered).toEqual([ids[0]]);
    expect((await replay()).json.redelivered).toEqual([]);
    expect((await h.call("POST", `/v1/failed-deliveries/${ids[2]}/redeliver`, auth)).json.redelivered).toEqual([]);
    expect(h.sent).toHaveLength(0);
    expect(h.raw.prepare("SELECT event_id AS id FROM held_deliveries ORDER BY seq DESC LIMIT 1").get())
      .toEqual({id:events[0]!.id});
    expect(h.raw.prepare("SELECT redelivered_at AS at,status FROM dead_letters ORDER BY seq").all())
      .toEqual([{at:h.state.clock,status:410},{at:null,status:410},{at:null,status:410}]);
    h.raw.prepare("DELETE FROM held_deliveries WHERE event_id LIKE 'waiting%'").run();
    expect((await replay()).json.redelivered).toEqual(ids.slice(1));
    expect(h.raw.prepare("SELECT dead_letters AS ids FROM redelivery_audit ORDER BY rowid").all())
      .toEqual([{ids:JSON.stringify(ids.slice(0,1))},{ids:JSON.stringify(ids.slice(1))}]);
  });

  it("rolls a replay back with its audit, and recovers an admitted replay after a queue outage", async () => {
    const id = await subscribe();
    await publish(1);
    h.setResponse(() => new Response("down", {status:410}));
    await h.drain();
    const auth = await subTok();
    const replay = () => h.call("POST", `/v1/subscriptions/${id}/redeliver`, auth);
    h.raw.exec("CREATE TRIGGER unavailable BEFORE INSERT ON redelivery_audit BEGIN SELECT RAISE(ABORT,'no audit'); END");
    expect((await replay()).status).toBeGreaterThanOrEqual(500);
    expect(h.sent).toHaveLength(0);
    expect(h.raw.prepare("SELECT count(*) AS n FROM held_deliveries").get()).toEqual({n:0});
    expect(h.raw.prepare("SELECT redelivered_at AS at FROM dead_letters").get()).toEqual({at:null});
    h.raw.exec("DROP TRIGGER unavailable");
    h.state.queueDown = true;
    expect((await replay()).json.redelivered).toHaveLength(1);
    expect(h.raw.prepare("SELECT count(*) AS n FROM redelivery_audit").get()).toEqual({n:1});
    expect(h.raw.prepare("SELECT count(*) AS n FROM held_deliveries WHERE inflight_at IS NULL").get()).toEqual({n:1});
    h.state.queueDown = false;
    expect((await h.tick()).released).toBe(1);
    h.setResponse(() => new Response("ok"));
    await h.drain();
    expect(h.raw.prepare("SELECT count(*) AS n FROM dead_letters").get()).toEqual({n:0});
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

  it("pauses a subscription after ten exhausted deliveries in a row, announces it, and holds new deliveries", async () => {
    const id = await subscribe();
    await publish(10);
    h.setResponse(() => new Response("down", { status: 500 }));
    await h.drainOnce(); // fanout
    await lastAttempt();
    expect(subRow(id)).toMatchObject({ disabled_reason: null, consecutive_failures: 10, paused_until: h.state.clock + PAUSE_BASE_MS, pause_count: 1 });

    const notice = h.raw.prepare("SELECT envelope, publisher_app FROM events WHERE type = ?").get(SUBSCRIPTION_PAUSED_TYPE) as { envelope: string; publisher_app: string };
    expect(notice.publisher_app).toBe("events");
    const e = Envelope.parse(JSON.parse(notice.envelope));
    expect(e).toMatchObject({ source: "adm://events", subject: id, orgid: ORG_A.id, actortype: "system", actorid: "events" });
    expect(e.data).toEqual({
      subscriptionId: id,
      app: "stored",
      reason: "failing",
      consecutiveFailures: 10,
      failingSince: new Date(h.state.clock).toISOString(),
      probeAt: new Date(h.state.clock + PAUSE_BASE_MS).toISOString(),
    });
    expect(JSON.stringify(e)).not.toContain("hooks.example.com");
    expect(h.sent).toEqual([{ body: { kind: "fanout", orgid: ORG_A.id, id: e.id }, attempts: 1 }]);
    const activity = await h.call("GET", "/v1/activity", await token({ app: "stored", org: ORG_A, scope: "events:read" }));
    expect((activity.json.activity as { type: string }[])[0]!.type).toBe(SUBSCRIPTION_PAUSED_TYPE);

    // Paused means held, not lost: new events wait, nothing is sent to fail, and the app sees the backlog.
    await h.drain();
    h.posts.length = 0;
    const [later] = await publish();
    await h.drain();
    expect(h.posts).toEqual([]);
    const listed = await h.call("GET", "/v1/subscriptions", await subTok());
    expect(listed.json.subscriptions).toEqual([
      expect.objectContaining({ id, status: "paused", disabledReason: null, consecutiveFailures: 10, pausedUntil: h.state.clock + PAUSE_BASE_MS, lag: { held: 1, oldestHeldAt: h.state.clock, inFlight: 0 } }),
    ]);
    expect(h.raw.prepare("SELECT event_id FROM held_deliveries WHERE subscription_id = ?").all(id)).toEqual([{ event_id: later!.id }]);
  });

  it("probes a paused subscription when the pause lapses: a failure pauses longer, a success resumes and releases the backlog in order", async () => {
    const id = await subscribe();
    await publish(10);
    h.setResponse(() => new Response("down", { status: 500 }));
    await h.drainOnce(); // fanout
    await lastAttempt();
    await h.drain();
    const held = await publish(3);
    await h.drain();
    h.posts.length = 0;

    // Not yet: no probe before the pause lapses.
    expect(await h.tick()).toEqual({ probes: 0, released: 0, shed: 0 });
    h.state.clock += PAUSE_BASE_MS;
    expect((await h.tick()).probes).toBe(1);
    expect(h.sent).toEqual([{ body: { kind: "deliver", orgid: ORG_A.id, eventId: held[0]!.id, subscriptionId: id, probe: true, claim: expect.any(String) }, attempts: 1 }]);
    // One attempt, still failing: paused again for longer, and the held row stays.
    expect((await h.drainOnce()).retried).toEqual([]);
    expect(h.posts).toHaveLength(1);
    expect(subRow(id)).toMatchObject({ pause_count: 2 });
    expect(subRow(id).paused_until).toBeGreaterThan(h.state.clock + PAUSE_BASE_MS);
    expect(h.raw.prepare("SELECT count(*) AS n FROM held_deliveries WHERE subscription_id = ?").get(id)).toEqual({ n: 3 });
    expect((await h.tick()).probes).toBe(0);

    h.state.clock = subRow(id).paused_until!;
    h.setResponse(() => new Response("ok"));
    expect((await h.tick()).probes).toBe(1);
    await h.drainOnce(); // the probe: through, so the subscription resumes and the rest of the backlog is released
    expect(subRow(id)).toMatchObject({ paused_until: null, pause_count: 0, consecutive_failures: 0 });
    const resumed = h.raw.prepare("SELECT envelope FROM events WHERE type = ?").get(SUBSCRIPTION_RESUMED_TYPE) as { envelope: string };
    expect(JSON.parse(resumed.envelope).data).toEqual({ subscriptionId: id, app: "stored", held: 2 });
    await h.drain();
    const delivered = h.posts.filter((p) => p.url.includes("hooks.example.com")).map((p) => JSON.parse(p.body).id);
    expect(delivered.slice(0, 4)).toEqual([held[0]!.id, held[0]!.id, held[1]!.id, held[2]!.id]);
    expect(h.raw.prepare("SELECT count(*) AS n FROM held_deliveries").get()).toEqual({ n: 0 });
    expect((await h.call("GET", "/v1/subscriptions", await subTok())).json.subscriptions).toEqual([expect.objectContaining({ id, status: "active", lag: { held: 0, oldestHeldAt: null, inFlight: 0 } })]);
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
    expect(subRow(id)).toMatchObject({ disabled_reason: null, consecutive_failures: 1, paused_until: null });
  });

  it("pauses a subscription after 24 hours of failure", async () => {
    const id = await subscribe();
    h.setResponse(() => new Response("down", { status: 500 }));
    await publish();
    await h.drainOnce(); // fanout
    await lastAttempt();
    h.state.clock += PAUSE_AFTER_FAILING_MS;
    await publish();
    await h.drainOnce(); // fanout
    await lastAttempt();
    expect(subRow(id)).toMatchObject({ disabled_reason: null, consecutive_failures: 2, pause_count: 1 });
    expect(subRow(id).paused_until).not.toBeNull();
  });

  it("resumes a paused subscription at once on an explicit enable, and redelivered dead letters join the backlog while paused", async () => {
    const id = await subscribe();
    await publish(10);
    h.setResponse(() => new Response("down", { status: 500 }));
    await h.drainOnce(); // fanout
    await lastAttempt();
    await h.drain();
    // A redelivery asked for while paused waits with the backlog rather than failing again.
    expect((await h.call("POST", `/v1/subscriptions/${id}/redeliver`, await subTok())).json.redelivered).toHaveLength(10);
    await h.drain();
    expect(h.raw.prepare("SELECT count(*) AS n FROM held_deliveries WHERE subscription_id = ?").get(id)).toEqual({ n: 10 });
    expect((await h.call("POST", `/v1/subscriptions/${id}/enable`, await subTok("operate"))).status).toBe(404);

    h.setResponse(() => new Response("ok"));
    const enabled = await h.call("POST", `/v1/subscriptions/${id}/enable`, await subTok());
    expect(enabled.json).toMatchObject({ status: "active", pausedUntil: null });
    await h.drain();
    // Ten failed last attempts, then ten deliveries from the backlog.
    expect(h.posts).toHaveLength(20);
    expect((await h.call("GET", "/v1/failed-deliveries", await subTok())).json.failures).toEqual([]);
    expect(subRow(id)).toMatchObject({ consecutive_failures: 0, paused_until: null });
  });

  it("sheds deliveries held too long into dead letters, and forgets held deliveries of a deleted subscription", async () => {
    const id = await subscribe();
    await publish(10);
    h.setResponse(() => new Response("down", { status: 500 }));
    await h.drainOnce(); // fanout
    await lastAttempt();
    await h.drain();
    const [late] = await publish();
    await h.drain();
    h.state.clock += 7 * 24 * 60 * 60 * 1000;
    // Make the probe not due, so only the shedding runs.
    h.raw.prepare("UPDATE subscriptions SET paused_until = ? WHERE id = ?").run(h.state.clock + 60_000, id);
    expect((await h.tick()).shed).toBe(1);
    const failures = (await h.call("GET", "/v1/failed-deliveries", await subTok())).json.failures as { eventId: string; attempts: number }[];
    expect(failures).toContainEqual(expect.objectContaining({ eventId: late!.id, attempts: 0 }));

    await publish();
    await h.drain();
    expect((await h.call("DELETE", `/v1/subscriptions/${id}`, await subTok())).status).toBe(204);
    await h.tick();
    expect(h.raw.prepare("SELECT count(*) AS n FROM held_deliveries").get()).toEqual({ n: 0 });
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
    defaults: { publish: { principal: 2, org: 3 }, manage: { principal: 2, org: 3 }, consume: { principal: 2, org: 3 } },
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
    expect(refused).toEqual({ status: 429, retryAfter: "30", json: { error: "rate_limited", retryAfter: 30 } });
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

describe("event safety (ADR 0024)", () => {
  /** A delegated token: `operate` publishing as the agent `id`. Cached, since signing is the slow part. */
  const tokens = new Map<string, Promise<string>>();
  const asAgent = (id: string, org: OrgClaim = ORG_A) => {
    const k = `${org.id}/${id}`;
    if (!tokens.has(k)) tokens.set(k, token({ app: "operate", org, scope: "events:publish", act: { sub: id } }));
    return tokens.get(k)!;
  };
  const publishAs = async (id: string, events: EventEnvelope[], hx = h) => hx.call("POST", "/v1/events", await asAgent(id), { events });
  const agentEv = (id: string, type: string, subject: string, extra: Partial<EventEnvelope> = {}) =>
    ev("operate", ORG_A.id, { actortype: "agent", actorid: id, type: `com.admetos.operate.${type}`, subject, ...extra });
  const stored = (hx = h) =>
    (hx.raw.prepare("SELECT envelope FROM events ORDER BY seq").all() as { envelope: string }[]).map((r) => JSON.parse(r.envelope) as EventEnvelope);
  const derive = (trigger: EventEnvelope, id: string, type: string, subject = trigger.subject) => {
    const d = deriveEvent(trigger, { source: "adm://operate", type: `com.admetos.operate.${type}`, actortype: "agent", actorid: id, ...(subject ? { subject } : {}) }, { hopLimit: 16 });
    if (!d.ok) throw new Error(`derive refused: ${d.code}`);
    return d.event;
  };

  describe("hops", () => {
    it("recomputes the hop, chain and correlation from the stored cause, whatever the publisher claims", async () => {
      const root = agentEv("agt_alpha00001", "task.created", "urn:t:1");
      expect((await publishAs("agt_alpha00001", [root])).status).toBe(200);
      // A forged reaction: names its cause but claims to be an origin event.
      const forged = agentEv("agt_beta000001", "task.reviewed", "urn:t:1", { causationid: root.id, hopcount: 0 });
      expect((await publishAs("agt_beta000001", [forged])).status).toBe(200);
      const [, s] = stored();
      expect(s).toMatchObject({ hopcount: 1, correlationid: root.id, causationid: root.id });
      expect(parseOriginChain(s!.originchain)).toEqual([{ actortype: "agent", actorid: "agt_alpha00001", fingerprint: chainFingerprint(root) }]);
      // An origin event is stored as it was sent: no safety fields appear.
      expect(stored()[0]).not.toHaveProperty("hopcount");
    });

    it("refuses the event one hop past the default limit of 8, with 422 and nothing stored", async () => {
      let prev = agentEv("agt_alpha00001", "task.created", "urn:t:0");
      expect((await publishAs("agt_alpha00001", [prev])).status).toBe(200);
      for (let hop = 1; hop <= 9; hop++) {
        // Fresh subjects, so only the hop limit can stop it.
        const next = derive(prev, "agt_alpha00001", "task.created", `urn:t:${hop}`);
        const r = await publishAs("agt_alpha00001", [next]);
        if (hop <= 8) {
          expect(r.status, `hop ${hop}`).toBe(200);
        } else {
          expect(r.status).toBe(422);
          expect(r.json).toMatchObject({ code: "hop_limit", index: 0 });
        }
        prev = next;
      }
      expect(stored()).toHaveLength(9);
      expect(Math.max(...stored().map((e) => e.hopcount ?? 0))).toBe(8);
    });

    it("applies a per-org hop limit, and only to that org", async () => {
      const hx = harness({ hopLimits: { [ORG_A.id]: 2 } });
      const root = agentEv("agt_alpha00001", "task.created", "urn:t:0");
      await publishAs("agt_alpha00001", [root], hx);
      const one = derive(root, "agt_alpha00001", "task.created", "urn:t:1");
      const two = derive(one, "agt_alpha00001", "task.created", "urn:t:2");
      const three = derive(two, "agt_alpha00001", "task.created", "urn:t:3");
      // One request: each event's cause is the one before it in the batch.
      const r = await publishAs("agt_alpha00001", [one, two, three], hx);
      expect(r.status).toBe(422);
      expect(r.json).toMatchObject({ code: "hop_limit", index: 2 });
      expect(stored(hx)).toHaveLength(1);
      expect((await publishAs("agt_alpha00001", [one, two], hx)).status).toBe(200);
    });

    it("counts a cause it does not hold as one hop, and checks the chain as sent", async () => {
      const orphan = agentEv("agt_alpha00001", "task.created", "urn:t:1", { causationid: "evt_notonthisbus" });
      expect((await publishAs("agt_alpha00001", [orphan])).status).toBe(200);
      expect(stored()[0]).toMatchObject({ hopcount: 1, correlationid: "evt_notonthisbus" });
    });
  });

  describe("cycles", () => {
    it("cuts a two-agent ping-pong on one record off at the first repeat", async () => {
      let trigger = agentEv("agt_alpha00001", "task.ping", "urn:t:1");
      await publishAs("agt_alpha00001", [trigger]);
      const players = [
        ["agt_beta000001", "task.pong"],
        ["agt_alpha00001", "task.ping"],
      ] as const;
      let refused: unknown = null;
      for (let turn = 0; turn < 20 && !refused; turn++) {
        const [id, type] = players[turn % 2]!;
        // A naive agent: stamps the cause and nothing else.
        const reply = agentEv(id, type, "urn:t:1", { causationid: trigger.id });
        const r = await publishAs(id, [reply]);
        if (r.status === 200) trigger = reply;
        else refused = r.json;
      }
      expect(refused).toMatchObject({ code: "cycle" });
      expect(stored()).toHaveLength(2);
    });

    it("cuts a ping-pong that changes record every turn off at the hop limit", async () => {
      let trigger = agentEv("agt_alpha00001", "task.ping", "urn:t:0");
      await publishAs("agt_alpha00001", [trigger]);
      let refused: Record<string, unknown> | null = null;
      for (let turn = 1; turn < 50 && !refused; turn++) {
        const id = turn % 2 ? "agt_beta000001" : "agt_alpha00001";
        const reply = agentEv(id, turn % 2 ? "task.pong" : "task.ping", `urn:t:${turn}`, { causationid: trigger.id });
        const r = await publishAs(id, [reply]);
        if (r.status === 200) trigger = reply;
        else refused = r.json;
      }
      expect(refused).toMatchObject({ code: "hop_limit" });
      expect(stored()).toHaveLength(9);
    });

    it("refuses a cycle in a chain the publisher sent, when the bus does not hold the cause", async () => {
      const loop = agentEv("agt_alpha00001", "task.ping", "urn:t:1");
      const chain = `agent:agt_alpha00001#${chainFingerprint(loop)}`;
      const r = await publishAs("agt_alpha00001", [{ ...loop, causationid: "evt_elsewhere01", hopcount: 1, originchain: chain }]);
      expect(r.status).toBe(422);
      expect(r.json).toMatchObject({ code: "cycle" });
    });
  });

  describe("idempotency keys", () => {
    it("stores one event per key and answers a repeat with the first id, enqueuing nothing", async () => {
      const first = agentEv("agt_alpha00001", "task.created", "urn:t:1", { idempotencykey: "react-1" });
      expect((await publishAs("agt_alpha00001", [first])).json).toEqual({ accepted: [first.id] });
      const before = h.sent.length;
      const again = agentEv("agt_alpha00001", "task.created", "urn:t:1", { idempotencykey: "react-1" });
      const twice = agentEv("agt_alpha00001", "task.created", "urn:t:1", { idempotencykey: "react-1" });
      const r = await publishAs("agt_alpha00001", [again, twice]);
      expect(r.json).toEqual({ accepted: [first.id, first.id], deduplicated: { [again.id]: first.id, [twice.id]: first.id } });
      expect(stored()).toHaveLength(1);
      expect(h.sent.length).toBe(before);
    });

    it("keeps keys per publishing app and per org", async () => {
      const k = { idempotencykey: "same-key" };
      await publishAs("agt_alpha00001", [agentEv("agt_alpha00001", "task.created", "urn:t:1", k)]);
      const tokB = await token({ app: "operate", org: ORG_B, scope: "events:publish" });
      const inB = ev("operate", ORG_B.id, k);
      expect((await h.call("POST", "/v1/events", tokB, { events: [inB] })).json).toEqual({ accepted: [inB.id] });
      const tokStored = await token({ app: "stored", org: ORG_A, scope: "events:publish" });
      const other = ev("stored", ORG_A.id, k);
      expect((await h.call("POST", "/v1/events", tokStored, { events: [other] })).json).toEqual({ accepted: [other.id] });
      expect(stored()).toHaveLength(3);
    });
  });

  describe("per-subject order", () => {
    it("numbers each subject's events from 1, ignoring a publisher's number", async () => {
      const events = [
        agentEv("agt_alpha00001", "task.created", "urn:t:1", { subjectseq: 40 }),
        agentEv("agt_alpha00001", "task.updated", "urn:t:2"),
        agentEv("agt_alpha00001", "task.updated", "urn:t:1"),
      ];
      await publishAs("agt_alpha00001", events);
      await publishAs("agt_alpha00001", [agentEv("agt_alpha00001", "task.done", "urn:t:1"), ev("operate", ORG_A.id, { actortype: "agent", actorid: "agt_alpha00001" })]);
      expect(stored().map((e) => [e.subject, e.subjectseq])).toEqual([
        ["urn:t:1", 1],
        ["urn:t:2", 1],
        ["urn:t:1", 2],
        ["urn:t:1", 3],
        [undefined, undefined],
      ]);
    });
  });

  describe("pull consumers", () => {
    const subTok = (app = "operate", org: OrgClaim = ORG_A) => token({ app, org, scope: "events:subscribe" });
    type Pulled = { id: string; attempt: number; event: EventEnvelope };
    const pullAll = async (name = "work", max = 10) => {
      const r = await h.call("POST", `/v1/consumers/${name}/pull`, await subTok(), { max });
      expect(r.status).toBe(200);
      return r.json as { events: Pulled[]; full: boolean; lag: Record<string, unknown> };
    };

    const request = {
      consumerVersion: 1, appId: "operate", orgId: ORG_A.id, start: "beginning",
      maxAttempts: 2, leaseSeconds: 30, filter: "com.admetos.operate.*",
    };
    const position = "/v1/consumers/work/instance";
    it("checks the intended caller before creation and preserves the exact active settings", async () => {
      const auth = await subTok();
      for (const mismatch of [{ appId: "stored" }, { orgId: ORG_B.id }]) {
        expect((await h.call("PUT", position, auth, { ...request, ...mismatch })).status).toBe(403);
      }
      expect((await h.call("PUT", position, auth, { ...request, consumerVersion: 2 })).status).toBe(400);
      expect((await h.call("GET", position, auth)).status).toBe(404);
      const created = await h.call("PUT", position, auth, request);
      expect(created.status).toBe(201);
      const binding = ConsumerBinding.parse(created.json.binding);
      expect(created.json.created).toBe(true);
      const again = await h.call("PUT", position, auth, { ...request, start: "now" });
      expect(again).toMatchObject({ status: 200, json: { binding, created: false } });
      const list = await h.call("GET", "/v1/consumers?view=bindings", auth);
      expect(list.json).toEqual({ consumerVersion: 1, appId: request.appId, orgId: request.orgId, bindings: [binding] });
      for (const changed of [{ maxAttempts: 3 }, { leaseSeconds: 31 }, { filter: "com.admetos.accounts.*" }]) {
        expect((await h.call("PUT", position, auth, { ...request, ...changed })).status).toBe(409);
      }
      const record = await h.call("GET", position, auth);
      expect(record.json.binding).toEqual(binding);
      expect(await h.call("GET", position + "/" + binding.id, auth)).toEqual(record);
    });

    it("cannot settle, read, replay, pull or delete a replacement that reuses a name", async () => {
      const auth = await subTok();
      const init = async () => ConsumerBinding.parse((await h.call("PUT", position, auth, request)).json.binding);
      const original = await init(), old = position + "/" + original.id;
      const event = agentEv("agt_alpha00001", "task.created", "urn:a");
      await publishAs("agt_alpha00001", [event]);
      const batch = ConsumerBatch.parse((await h.call("POST", old + "/pull", auth, {})).json);
      expect(batch.binding).toEqual(original);
      expect(batch.events[0]?.event.id).toBe(event.id);
      const ids = batch.events.map(l => l.id);
      expect((await h.call("DELETE", old, auth)).json).toEqual({ removed: original });
      const next = await init(), fresh = position + "/" + next.id;
      expect(next.id).not.toBe(original.id);
      for (const [method, suffix, body] of [
        ["GET", ""], ["GET", "/dead-letters"], ["POST", "/pull", {}], ["POST", "/ack", { ids }],
        ["POST", "/nack", { ids }], ["POST", "/extend", { ids }], ["POST", "/redeliver", {}],
        ["POST", "/dead-letters/dl_1/redeliver", {}], ["DELETE", ""],
      ] as const) expect((await h.call(method, old + suffix, auth, body)).status).toBe(404);
      expect((await h.call("GET", fresh, await subTok("stored"))).status).toBe(404);
      expect((await h.call("GET", fresh, await subTok("operate", ORG_B))).status).toBe(404);
      const leases = ConsumerBatch.parse((await h.call("POST", fresh + "/pull", auth, {})).json);
      expect(leases.events[0]?.event.id).toBe(event.id);
      expect((await h.call("POST", fresh + "/ack", auth, { ids })).json).toEqual({ binding: next, acked: [], stale: ids });
      const mine = leases.events.map(l => l.id);
      expect((await h.call("POST", fresh + "/ack", auth, { ids: mine })).json).toEqual({ binding: next, acked: mine, stale: [] });
    });

    it("binds the complete failure and redelivery cycle and stops on withdrawal", async () => {
      const auth = await subTok();
      const binding = ConsumerBinding.parse((await h.call("PUT", position, auth, { ...request, maxAttempts: 1 })).json.binding);
      const path = position + "/" + binding.id;
      await publishAs("agt_alpha00001", [agentEv("agt_alpha00001", "task.created", "urn:a")]);
      const grab = async () => ConsumerBatch.parse((await h.call("POST", path + "/pull", auth, {})).json);
      const ids = (await grab()).events.map(e => e.id);
      expect((await h.call("POST", path + "/extend", auth, { ids })).json).toEqual({ binding, extended: ids, stale: [] });
      expect((await h.call("POST", path + "/nack", auth, { ids })).json).toEqual({ binding, nacked: ids, stale: [] });
      expect((await grab()).lag.deadLettered).toBe(1);
      const dead = await h.call("GET", path + "/dead-letters?limit=1", auth);
      expect(dead.json).toMatchObject({ binding, failures: [{ id: "dl_1", attempts: 1 }], next: "dl_1" });
      expect((await h.call("POST", path + "/dead-letters/dl_1/redeliver", auth, {})).json)
        .toEqual({ binding, redelivered: ["dl_1"] });
      expect((await h.call("POST", path + "/redeliver", auth, {})).json).toEqual({ binding, redelivered: [] });
      const back = (await grab()).events[0]!;
      expect(back.attempt).toBe(1);
      h.state.installs.set(`${ORG_A.id}/operate`, { scopes: ["events:subscribe"], subscribes: ["com.admetos.other.*"] });
      for (const verb of ["pull", "ack", "nack", "extend", "redeliver"]) {
        expect((await h.call("POST", path + "/" + verb, auth, { ids: [back.id] })).status).toBe(403);
      }
      expect((await h.call("GET", path + "/dead-letters", auth)).status).toBe(403);
      expect((await h.call("GET", "/v1/consumers?view=bindings", auth)).json.bindings).toEqual([]);
    });

    it("admits at most one creator per name and twenty distinct positions even across races", async () => {
      const auth = await subTok();
      const competing = await Promise.all([request, { ...request, maxAttempts: 4 }].map(r => h.call("PUT", position, auth, r)));
      expect(competing.map(r => r.status).sort()).toEqual([201, 409]);
      const many = await Promise.all(Array.from({ length: 21 }, (_, i) => h.call("PUT", `/v1/consumers/job-${i}/instance`, auth, request)));
      expect(many.filter(r => r.status === 201)).toHaveLength(19);
      expect(many.filter(r => r.status === 409)).toHaveLength(2);
      expect((await h.call("GET", "/v1/consumers?view=bindings", auth)).json.bindings).toHaveLength(20);
    });

    it("hands out one event per subject at a time, in order, and acks move the floor", async () => {
      expect((await h.call("PUT", "/v1/consumers/work", await subTok(), { filter: "com.admetos.operate.*", maxAttempts: 2, leaseSeconds: 30 })).status).toBe(201);
      const [a1, a2, b1] = [agentEv("agt_alpha00001", "task.created", "urn:a"), agentEv("agt_alpha00001", "task.updated", "urn:a"), agentEv("agt_alpha00001", "task.created", "urn:b")];
      await publishAs("agt_alpha00001", [a1, a2, b1]);

      let got = await pullAll();
      expect(got.events.map((p) => p.event.id)).toEqual([a1.id, b1.id]);
      expect(got.lag).toMatchObject({ pending: 3, inFlight: 2 });
      expect((await pullAll()).events).toEqual([]);

      const ack = await h.call("POST", "/v1/consumers/work/ack", await subTok(), { ids: [got.events[0]!.id] });
      expect(ack.json).toEqual({ acked: [got.events[0]!.id], stale: [] });
      got = await pullAll();
      expect(got.events.map((p) => p.event.id)).toEqual([a2.id]);
      // Acking twice is stale, not an error.
      const handle = got.events[0]!.id;
      await h.call("POST", "/v1/consumers/work/ack", await subTok(), { ids: [handle] });
      expect((await h.call("POST", "/v1/consumers/work/ack", await subTok(), { ids: [handle] })).json).toEqual({ acked: [], stale: [handle] });
    });

    it("holds a nacked event's subject until the delay passes, redelivers a lapsed lease, and dead-letters after maxAttempts", async () => {
      await h.call("PUT", "/v1/consumers/work", await subTok(), { filter: "com.admetos.operate.*", maxAttempts: 2, leaseSeconds: 30 });
      const [a1, a2] = [agentEv("agt_alpha00001", "task.created", "urn:a"), agentEv("agt_alpha00001", "task.updated", "urn:a")];
      await publishAs("agt_alpha00001", [a1, a2]);
      const first = (await pullAll()).events[0]!;
      await h.call("POST", "/v1/consumers/work/nack", await subTok(), { ids: [first.id], delaySeconds: 60 });
      expect((await pullAll()).events).toEqual([]);
      h.state.clock += 61_000;
      const second = (await pullAll()).events;
      expect(second.map((p) => [p.event.id, p.attempt])).toEqual([[a1.id, 2]]);
      // The worker dies: the lease lapses after its last attempt, so the event is dead-lettered and a2 flows.
      h.state.clock += 31_000;
      const third = await pullAll();
      expect(third.events.map((p) => p.event.id)).toEqual([a2.id]);
      expect(third.lag).toMatchObject({ deadLettered: 1 });
      const dl = await h.call("GET", "/v1/consumers/work/dead-letters", await subTok());
      expect(dl.json.failures).toMatchObject([{ eventId: a1.id, attempts: 2 }]);
      // A late ack with the old handle changes nothing.
      expect((await h.call("POST", "/v1/consumers/work/ack", await subTok(), { ids: [second[0]!.id] })).json).toMatchObject({ acked: [] });
    });

    it("is the app's own, and stops when the installation no longer grants its filter", async () => {
      await h.call("PUT", "/v1/consumers/work", await subTok(), { filter: "com.admetos.operate.*" });
      expect((await h.call("POST", "/v1/consumers/work/pull", await subTok("stored"), {})).status).toBe(404);
      expect((await h.call("POST", "/v1/consumers/work/pull", await subTok("operate", ORG_B), {})).status).toBe(404);
      h.state.installs.set(`${ORG_A.id}/operate`, { scopes: ["events:subscribe"], subscribes: ["com.admetos.govern.*"] });
      expect((await h.call("POST", "/v1/consumers/work/pull", await subTok(), {})).status).toBe(403);
    });
  });

  describe("properties", () => {
    function rng(seed: number) {
      let a = seed >>> 0;
      return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }
    const SEEDS = Array.from({ length: 12 }, (_, i) => 101 + i * 7919);

    it.each(SEEDS)("random agent graphs end within the hop limit, whatever the agents claim (seed %i)", async (seed) => {
      const r = rng(seed);
      const limit = 1 + Math.floor(r() * 5);
      const hx = harness({ hopLimits: { [ORG_A.id]: limit } });
      const types = ["task.a", "task.b", "task.c"];
      const agents = Array.from({ length: 2 + Math.floor(r() * 3) }, (_, i) => ({
        id: `agt_graph${seed}x${i}`,
        listens: types[Math.floor(r() * types.length)]!,
        emits: types[Math.floor(r() * types.length)]!,
        fresh: r() < 0.5, // a new record every reaction, so only the hop limit stops it
        forges: r() < 0.4, // claims hop 0 and drops the chain, keeping only the cause
      }));
      const root = agentEv(agents[0]!.id, agents[0]!.emits, "urn:root");
      expect((await publishAs(agents[0]!.id, [root], hx)).status).toBe(200);
      const depth = new Map<string, number>([[root.id, 0]]);
      const queue: EventEnvelope[] = [root];
      let published = 1;
      const bound = Array.from({ length: limit + 1 }, (_, d) => agents.length ** d).reduce((x, y) => x + y, 0);
      while (queue.length) {
        expect(published).toBeLessThanOrEqual(bound);
        const trigger = queue.shift()!;
        for (const a of agents) {
          if (`com.admetos.operate.${a.listens}` !== trigger.type) continue;
          const subject = a.fresh ? `urn:${a.id}:${published}` : trigger.subject!;
          // An honest agent derives with the SDK, which refuses a cycle before it is sent; the bus must
          // refuse the same reaction from an agent that skips the SDK, so that one is sent in its place.
          const honest = deriveEvent(trigger, { source: "adm://operate", type: `com.admetos.operate.${a.emits}`, actortype: "agent", actorid: a.id, subject }, { hopLimit: limit });
          const reply = a.forges || !honest.ok ? agentEv(a.id, a.emits, subject, { causationid: trigger.id, hopcount: 0 }) : honest.event;
          const res = await publishAs(a.id, [reply], hx);
          if (res.status === 422) {
            expect(res.json.code === "cycle" || depth.get(trigger.id)! + 1 > limit).toBe(true);
            if (!honest.ok) expect(res.json.code).toBe(honest.code);
            continue;
          }
          expect(res.status).toBe(200);
          expect(honest.ok || a.forges).toBe(true);
          published++;
          const s = stored(hx).find((e) => e.id === reply.id)!;
          depth.set(s.id, depth.get(trigger.id)! + 1);
          queue.push(s);
        }
      }
      for (const e of stored(hx)) {
        expect(e.hopcount ?? 0).toBe(depth.get(e.id));
        expect(e.hopcount ?? 0).toBeLessThanOrEqual(limit);
        const chain = (parseOriginChain(e.originchain) ?? []).map((c) => c.fingerprint);
        expect(new Set([...chain, chainFingerprint(e)]).size).toBe(chain.length + 1);
        if (e.id !== root.id) expect(e.correlationid).toBe(root.id);
      }
    });

    it.each(SEEDS)("a reaction to a redelivered trigger is one stored event, crashes included (seed %i)", async (seed) => {
      const r = rng(seed);
      const hx = harness();
      const triggers = Array.from({ length: 5 }, (_, i) => agentEv("agt_alpha00001", "task.created", `urn:t:${i}`));
      await publishAs("agt_alpha00001", triggers, hx);
      const store = memoryDedupeStore({ now: () => hx.state.clock });
      // Each trigger is delivered 1 to 4 times, in a shuffled order; a worker may crash after publishing.
      const deliveries = triggers.flatMap((t) => Array.from({ length: 1 + Math.floor(r() * 4) }, () => t)).sort(() => r() - 0.5);
      for (const t of deliveries) {
        await processOnce(store, deliveryKey(t), async () => {
          const reply = derive(t, "agt_beta000001", "task.reviewed");
          expect((await publishAs("agt_beta000001", [reply], hx)).status).toBe(200);
          if (r() < 0.3) throw new Error("crashed before recording the work");
        }).catch(() => undefined);
      }
      const reactions = stored(hx).filter((e) => e.actorid === "agt_beta000001");
      expect(reactions.map((e) => e.causationid).sort()).toEqual(triggers.map((t) => t.id).sort());
    });
  });
});

describe("event safety, the deferred slice (ADR 0024 amendment)", () => {
  function rng(seed: number) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const SEEDS = Array.from({ length: 10 }, (_, i) => 211 + i * 7919);
  const tokens = new Map<string, Promise<string>>();
  const cached = (k: string, make: () => Promise<string>) => {
    if (!tokens.has(k)) tokens.set(k, make());
    return tokens.get(k)!;
  };
  const asAgent = (id: string, org: OrgClaim = ORG_A) => cached(`agent/${org.id}/${id}`, () => token({ app: "operate", org, scope: "events:publish", act: { sub: id } }));
  const asUser = () => cached("user", () => token({ app: "operate", org: ORG_A, scope: "events:publish" }));
  const subTok = (app = "operate", org: OrgClaim = ORG_A) => cached(`sub/${org.id}/${app}`, () => token({ app, org, scope: "events:subscribe" }));
  const agentEv = (id: string, type: string, subject?: string, extra: Partial<EventEnvelope> = {}) =>
    ev("operate", ORG_A.id, { actortype: "agent", actorid: id, type: `com.admetos.operate.${type}`, ...(subject ? { subject } : {}), ...extra });
  const userEv = (type: string, subject: string) => ev("operate", ORG_A.id, { type: `com.admetos.operate.${type}`, subject });
  const publishAs = async (hx: ReturnType<typeof harness>, id: string, events: EventEnvelope[]) => hx.call("POST", "/v1/events", await asAgent(id), { events });
  const publishUser = async (hx: ReturnType<typeof harness>, events: EventEnvelope[]) => hx.call("POST", "/v1/events", await asUser(), { events });
  const storedRows = (hx: ReturnType<typeof harness>) =>
    hx.raw.prepare("SELECT id, envelope, suspected_cause FROM events ORDER BY seq").all() as { id: string; envelope: string; suspected_cause: string | null }[];

  // ---- 1. pull consumer dead-letter redelivery --------------------------------

  describe("pull consumer redelivery", () => {
    type Pulled = { id: string; attempt: number; event: EventEnvelope };
    const pull = async (hx = h, name = "work", max = 10) => {
      const r = await hx.call("POST", `/v1/consumers/${name}/pull`, await subTok(), { max });
      expect(r.status).toBe(200);
      return r.json as { events: Pulled[]; full: boolean; lag: Record<string, number | boolean | null> };
    };
    const ack = async (ids: string[], hx = h) => (await hx.call("POST", "/v1/consumers/work/ack", await subTok(), { ids })).json as { acked: string[]; stale: string[] };
    const deadLetters = async (hx = h) =>
      ((await hx.call("GET", "/v1/consumers/work/dead-letters", await subTok())).json.failures as { id: string; eventId: string; redeliveredAt: number | null; attempts: number }[]);
    const create = async (hx = h, body: Record<string, unknown> = {}) =>
      expect((await hx.call("PUT", "/v1/consumers/work", await subTok(), { filter: "com.admetos.operate.*", maxAttempts: 1, leaseSeconds: 30, ...body })).status).toBe(201);
    /** Let every lease lapse, then pull: what was out on its last attempt is dead-lettered. */
    const lapse = async (hx = h) => {
      hx.state.clock += 31_000;
      return pull(hx);
    };

    it("puts a dead letter back with fresh attempts, keeps its subject's order, and settles it on ack", async () => {
      await create();
      const [a1, a2, b1] = [agentEv("agt_alpha00001", "task.created", "urn:a"), agentEv("agt_alpha00001", "task.updated", "urn:a"), agentEv("agt_alpha00001", "task.created", "urn:b")];
      await publishAs(h, "agt_alpha00001", [a1, a2, b1]);
      expect((await pull()).events.map((p) => p.event.id)).toEqual([a1.id, b1.id]);
      // The worker dies: a1 and b1 are dead on their only attempt, and a2 flows.
      const second = await lapse();
      expect(second.events.map((p) => p.event.id)).toEqual([a2.id]);
      expect(second.lag).toMatchObject({ deadLettered: 2 });
      const a3 = agentEv("agt_alpha00001", "task.done", "urn:a");
      await publishAs(h, "agt_alpha00001", [a3]);
      await ack([second.events[0]!.id]);

      const dl = await deadLetters();
      expect(dl).toMatchObject([
        { id: expect.stringMatching(/^dl_\d+$/), eventId: a1.id, redeliveredAt: null, attempts: 1 },
        { eventId: b1.id, redeliveredAt: null },
      ]);
      const a1dl = dl[0]!.id;
      // Another app, another org, or an id that is not this consumer's: not found.
      expect((await h.call("POST", `/v1/consumers/work/dead-letters/${a1dl}/redeliver`, await subTok("stored"))).status).toBe(404);
      expect((await h.call("POST", `/v1/consumers/work/dead-letters/${a1dl}/redeliver`, await subTok("operate", ORG_B))).status).toBe(404);
      expect((await h.call("POST", "/v1/consumers/work/dead-letters/dl_999999/redeliver", await subTok())).status).toBe(404);
      expect((await h.call("POST", "/v1/consumers/work/dead-letters/nope/redeliver", await subTok())).status).toBe(404);

      const r = await h.call("POST", `/v1/consumers/work/dead-letters/${a1dl}/redeliver`, await subTok());
      expect(r.status).toBe(202);
      expect(r.json).toEqual({ redelivered: [a1dl] });
      // Asked again: nothing changes (idempotent), and the audit holds one row.
      expect((await h.call("POST", `/v1/consumers/work/dead-letters/${a1dl}/redeliver`, await subTok())).json).toEqual({ redelivered: [] });
      expect(h.raw.prepare("SELECT orgid, app, target_kind, principal, actor, dead_letters FROM redelivery_audit").all()).toEqual([
        { orgid: ORG_A.id, app: "operate", target_kind: "consumer", principal: "usr_tester01", actor: null, dead_letters: JSON.stringify([a1dl]) },
      ]);

      // a1 is below the floor now, and rejoins urn:a at its place: before a3, with a fresh attempt.
      const back = await pull();
      expect(back.events.map((p) => [p.event.id, p.attempt])).toEqual([[a1.id, 1]]);
      expect(back.lag).toMatchObject({ pending: 2, inFlight: 1, deadLettered: 1 });
      expect((await pull()).events).toEqual([]);
      expect(await ack([back.events[0]!.id])).toEqual({ acked: [back.events[0]!.id], stale: [] });
      expect((await deadLetters()).map((d) => d.eventId)).toEqual([b1.id]);
      expect((await pull()).events.map((p) => p.event.id)).toEqual([a3.id]);
      // b1 was never asked for: it stays a dead letter.
      expect((await pull()).lag).toMatchObject({ deadLettered: 1 });
    });

    it("puts back a subject's earlier dead letters with the one asked for, oldest first, and bulk up to 100", async () => {
      await create();
      const evs = [agentEv("agt_alpha00001", "task.a", "urn:s"), agentEv("agt_alpha00001", "task.b", "urn:t"), agentEv("agt_alpha00001", "task.c", "urn:s")];
      await publishAs(h, "agt_alpha00001", evs);
      for (let i = 0; i < 3; i++) await lapse();
      const dl = await deadLetters();
      expect(dl.map((d) => d.eventId)).toEqual([evs[0]!.id, evs[1]!.id, evs[2]!.id]);
      // Asking for the later urn:s one brings the earlier urn:s one too, never urn:t.
      const one = await h.call("POST", `/v1/consumers/work/dead-letters/${dl[2]!.id}/redeliver`, await subTok());
      expect(one.json).toEqual({ redelivered: [dl[0]!.id, dl[2]!.id] });
      const handed: string[] = [];
      for (let i = 0; i < 4; i++) {
        const got = await pull();
        handed.push(...got.events.map((p) => p.event.id));
        await ack(got.events.map((p) => p.id));
      }
      expect(handed).toEqual([evs[0]!.id, evs[2]!.id]);
      const bulk = await h.call("POST", "/v1/consumers/work/redeliver", await subTok());
      expect(bulk.status).toBe(202);
      expect(bulk.json).toEqual({ redelivered: [dl[1]!.id] });
      expect((await h.call("POST", "/v1/consumers/work/redeliver", await subTok())).json).toEqual({ redelivered: [] });
      expect((await h.call("POST", "/v1/consumers/work/redeliver", await subTok("stored"))).status).toBe(404);
    });

    it("dead-letters a put-back event again after its attempts, and it can be put back again", async () => {
      await create(h, { maxAttempts: 2 });
      const e = agentEv("agt_alpha00001", "task.a", "urn:s");
      await publishAs(h, "agt_alpha00001", [e]);
      await pull();
      await lapse();
      await lapse();
      const [first] = await deadLetters();
      expect(first).toMatchObject({ eventId: e.id, attempts: 2 });
      await h.call("POST", "/v1/consumers/work/redeliver", await subTok());
      expect((await pull()).events.map((p) => p.attempt)).toEqual([1]);
      expect((await lapse()).events.map((p) => p.attempt)).toEqual([2]);
      await lapse();
      expect(await deadLetters()).toMatchObject([{ eventId: e.id, redeliveredAt: null }]);
      expect((await h.call("POST", "/v1/consumers/work/redeliver", await subTok())).json.redelivered).toHaveLength(1);
      expect(h.raw.prepare("SELECT count(*) AS n FROM redelivery_audit").get()).toEqual({ n: 2 });
    });

    it("needs the installation to still grant the consumer's filter, and is a manage call", async () => {
      const SMALL: LimitPolicy<BusLimitClass> = { ...DEFAULT_BUS_LIMITS, defaults: { ...DEFAULT_BUS_LIMITS.defaults, manage: { principal: 2, org: 10 } } };
      const hx = harness({ limits: SMALL });
      await create(hx);
      await publishAs(hx, "agt_alpha00001", [agentEv("agt_alpha00001", "task.a", "urn:s")]);
      await pull(hx);
      await lapse(hx);
      hx.state.installs.set(`${ORG_A.id}/operate`, { scopes: ["events:subscribe"], subscribes: ["com.admetos.govern.*"] });
      expect((await hx.call("POST", "/v1/consumers/work/redeliver", await subTok())).status).toBe(403);
      // Counted under manage, as a subscription's redelivery is; pulling (consume) is not.
      const statuses: number[] = [];
      for (let i = 0; i < 4; i++) statuses.push((await hx.call("POST", "/v1/consumers/work/redeliver", await subTok())).status);
      expect(statuses).toContain(429);
      expect((await hx.call("POST", "/v1/consumers/work/pull", await subTok(), {})).status).toBe(403);
      expect(hx.raw.prepare("SELECT count(*) AS n FROM redelivery_audit").get()).toEqual({ n: 0 });
    });

    it.each(SEEDS)("keeps per-subject order and one lease per subject, and loses nothing, through random redeliveries (seed %i)", async (seed) => {
      const r = rng(seed);
      const hx = harness();
      await create(hx, { maxAttempts: 1 + Math.floor(r() * 2) });
      const subjects = ["urn:s:0", "urn:s:1", "urn:s:2"];
      const seqOf = new Map<string, number>();
      const subjectOf = new Map<string, string>();
      let published = 0;
      const acked = new Set<string>();
      const out = new Map<string, { eventId: string; subject: string; until: number }>(); // handle -> lease
      const publishSome = async () => {
        const n = 1 + Math.floor(r() * 3);
        const batch = Array.from({ length: n }, () => agentEv("agt_alpha00001", "task.a", subjects[Math.floor(r() * subjects.length)]!));
        expect((await publishAs(hx, "agt_alpha00001", batch)).status).toBe(200);
        for (const e of batch) {
          seqOf.set(e.id, published++);
          subjectOf.set(e.id, e.subject!);
        }
      };
      const doPull = async () => {
        const got = await pull(hx, "work", 1 + Math.floor(r() * 5));
        const dead = new Set((await deadLetters(hx)).filter((d) => d.redeliveredAt === null).map((d) => d.eventId));
        for (const p of got.events) {
          const s = subjectOf.get(p.event.id)!;
          // Nothing earlier on the subject is still owed: each one is acknowledged or a dead letter not put back.
          for (const [id, seq] of seqOf) {
            if (subjectOf.get(id) === s && seq < seqOf.get(p.event.id)!) expect(acked.has(id) || dead.has(id), `${id} before ${p.event.id}`).toBe(true);
          }
          // One lease per subject at a time.
          for (const l of out.values()) if (l.subject === s && l.until > hx.state.clock) expect(l.eventId).toBe("another lease on the same subject");
          out.set(p.id, { eventId: p.event.id, subject: s, until: hx.state.clock + 30_000 });
        }
      };
      const doAck = async () => {
        const live = [...out.entries()].filter(([, l]) => l.until > hx.state.clock && r() < 0.7);
        if (!live.length) return;
        const res = await ack(live.map(([hdl]) => hdl), hx);
        for (const hdl of res.acked) {
          acked.add(out.get(hdl)!.eventId);
          out.delete(hdl);
        }
      };
      const doRedeliver = async () => {
        const dead = (await deadLetters(hx)).filter((d) => d.redeliveredAt === null);
        if (!dead.length) return;
        const path = r() < 0.5 ? "/v1/consumers/work/redeliver" : `/v1/consumers/work/dead-letters/${dead[Math.floor(r() * dead.length)]!.id}/redeliver`;
        const first = await hx.call("POST", path, await subTok());
        expect(first.status).toBe(202);
        // Idempotent: the same request again puts nothing more back.
        expect((await hx.call("POST", path, await subTok())).json).toEqual({ redelivered: [] });
      };
      for (let step = 0; step < 60; step++) {
        const x = r();
        if (x < 0.2) await publishSome();
        else if (x < 0.5) await doPull();
        else if (x < 0.75) await doAck();
        else if (x < 0.85) await doRedeliver();
        else hx.state.clock += 31_000; // leases lapse: those on their last attempt die at the next pull
      }
      // Drain: an honest worker acks everything, and every dead letter is put back until none is left.
      for (let round = 0; round < 200 && acked.size < published; round++) {
        await doPull();
        const live = [...out.entries()].filter(([, l]) => l.until > hx.state.clock);
        if (live.length) {
          for (const hdl of (await ack(live.map(([hdl]) => hdl), hx)).acked) {
            acked.add(out.get(hdl)!.eventId);
            out.delete(hdl);
          }
        }
        await hx.call("POST", "/v1/consumers/work/redeliver", await subTok());
      }
      expect(acked.size).toBe(published);
      expect(await deadLetters(hx)).toEqual([]);
      expect((await pull(hx)).lag).toMatchObject({ pending: 0, inFlight: 0, delayed: 0, deadLettered: 0 });
      expect(hx.raw.prepare("SELECT count(*) AS n FROM consumer_pending").get()).toEqual({ n: 0 });
    });
  });

  // ---- 2. in-flight cap per webhook subscription --------------------------------

  describe("in-flight cap", () => {
    const subscribe = async (hx: ReturnType<typeof harness>) =>
      String((await hx.call("POST", "/v1/subscriptions", await subTok("stored"), { filter: "com.admetos.operate.*", endpoint: "https://hooks.example.com/a" })).json.id);
    const publishN = async (hx: ReturnType<typeof harness>, n: number) => {
      const events = Array.from({ length: n }, (_, i) => userEv("task.created", `urn:c:${i}`));
      for (let i = 0; i < n; i += 100) expect((await publishUser(hx, events.slice(i, i + 100))).status).toBe(200);
      return events;
    };
    const deliveries = (hx: ReturnType<typeof harness>) => hx.sent.filter((m) => m.body.kind === "deliver");
    const lagOf = async (hx: ReturnType<typeof harness>) => ((await hx.call("GET", "/v1/subscriptions", await subTok("stored"))).json.subscriptions as { lag: Record<string, unknown> }[])[0]!.lag;
    const fanouts = async (hx: ReturnType<typeof harness>) => {
      const f = hx.sent.filter((m) => m.body.kind === "fanout");
      hx.sent.splice(0, hx.sent.length, ...hx.sent.filter((m) => m.body.kind !== "fanout"));
      const keep = hx.sent.splice(0, hx.sent.length);
      hx.sent.push(...f);
      await hx.drainOnce();
      hx.sent.unshift(...keep);
    };

    it("keeps the first reservation when an entire fan-out is replayed", async () => {
      const hx = harness({ inflightLimits: { [ORG_A.id]: 1 } });
      await subscribe(hx);
      const events = await publishN(hx, 2);
      const again = hx.sent.find(m => m.body.kind === "fanout")!;
      await fanouts(hx);
      const first = deliveries(hx)[0]!;
      expect(first.body).toMatchObject({ kind: "deliver", claim: expect.any(String) });
      hx.sent.push(again, again);
      await fanouts(hx);
      expect(deliveries(hx)).toEqual([first]);
      expect(await lagOf(hx)).toMatchObject({ inFlight: 1, held: 1 });
      await hx.drain();
      expect(hx.posts.map(p => JSON.parse(p.body).id)).toEqual(events.map(e => e.id));
    });

    it("accepts a pre-migration queue message with its original unmarked row", async () => {
      const hx = harness();
      const id = await subscribe(hx);
      const [event] = await publishN(hx, 1);
      await fanouts(hx);
      // On upgrade existing rows get SQL NULL. Queued deliveries keep their old shape.
      hx.raw.prepare("UPDATE held_deliveries SET delivery_claim = NULL WHERE subscription_id = ?").run(id);
      hx.sent.splice(0, hx.sent.length, { body: {
        kind: "deliver", orgid: ORG_A.id, eventId: event!.id, subscriptionId: id,
      }, attempts: 1 });
      await hx.drain();
      expect(hx.posts).toHaveLength(1);
      expect(await lagOf(hx)).toMatchObject({ inFlight: 0, held: 0 });
    });

    it("ignores a stale message or dead letter after recovery and keeps the current slot", async () => {
      const hx = harness({ inflightLimits: { [ORG_A.id]: 1 } });
      const id = await subscribe(hx);
      const [event] = await publishN(hx, 2);
      await fanouts(hx);
      const prior = hx.sent.shift()!;
      hx.state.clock += INFLIGHT_STALE_MS;
      expect((await hx.tick()).released).toBe(1);
      const active = hx.sent.shift()!;
      expect(active.body).not.toEqual(prior.body);
      hx.sent.push(prior, { body: {
        kind: "deliver", orgid: ORG_A.id, eventId: event!.id, subscriptionId: id,
      }, attempts: 2 });
      await hx.drainOnce();
      expect(hx.posts).toHaveLength(0);
      expect(hx.sent).toEqual([]);
      hx.sent.push(prior);
      await hx.drainDeadLetterQueue();
      expect(hx.raw.prepare("SELECT count(*) AS n FROM dead_letters").get()).toMatchObject({ n: 0 });
      expect(await lagOf(hx)).toMatchObject({ inFlight: 1, held: 1 });
      hx.sent.push(active);
      await hx.drain();
      expect(hx.posts).toHaveLength(2);
    });

    it.each([
      [400, 200], [200, 410], [500, 200], [410, 409],
    ])("settles only once when HTTP %d returns after HTTP %d on a duplicate", async (late, first) => {
      const hx = harness({ inflightLimits: { [ORG_A.id]: 1 } });
      const id = await subscribe(hx);
      await publishN(hx, 2);
      await fanouts(hx);
      const original = hx.sent[0]!;
      let entered!: () => void, answer!: (r: Response) => void;
      const started = new Promise<void>(resolve => { entered = resolve; });
      const pending = new Promise<Response>(resolve => { answer = resolve; });
      hx.setResponse(() => { entered(); return pending; });
      const finishingLast = hx.drainOnce();
      await started;
      hx.sent.push(original);
      hx.setResponse(() => new Response("current", { status: first }));
      expect((await hx.drainOnce()).retried).toEqual([]);
      const current = hx.sent[0]!;
      answer(new Response("late", { status: late }));
      expect((await finishingLast).retried).toEqual([]);
      expect(hx.sent).toEqual([current]);
      expect(current.body).not.toEqual(original.body);
      expect(await lagOf(hx)).toMatchObject({ inFlight: 1, held: 0 });
      expect(hx.raw.prepare("SELECT status FROM deliveries ORDER BY created_at,rowid").all())
        .toEqual([{ status: first }, { status: late }]);
      const failed = first >= 400;
      expect(hx.raw.prepare("SELECT status FROM dead_letters").all()).toEqual(failed ? [{ status: first }] : []);
      expect(hx.raw.prepare("SELECT consecutive_failures AS n FROM subscriptions WHERE id=?").get(id))
        .toEqual({ n: failed ? 1 : 0 });
    });

    it("recognizes only the newest probe for a paused delivery", async () => {
      const hx = harness();
      const id = await subscribe(hx);
      hx.raw.prepare("UPDATE subscriptions SET paused_until = ?, pause_count = 1 WHERE id = ?").run(hx.state.clock, id);
      await publishN(hx, 1);
      await fanouts(hx);
      expect((await hx.tick()).probes).toBe(1);
      const old = hx.sent.shift()!;
      hx.state.clock = Number(hx.raw.prepare("SELECT paused_until AS until FROM subscriptions WHERE id=?").get(id)!.until);
      expect((await hx.tick()).probes).toBe(1);
      const current = hx.sent.shift()!;
      hx.sent.push(old);
      await hx.drainOnce();
      expect(hx.posts).toHaveLength(0);
      expect(await lagOf(hx)).toMatchObject({ inFlight: 0, held: 1 });
      hx.sent.push(current);
      await hx.drain();
      expect(hx.posts).toHaveLength(1);
      expect(await lagOf(hx)).toMatchObject({ inFlight: 0, held: 0 });
    });

    it("does not start a delayed probe after an operator resumed the same subscription", async () => {
      const hx = harness({ inflightLimits: { [ORG_A.id]: 1 } });
      const id = await subscribe(hx);
      hx.raw.prepare("UPDATE subscriptions SET paused_until = ?, pause_count = 1 WHERE id = ?").run(hx.state.clock, id);
      await publishN(hx, 2);
      await fanouts(hx);
      expect((await hx.tick()).probes).toBe(1);
      const probe = hx.sent.shift()!;
      expect(probe.body).toMatchObject({ kind: "deliver", probe: true });
      expect((await hx.call("POST", "/v1/subscriptions/"+id+"/enable", await subTok("stored"))).status).toBe(200);
      const pending = hx.sent.splice(0);
      hx.sent.push(probe);
      await hx.drainOnce();
      expect(hx.posts).toHaveLength(0);
      expect(await lagOf(hx)).toMatchObject({ inFlight: 1, held: 1 });
      hx.sent.push(...pending);
      await hx.drain();
      expect(hx.posts).toHaveLength(2);
    });

    it("parses INFLIGHT_LIMITS like HOP_LIMITS, and defaults conservatively", () => {
      expect(DEFAULT_INFLIGHT_LIMIT).toBe(10);
      expect(parseInflightLimits(undefined)).toEqual({});
      expect(parseInflightLimits(`{"${ORG_A.id}": 25}`)).toEqual({ [ORG_A.id]: 25 });
      expect(inflightLimitFor({ [ORG_A.id]: 25 }, ORG_A.id)).toBe(25);
      expect(inflightLimitFor({ [ORG_A.id]: 25 }, ORG_B.id)).toBe(DEFAULT_INFLIGHT_LIMIT);
      for (const bad of ["[]", "3", `{"${ORG_A.id}": 0}`, `{"${ORG_A.id}": ${MAX_INFLIGHT_LIMIT + 1}}`, `{"${ORG_A.id}": 2.5}`, "{nope"]) expect(() => parseInflightLimits(bad)).toThrow();
    });

    it("sends at most the cap, holds the rest in order, and sends the next as each ends", async () => {
      const hx = harness({ inflightLimits: { [ORG_A.id]: 3 } });
      await subscribe(hx);
      const events = await publishN(hx, 8);
      await hx.drainOnce(); // fan-outs
      expect(deliveries(hx)).toHaveLength(3);
      expect(await lagOf(hx)).toEqual({ held: 5, oldestHeldAt: hx.state.clock, inFlight: 3 });
      await hx.drain();
      expect(hx.posts.map((p) => JSON.parse(p.body).id)).toEqual(events.map((e) => e.id));
      expect(await lagOf(hx)).toEqual({ held: 0, oldestHeldAt: null, inFlight: 0 });
      expect(hx.raw.prepare("SELECT count(*) AS n FROM held_deliveries").get()).toEqual({ n: 0 });
    });

    it("releases each matching endpoint in sequence while another waits through a pause", async () => {
      const hx = harness({ inflightLimits: { [ORG_A.id]: 2 } });
      const id = await subscribe(hx);
      const filters = ["com.admetos.*.task.*", "com.admetos.operate.task.created", "com.admetos.operate.*"];
      for (const [i, filter] of filters.entries()) {
        const reply = await hx.call("POST", "/v1/subscriptions", await subTok("stored"),
          { filter, endpoint: `https://hooks.example.com/watch-${i}` });
        expect(reply.status).toBe(201);
      }
      hx.raw.prepare("UPDATE subscriptions SET paused_until = ?, pause_count = 1 WHERE id = ?").run(hx.state.clock + PAUSE_BASE_MS, id);
      const ids = (await publishN(hx, 9)).map((e) => e.id);
      const received = (path: string) => hx.posts.filter((p) => new URL(p.url).pathname === path).map((p) => JSON.parse(p.body).id);
      await hx.drain();
      for (const i of filters.keys()) expect(received(`/watch-${i}`)).toEqual(ids);
      expect(received("/a")).toEqual([]);
      await hx.call("POST", `/v1/subscriptions/${id}/enable`, await subTok("stored"));
      await hx.drain();
      expect(received("/a")).toEqual(ids);
      expect(hx.posts).toHaveLength(4 * ids.length);
    });

    it("keeps a retrying delivery's slot, and frees it when it dead-letters", async () => {
      const hx = harness({ inflightLimits: { [ORG_A.id]: 2 } });
      await subscribe(hx);
      await publishN(hx, 5);
      hx.setResponse(() => new Response("down", { status: 503 }));
      await hx.drainOnce(); // fan-outs: two sent
      const out = await hx.drainOnce();
      expect(out.retried).toHaveLength(2);
      expect(hx.sent).toEqual([]); // nothing more is sent while both retry
      expect(await lagOf(hx)).toMatchObject({ held: 3, inFlight: 2 });
      // Their last attempts: dead letters, which free the slots for the next two.
      for (const m of out.retried) hx.sent.push({ body: m.body, attempts: MAX_DELIVERY_ATTEMPTS });
      await hx.drainOnce();
      expect(deliveries(hx)).toHaveLength(2);
      expect(await lagOf(hx)).toMatchObject({ held: 1, inFlight: 2 });
    });

    it("composes with the pause: nothing is sent while paused, and resuming sends only up to the cap", async () => {
      const hx = harness({ inflightLimits: { [ORG_A.id]: 4 } });
      const id = await subscribe(hx);
      hx.raw.prepare("UPDATE subscriptions SET paused_until = ?, pause_count = 1 WHERE id = ?").run(hx.state.clock + PAUSE_BASE_MS, id);
      const events = await publishN(hx, 12);
      await hx.drain();
      expect(hx.posts).toEqual([]);
      expect(await lagOf(hx)).toMatchObject({ held: 12, inFlight: 0 });
      // An explicit enable resumes at once: four go out, the rest follow as slots free, in order.
      await hx.call("POST", `/v1/subscriptions/${id}/enable`, await subTok("stored"));
      expect(deliveries(hx)).toHaveLength(4);
      await hx.drain();
      expect(hx.posts.map((p) => JSON.parse(p.body).id)).toEqual(events.map((e) => e.id));
    });

    it("pauses a subscription with deliveries in flight: they go back to waiting in their place", async () => {
      const hx = harness({ inflightLimits: { [ORG_A.id]: 2 } });
      const id = await subscribe(hx);
      const events = await publishN(hx, 4);
      await hx.drainOnce(); // fan-outs: the first two are sent
      hx.raw.prepare("UPDATE subscriptions SET paused_until = ?, pause_count = 1 WHERE id = ?").run(hx.state.clock + PAUSE_BASE_MS, id);
      await hx.drain();
      expect(hx.posts).toEqual([]);
      expect(hx.raw.prepare("SELECT event_id FROM held_deliveries WHERE inflight_at IS NULL ORDER BY seq").all()).toEqual(events.map((e) => ({ event_id: e.id })));
      hx.state.clock += PAUSE_BASE_MS;
      expect((await hx.tick()).probes).toBe(1); // the probe is the oldest
      await hx.drain();
      expect(hx.posts.map((p) => JSON.parse(p.body).id)).toEqual(events.map((e) => e.id));
    });

    it("sends a lost delivery again once its slot is stale, and redeliveries respect the cap", async () => {
      const hx = harness({ inflightLimits: { [ORG_A.id]: 2 } });
      const id = await subscribe(hx);
      const events = await publishN(hx, 3);
      await hx.drainOnce(); // fan-outs: two sent
      hx.sent.length = 0; // the queue loses them
      expect((await hx.tick()).released).toBe(0);
      hx.state.clock += INFLIGHT_STALE_MS;
      expect((await hx.tick()).released).toBe(2);
      await hx.drain();
      expect(hx.posts.map((p) => JSON.parse(p.body).id)).toEqual(events.map((e) => e.id));

      // Three dead letters redelivered at once: still two in flight at a time.
      hx.setResponse(() => new Response("gone", { status: 410 }));
      await publishN(hx, 3);
      await hx.drain();
      hx.setResponse(() => new Response("ok"));
      expect((await hx.call("POST", `/v1/subscriptions/${id}/redeliver`, await subTok("stored"))).json.redelivered).toHaveLength(3);
      expect(deliveries(hx)).toHaveLength(2);
      expect(await lagOf(hx)).toMatchObject({ held: 1, inFlight: 2 });
      expect(hx.raw.prepare("SELECT target_kind, target_id, principal FROM redelivery_audit").all()).toEqual([{ target_kind: "subscription", target_id: id, principal: "usr_tester01" }]);
    });

    it.each(SEEDS)("never has more than the cap in flight, sends in order, and loses nothing (seed %i)", async (seed) => {
      const r = rng(seed);
      const cap = 1 + Math.floor(r() * 4);
      const hx = harness({ inflightLimits: { [ORG_A.id]: cap } });
      const id = await subscribe(hx);
      const published: string[] = [];
      const firstSent: string[] = [];
      const seen = new Set<string>();
      let mode: "ok" | "flaky" | "down" = "ok";
      hx.setResponse(() => (mode === "ok" || (mode === "flaky" && r() < 0.5) ? new Response("ok") : new Response("down", { status: 500 })));
      const check = () => {
        const inflight = (hx.raw.prepare("SELECT count(*) AS n FROM held_deliveries WHERE subscription_id = ? AND inflight_at IS NOT NULL").get(id) as { n: number }).n;
        expect(inflight).toBeLessThanOrEqual(cap);
        const queued = hx.sent.filter((m) => m.body.kind === "deliver" && !m.body.probe).length;
        expect(queued).toBeLessThanOrEqual(cap);
        for (const m of hx.sent) {
          if (m.body.kind === "deliver" && !seen.has(m.body.eventId)) {
            seen.add(m.body.eventId);
            firstSent.push(m.body.eventId);
          }
        }
      };
      for (let step = 0; step < 50; step++) {
        const x = r();
        if (x < 0.25) {
          const batch = Array.from({ length: 1 + Math.floor(r() * 4) }, () => userEv("task.created", `urn:p:${published.length}`));
          await publishUser(hx, batch);
          published.push(...batch.map((e) => e.id));
          await fanouts(hx);
        } else if (x < 0.65) {
          const out = await hx.drainOnce();
          // Retries come back with their attempt counted, as the queue would.
          for (const m of out.retried) hx.sent.push({ body: m.body, attempts: Math.min(MAX_DELIVERY_ATTEMPTS, 1 + (r() < 0.5 ? MAX_DELIVERY_ATTEMPTS : 1)) });
        } else if (x < 0.75) {
          mode = (["ok", "flaky", "down"] as const)[Math.floor(r() * 3)]!;
        } else if (x < 0.85) {
          hx.state.clock += PAUSE_BASE_MS;
          await hx.tick();
        } else {
          await hx.call("POST", `/v1/subscriptions/${id}/enable`, await subTok("stored"));
        }
        check();
      }
      // The receiver recovers: every event is delivered or a dead letter the app can redeliver; none is lost.
      mode = "ok";
      for (let i = 0; i < 100 && (hx.sent.length || (hx.raw.prepare("SELECT count(*) AS n FROM held_deliveries").get() as { n: number }).n); i++) {
        const out = await hx.drainOnce();
        for (const m of out.retried) hx.sent.push({ body: m.body, attempts: MAX_DELIVERY_ATTEMPTS });
        check();
        if (!hx.sent.length) {
          hx.state.clock += 60 * 60 * 1000;
          await hx.tick();
        }
      }
      const delivered = new Set(hx.posts.filter((p) => p.url.includes("hooks.example.com")).map((p) => JSON.parse(p.body).id));
      const dead = new Set((hx.raw.prepare("SELECT event_id FROM dead_letters").all() as { event_id: string }[]).map((d) => d.event_id));
      for (const e of published) expect(delivered.has(e) || dead.has(e), e).toBe(true);
      // First sends follow publish order: the queue releases oldest first.
      expect(firstSent.filter((e) => published.includes(e))).toEqual(published.filter((e) => seen.has(e)));
    });
  });

  // ---- 3. origin-less chains: unlinked follow-ups --------------------------------

  describe("unlinked follow-ups", () => {
    const BUDGET: LimitPolicy<UnlinkedClass> = { windowSeconds: 3600, defaults: { unlinked: { principal: 2, org: 100 } }, orgs: {} };
    /** operate's own webhook: what it is handed becomes its receipts. */
    const listen = async (hx: ReturnType<typeof harness>) =>
      expect((await hx.call("POST", "/v1/subscriptions", await subTok("operate"), { filter: "com.admetos.operate.*", endpoint: "https://hooks.example.com/op" })).status).toBe(201);
    const handed = async (hx: ReturnType<typeof harness>, e: EventEnvelope, as: "user" | string = "user") => {
      expect((as === "user" ? await publishUser(hx, [e]) : await publishAs(hx, as, [e])).status).toBe(200);
      await hx.drain();
    };

    it("flags an agent event that follows a delivered event on the same record without naming it, and changes nothing else", async () => {
      const hx = harness();
      await listen(hx);
      const trigger = userEv("task.updated", "urn:r:1");
      await handed(hx, trigger);
      hx.state.clock += 5_000;
      const reaction = agentEv("agt_alpha00001", "task.reviewed", "urn:r:1");
      const res = await publishAs(hx, "agt_alpha00001", [reaction]);
      expect(res.status).toBe(200);
      expect(res.json).toEqual({ accepted: [reaction.id], unlinked: { [reaction.id]: trigger.id } });
      const row = storedRows(hx).find((x) => x.id === reaction.id)!;
      expect(row.suspected_cause).toBe(trigger.id);
      // Never relinked: the stored envelope is an origin event, as sent.
      const stored = JSON.parse(row.envelope) as EventEnvelope;
      expect(stored).not.toHaveProperty("causationid");
      expect(stored).not.toHaveProperty("hopcount");
      expect(stored).not.toHaveProperty("correlationid");
    });

    it("leaves alone what is not an unlinked follow-up", async () => {
      const hx = harness();
      await listen(hx);
      await handed(hx, userEv("task.updated", "urn:r:1"));
      const cases: [string, EventEnvelope, string][] = [
        ["names a cause", agentEv("agt_alpha00001", "task.a", "urn:r:1", { causationid: "evt_somewhere1" }), "agt_alpha00001"],
        ["another record", agentEv("agt_alpha00001", "task.b", "urn:r:2"), "agt_alpha00001"],
        ["no record", agentEv("agt_alpha00001", "task.c"), "agt_alpha00001"],
      ];
      for (const [why, e, as] of cases) expect((await publishAs(hx, as, [e])).json, why).toEqual({ accepted: [e.id] });
      // A person is not an agent.
      const person = userEv("task.d", "urn:r:1");
      expect((await publishUser(hx, [person])).json).toEqual({ accepted: [person.id] });
      // An agent's own event coming back to its app is not someone else's.
      await handed(hx, agentEv("agt_beta000001", "task.e", "urn:r:3"), "agt_beta000001");
      const own = agentEv("agt_beta000001", "task.f", "urn:r:3");
      expect((await publishAs(hx, "agt_beta000001", [own])).json).toEqual({ accepted: [own.id] });
      // Past the window.
      hx.state.clock += UNLINKED_WINDOW_MS + 1;
      const late = agentEv("agt_alpha00001", "task.g", "urn:r:1");
      expect((await publishAs(hx, "agt_alpha00001", [late])).json).toEqual({ accepted: [late.id] });
      // Another app was handed it: operate's agents are not reacting to stored's deliveries.
      const hy = harness();
      expect((await hy.call("POST", "/v1/subscriptions", await subTok("stored"), { filter: "com.admetos.operate.*", endpoint: "https://hooks.example.com/st" })).status).toBe(201);
      await handed(hy, userEv("task.updated", "urn:r:1"));
      const other = agentEv("agt_alpha00001", "task.h", "urn:r:1");
      expect((await publishAs(hy, "agt_alpha00001", [other])).json).toEqual({ accepted: [other.id] });
      expect(storedRows(hx).every((r) => r.suspected_cause === null)).toBe(true);
    });

    it("counts pull leases as receipts too", async () => {
      const hx = harness();
      await hx.call("PUT", "/v1/consumers/work", await subTok(), { filter: "com.admetos.operate.*" });
      const trigger = userEv("task.updated", "urn:r:9");
      await publishUser(hx, [trigger]);
      await hx.call("POST", "/v1/consumers/work/pull", await subTok(), {});
      const reaction = agentEv("agt_alpha00001", "task.reviewed", "urn:r:9");
      expect((await publishAs(hx, "agt_alpha00001", [reaction])).json).toEqual({ accepted: [reaction.id], unlinked: { [reaction.id]: trigger.id } });
    });

    it("refuses an agent past its budget with 429, never its first events, and refills", async () => {
      const hx = harness({ unlinkedBudget: BUDGET });
      await listen(hx);
      const reactions: EventEnvelope[] = [];
      for (let i = 0; i < 3; i++) {
        await handed(hx, userEv("task.updated", "urn:r:1"));
        const e = agentEv("agt_alpha00001", "task.reviewed", "urn:r:1");
        const res = await publishAs(hx, "agt_alpha00001", [e]);
        if (i < 2) {
          expect(res.status).toBe(200);
          reactions.push(e);
        } else {
          expect(res.status).toBe(429);
          expect(res.json).toMatchObject({ code: "unlinked_budget", index: 0 });
        }
      }
      expect(storedRows(hx).filter((r) => r.suspected_cause !== null).map((r) => r.id)).toEqual(reactions.map((e) => e.id));
      // A legitimate first event (no receipt on its record) is never counted, whatever the budget.
      const first = agentEv("agt_alpha00001", "task.created", "urn:r:new");
      expect((await publishAs(hx, "agt_alpha00001", [first])).json).toEqual({ accepted: [first.id] });
      // Another agent has its own budget.
      const other = agentEv("agt_beta000001", "task.reviewed", "urn:r:1");
      expect((await publishAs(hx, "agt_beta000001", [other])).status).toBe(200);
      // The bucket refills.
      hx.state.clock += 30 * 60 * 1000;
      await handed(hx, userEv("task.updated", "urn:r:1"));
      expect((await publishAs(hx, "agt_alpha00001", [agentEv("agt_alpha00001", "task.reviewed", "urn:r:1")])).status).toBe(200);
      // A repeat of a stored event is answered as before and not counted.
      expect((await publishAs(hx, "agt_alpha00001", [reactions[0]!])).status).toBe(200);
    });

    it("stops a two-agent ping-pong that never names a cause at the budget", async () => {
      const hx = harness({ unlinkedBudget: BUDGET });
      await listen(hx);
      await handed(hx, agentEv("agt_alpha00001", "task.ping", "urn:pp"), "agt_alpha00001");
      let refused = 0;
      let stored = 1;
      for (let turn = 0; turn < 20; turn++) {
        const id = turn % 2 ? "agt_alpha00001" : "agt_beta000001";
        const res = await publishAs(hx, id, [agentEv(id, turn % 2 ? "task.ping" : "task.pong", "urn:pp")]);
        if (res.status === 429) refused++;
        else stored++;
        await hx.drain();
      }
      // Two agents, two each: the loop is bounded by the budget, not by its own good sense.
      expect(stored).toBe(1 + 2 * 2);
      expect(refused).toBe(20 - 4);
    });

    it.each(SEEDS)("never refuses or flags an event without a receipt, never changes lineage, and holds the budget (seed %i)", async (seed) => {
      const run = async () => {
        const r = rng(seed);
        const hx = harness({ unlinkedBudget: BUDGET });
        await listen(hx);
        const agents = ["agt_rand000001", "agt_rand000002", "agt_rand000003"];
        const outcomes: string[] = [];
        const flagged = new Map<string, number>();
        for (let step = 0; step < 40; step++) {
          const subject = `urn:x:${Math.floor(r() * 3)}`;
          const touch = r() < 0.35;
          if (touch && r() < 0.5) {
            // A person touches a record, and operate is handed it.
            await handed(hx, userEv("task.touched", subject));
            outcomes.push(`handed user ${subject}`);
            continue;
          }
          // An agent acts on a record (and operate is handed that too, when it is stored).
          const agent = agents[Math.floor(r() * agents.length)]!;
          const named = !touch && r() < 0.3;
          const e = agentEv(agent, touch ? "task.touched" : "task.acted", subject, named ? { causationid: "evt_elsewhere01" } : {});
          // What the bus may know before the publish: a receipt by another actor on this record, within the window.
          const receipt = hx.raw
            .prepare("SELECT event_id FROM receipts WHERE orgid = ? AND app = 'operate' AND subject = ? AND received_at >= ? AND NOT (actortype = 'agent' AND actorid = ?)")
            .get(ORG_A.id, subject, hx.state.clock - UNLINKED_WINDOW_MS, agent) as { event_id: string } | undefined;
          const res = await publishAs(hx, agent, [e]);
          // Ids are random; what must repeat is who was refused, flagged or let through, and which record each flag points at.
          const cause = res.json.unlinked ? (Object.values(res.json.unlinked as Record<string, string>)[0] ?? "") : null;
          const causeSubject = cause ? (JSON.parse(storedRows(hx).find((x) => x.id === cause)!.envelope) as EventEnvelope).subject : "-";
          outcomes.push(`${agent} ${subject} ${res.status} ${causeSubject}`);
          if (named || !receipt) {
            expect(res.status).toBe(200);
            expect(res.json.unlinked).toBeUndefined();
          } else if (res.status === 200) {
            expect(res.json.unlinked).toEqual({ [e.id]: expect.any(String) });
            flagged.set(agent, (flagged.get(agent) ?? 0) + 1);
          } else {
            expect(res.status).toBe(429);
            expect(flagged.get(agent)).toBe(BUDGET.defaults.unlinked.principal);
          }
          if (res.status === 200) {
            // Lineage is the bus's usual answer, flag or none.
            const stored = JSON.parse(storedRows(hx).find((x) => x.id === e.id)!.envelope) as EventEnvelope;
            expect(stored.hopcount ?? 0).toBe(named ? 1 : 0);
            expect(stored.causationid).toBe(named ? "evt_elsewhere01" : undefined);
          }
          await hx.drain();
          hx.state.clock += Math.floor(r() * 40_000);
        }
        for (const n of flagged.values()) expect(n).toBeLessThanOrEqual(BUDGET.defaults.unlinked.principal);
        return outcomes;
      };
      // Deterministic: the same seed gives the same answers.
      expect(await run()).toEqual(await run());
    });
  });
});

describe("quiet watches (ADR 0039)", () => {
  const WINDOW = 300;
  const notices = () =>
    (h.raw.prepare("SELECT envelope FROM events WHERE type = ? ORDER BY seq").all(QUIET_TYPE) as { envelope: string }[]).map((r) => JSON.parse(r.envelope) as EventEnvelope);

  /** A quiet watch on operate's task events, and a second subscription of the same app that receives the notices. */
  async function setup(quiet: Record<string, unknown> = { after_seconds: WINDOW }) {
    const tok = await token({ app: "stored", org: ORG_A, scope: "events:subscribe" });
    const watched = await h.call("POST", "/v1/subscriptions", tok, { filter: "com.admetos.operate.task.*", endpoint: "https://hooks.example.com/tasks", quiet });
    expect(watched.status).toBe(201);
    await h.call("POST", "/v1/subscriptions", tok, { filter: QUIET_TYPE, endpoint: "https://hooks.example.com/quiet" });
    const pub = await token({ app: "operate", org: ORG_A, scope: "events:publish" });
    const publish = async (extra: Partial<EventEnvelope> = {}) => {
      const e = ev("operate", ORG_A.id, extra);
      expect((await h.call("POST", "/v1/events", pub, { events: [e] })).status).toBe(200);
      await h.drain();
      return e;
    };
    return { tok, id: String(watched.json.id), createdAt: Number(watched.json.createdAt), publish };
  }

  it("stores and lists the watch, and refuses a window outside one minute to thirty days", async () => {
    const { tok } = await setup({ after_seconds: WINDOW, match: { subject: "urn:admetos:operate:task:t1" } });
    const list = await h.call("GET", "/v1/subscriptions", tok);
    expect(list.json.subscriptions).toEqual(expect.arrayContaining([expect.objectContaining({ quiet: { after_seconds: WINDOW, match: { subject: "urn:admetos:operate:task:t1" } } })]));
    for (const quiet of [{ after_seconds: 59 }, { after_seconds: MAX_QUIET_SECONDS + 1 }, { after_seconds: 1.5 }, { after_seconds: 600, match: { title: "x" } }]) {
      const r = await h.call("POST", "/v1/subscriptions", tok, { filter: "com.admetos.operate.*", endpoint: "https://hooks.example.com/x", quiet });
      expect(r.status, JSON.stringify(quiet)).toBe(400);
    }
  });

  it("refuses a watch, and creates nothing, when no timers are configured", async () => {
    h = harness({ noQuietTimers: true });
    const tok = await token({ app: "stored", org: ORG_A, scope: "events:subscribe" });
    const r = await h.call("POST", "/v1/subscriptions", tok, { filter: "com.admetos.operate.*", endpoint: "https://hooks.example.com/x", quiet: { after_seconds: WINDOW } });
    expect(r.status).toBe(503);
    expect(h.raw.prepare("SELECT count(*) AS n FROM subscriptions").get()).toMatchObject({ n: 0 });
  });

  it("publishes one notice when the window passes with nothing matching, as the bus, with no payload", async () => {
    const { id, createdAt } = await setup();
    h.state.clock += (WINDOW - 1) * 1000;
    expect(await h.fireQuiet()).toBe(0);
    h.state.clock += 1000;
    expect(await h.fireQuiet()).toBe(1);
    const [n] = notices();
    expect(n).toMatchObject({ source: "adm://events", actortype: "system", actorid: "events", subject: id, orgid: ORG_A.id });
    expect(QuietNotice.parse(n!.data)).toEqual({
      subscriptionId: id,
      app: "stored",
      window: { from: new Date(createdAt).toISOString(), to: new Date(createdAt + WINDOW * 1000).toISOString(), afterSeconds: WINDOW },
      match: {},
    });
    // It is an ordinary event: it fans out to the subscription that receives it, and nowhere else.
    await h.drain();
    expect(h.posts.map((p) => p.url)).toEqual(["https://hooks.example.com/quiet"]);
    // Still quiet: nothing more until the next match re-arms it.
    h.state.clock += 10 * WINDOW * 1000;
    expect(await h.fireQuiet()).toBe(0);
    expect(notices()).toHaveLength(1);
  });

  it("re-arms on each matching event, from the time the bus stored it", async () => {
    const { publish, createdAt } = await setup();
    h.state.clock += 200_000;
    await publish();
    h.state.clock += 200_000;
    expect(await h.fireQuiet()).toBe(0);
    h.state.clock += 100_000;
    expect(await h.fireQuiet()).toBe(1);
    expect((notices()[0]!.data as QuietNotice).window.from).toBe(new Date(createdAt + 200_000).toISOString());
    // A match after the notice arms the next window.
    await publish();
    h.state.clock += WINDOW * 1000;
    expect(await h.fireQuiet()).toBe(1);
    expect(notices()).toHaveLength(2);
  });

  it("is idempotent across redeliveries: a repeated fan-out arms nothing, a repeated firing publishes once", async () => {
    const { id, publish } = await setup();
    h.state.clock += 100_000;
    const e = await publish();
    const armedAt = h.quiet.states.get(`${ORG_A.id}/${id}`)!.lastMatchAt;
    // The same fan-out, redelivered later, carries the stored time, not the time it ran.
    h.state.clock += 150_000;
    h.sent.push({ body: { kind: "fanout", orgid: ORG_A.id, id: e.id }, attempts: 2 });
    await h.drain();
    expect(h.quiet.states.get(`${ORG_A.id}/${id}`)!.lastMatchAt).toBe(armedAt);
    h.state.clock += 150_000;
    expect(await h.fireQuiet()).toBe(1);
    // After the notice, the old event's fan-out again does not re-arm the window it already closed.
    h.sent.push({ body: { kind: "fanout", orgid: ORG_A.id, id: e.id }, attempts: 3 });
    await h.drain();
    h.state.clock += 10 * WINDOW * 1000;
    expect(await h.fireQuiet()).toBe(0);
    // An alarm that fires twice for one window (or retries after publishing) stores and sends one notice.
    const state: QuietState = { orgid: ORG_A.id, subscriptionId: id, afterSeconds: WINDOW, lastMatchAt: armedAt, firedFor: null };
    h.sent.length = 0;
    expect(await fireQuiet(h.d1, h.queue, state, h.state.clock)).toEqual({ kind: "published" });
    expect(notices()).toHaveLength(1);
    expect(h.sent).toHaveLength(0);
  });

  it("counts only events that fit the match, and never a quiet notice", async () => {
    const { publish } = await setup({ after_seconds: WINDOW, match: { subject: "urn:admetos:operate:task:t1" } });
    const tok = await token({ app: "stored", org: ORG_A, scope: "events:subscribe" });
    // A watch on everything the bus says, which its own notices must not keep awake.
    const all = await h.call("POST", "/v1/subscriptions", tok, { filter: "com.admetos.events.*", endpoint: "https://hooks.example.com/bus", quiet: { after_seconds: WINDOW } });
    h.state.clock += 200_000;
    await publish({ subject: "urn:admetos:operate:task:t2" });
    h.state.clock += 100_000;
    expect(await h.fireQuiet()).toBe(2);
    await h.drain();
    h.state.clock += 200_000;
    await publish({ subject: "urn:admetos:operate:task:t1" });
    h.state.clock += WINDOW * 1000;
    // The subject watch fired again after its match; the bus watch saw only notices, so it stays quiet.
    expect(await h.fireQuiet()).toBe(1);
    expect(notices().filter((n) => n.subject === all.json.id)).toHaveLength(1);
  });

  it("ends the timer when the subscription is deleted or turned off", async () => {
    const { tok, id } = await setup();
    expect((await h.call("DELETE", `/v1/subscriptions/${id}`, tok)).status).toBe(204);
    expect(h.quiet.states.size).toBe(0);
    const second = await h.call("POST", "/v1/subscriptions", tok, { filter: "com.admetos.operate.*", endpoint: "https://hooks.example.com/y", quiet: { after_seconds: WINDOW } });
    h.raw.prepare("UPDATE subscriptions SET disabled_at = ?, disabled_reason = 'failing' WHERE id = ?").run(h.state.clock, String(second.json.id));
    h.state.clock += WINDOW * 1000;
    expect(await h.fireQuiet()).toBe(0);
    expect(h.quiet.states.size).toBe(0);
    expect(notices()).toHaveLength(0);
  });
});

describe("QuietTimer Durable Object", () => {
  function fakeStorage() {
    const data = new Map<string, unknown>();
    const s = {
      data,
      alarm: null as number | null,
      async get<T>(k: string) {
        return data.get(k) as T | undefined;
      },
      async put<T>(k: string, v: T) {
        data.set(k, v);
      },
      async deleteAll() {
        data.clear();
      },
      async setAlarm(at: number) {
        s.alarm = at;
      },
      async deleteAlarm() {
        s.alarm = null;
      },
    };
    return s;
  }
  const post = (body: unknown) => new Request("https://quiet.invalid/op", { method: "POST", body: JSON.stringify(body) });

  it("keeps one alarm at the end of the newest window, publishes once and forgets on disarm", async () => {
    const tok = await token({ app: "stored", org: ORG_A, scope: "events:subscribe" });
    const sub = await h.call("POST", "/v1/subscriptions", tok, { filter: "com.admetos.operate.*", endpoint: "https://hooks.example.com/z", quiet: { after_seconds: 60 } });
    const id = String(sub.json.id);
    const storage = fakeStorage();
    const timer = new QuietTimer({ storage }, { DB: h.d1, EVENTS_QUEUE: h.queue });
    const t0 = Date.now() - 120_000;
    const arm = (at: number) => timer.fetch(post({ op: "arm", arm: { orgid: ORG_A.id, subscriptionId: id, afterSeconds: 60, at } }));
    expect((await arm(t0)).status).toBe(200);
    expect(storage.alarm).toBe(t0 + 60_000);
    await arm(t0 + 1000);
    await arm(t0 - 5000); // older: no effect
    expect(storage.alarm).toBe(t0 + 61_000);
    await timer.alarm();
    expect((storage.data.get("state") as QuietState).firedFor).toBe(t0 + 1000);
    await timer.alarm(); // a second firing for the same window publishes nothing
    expect(h.raw.prepare("SELECT count(*) AS n FROM events WHERE type = ?").get(QUIET_TYPE)).toMatchObject({ n: 1 });
    await timer.fetch(post({ op: "disarm" }));
    expect(storage.data.size).toBe(0);
    expect(storage.alarm).toBeNull();
  });
});

describe("app-wildcard filters in SQL", () => {
  it("select one entity's events from every app, and nothing else", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const { filterSql } = await import("../src/consumers.js");
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE events (type TEXT)");
    const types = ["com.admetos.operate.claim.made", "com.admetos.symbolic.claim.graded", "com.admetos.newapp.claim.graded", "com.admetos.operate.claims.graded", "com.admetos.operate.task.created"];
    for (const t of types) db.prepare("INSERT INTO events (type) VALUES (?)").run(t);
    const select = (filter: string) => {
      const f = filterSql([filter]);
      return (db.prepare(`SELECT type FROM events WHERE 1 = 1${f.sql} ORDER BY type`).all(...f.params) as { type: string }[]).map((r) => r.type);
    };
    expect(select("com.admetos.*.claim.graded")).toEqual(["com.admetos.newapp.claim.graded", "com.admetos.symbolic.claim.graded"]);
    expect(select("com.admetos.*.claim.*")).toEqual(["com.admetos.newapp.claim.graded", "com.admetos.operate.claim.made", "com.admetos.symbolic.claim.graded"]);
    expect(select("com.admetos.operate.*")).toEqual(["com.admetos.operate.claim.made", "com.admetos.operate.claims.graded", "com.admetos.operate.task.created"]);
  });
});

describe("the agent registry (ADR 0055)", () => {
  const at = (s: number) => new Date(Date.UTC(2026, 11, 7, 12, 0, s)).toISOString();
  const GOVERN = "urn:admetos:govern:agent:agt_helper0001";
  const OPERATE = "urn:admetos:operate:agent:a1";
  const PODIUM = "urn:admetos:podium:agent:p1";
  const OWNER_SUB = "usr_owner0001";
  const MEMBER = { ...ORG_A, role: "member" as const };

  function agentEvent(app: string, urn: string, s: number, card: Record<string, unknown>, links?: unknown[]) {
    return ev(app, ORG_A.id, { type: `com.admetos.${app}.agent.updated`, subject: urn, time: at(s), data: { object: { is: "agent", ...card }, ...(links ? { links } : {}) } as Record<string, unknown> });
  }
  async function publish(app: string, e: EventEnvelope) {
    const r = await h.call("POST", "/v1/events", await token({ app, org: ORG_A, scope: "events:publish" }), { events: [e] });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
  }
  const person = (org: OrgClaim = ORG_A, sub?: string) => token({ app: "accounts", org, scope: "events:read", ...(sub ? { sub } : {}) });
  const registry = async (org: OrgClaim = ORG_A) => h.call("GET", "/v1/agents", await person(org));
  const notices = () => h.raw.prepare("SELECT id, type, subject, envelope FROM events WHERE type LIKE 'com.admetos.events.agent.%' ORDER BY seq").all() as { id: string; type: string; subject: string; envelope: string }[];

  async function seed() {
    await publish("operate", agentEvent("operate", OPERATE, 1, { title: "Triage", status: "active", owner: { urn: accountsUrn("person", OWNER_SUB) }, spend: { period: "2027-01", micros: 1500, currency: "credits" } }, [{ rel: "same_as", urn: GOVERN }]));
    await publish("stored", agentEvent("stored", "urn:admetos:stored:agent:s1", 2, { title: "Archivist", status: "paused" }));
  }

  it("lists every agent record once, grouped by identity, with spend added up", async () => {
    await seed();
    const r = await registry();
    expect(r.status).toBe(200);
    const agents = r.json.agents as { title: string; status: string; records: { urn: string }[]; spend: { micros: number }[]; governance: string }[];
    expect(agents.map((a) => a.title)).toEqual(["Archivist", "Triage"]);
    const triage = agents.find((a) => a.title === "Triage")!;
    expect(triage.records.map((x) => x.urn)).toEqual([OPERATE]);
    expect(triage.spend).toEqual([{ currency: "credits", micros: 1500 }]);
    expect(r.json.truncated).toBe(false);
    // Another workspace sees none of it.
    expect((await registry(ORG_B)).json.agents).toEqual([]);
  });

  it("lists a restricted agent record, and identity links to it, only for its audience and its own app", async () => {
    const HIDDEN = "urn:admetos:podium:agent:hidden1";
    await seed();
    await publish("podium", ev("podium", ORG_A.id, { type: "com.admetos.podium.agent.updated", subject: HIDDEN, time: at(3), data: { object: { is: "agent", title: "Severance bot", owner: { urn: accountsUrn("person", OWNER_SUB) } }, audience: { principals: [OWNER_SUB] } } }));
    // A readable record that says it is the hidden one.
    await publish("operate", agentEvent("operate", "urn:admetos:operate:agent:a2", 4, { title: "Helper" }, [{ rel: "same_as", urn: HIDDEN }]));
    const listing = async (tok: string) => JSON.stringify((await h.call("GET", "/v1/agents", tok)).json);
    const someone = await listing(await person(MEMBER, "usr_someone01"));
    expect(someone).not.toContain(HIDDEN);
    expect(someone).not.toContain("Severance bot");
    expect(someone).toContain("Helper");
    // An admin outside the audience reads the registry as anyone outside it does.
    expect(await listing(await person(ORG_A, "usr_admin0001"))).not.toContain(HIDDEN);
    // Its audience and its own app see it, and the link that joins it to Helper.
    const owner = (await h.call("GET", "/v1/agents", await person(MEMBER, OWNER_SUB))).json.agents as { records: { urn: string }[] }[];
    expect(owner.find((a) => a.records.some((r) => r.urn === HIDDEN))!.records.map((r) => r.urn)).toContain("urn:admetos:operate:agent:a2");
    expect(await listing(await token({ app: "podium", org: { ...ORG_A, role: "app" } as unknown as OrgClaim, scope: "events:read", sub: "podium" }))).toContain(HIDDEN);
    // A member outside it is told the record is not there, not that they may not hold it.
    expect((await h.call("POST", "/v1/agents/holds", await person(MEMBER, "usr_someone01"), { urn: HIDDEN, kind: "pause", reason: "owner" })).status).toBe(404);
  });

  it("uses the SDK for registry isolation, reversible pauses and irreversible stops", async () => {
    await seed();
    const client = (org: OrgClaim) => agentRegistryClient({
      url: "https://events.example", token: () => person(org),
      fetch: (async (input, init) => h.app.request(String(input), init)) as typeof fetch,
    });
    const admin = client(ORG_A);
    const pause = { urn: OPERATE, kind: "pause", reason: "admin" } as const;
    expect((await client(ORG_B).list()).agents).toEqual([]);
    await expect(client(MEMBER).hold(pause)).rejects.toMatchObject({ status: 403 });
    expect((await admin.hold(pause)).changed).toBe(true);
    expect((await admin.hold(pause)).changed).toBe(false);
    const state = async () => (await admin.list()).agents.find((row) => row.title === "Triage")?.status;
    expect(await state()).toBe("paused");
    await admin.release(OPERATE);
    expect(await state()).toBe("active");
    await admin.hold({ ...pause, kind: "stop" });
    await expect(admin.release(OPERATE)).rejects.toMatchObject({ status: 409 });
    expect(await state()).toBe("stopped");
  });

  it("lets an org admin hold an agent, announces it once, and shows it in the registry", async () => {
    await seed();
    const body = { urn: OPERATE, kind: "pause", reason: "admin" };
    const r = await h.call("POST", "/v1/agents/holds", await person(), body);
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    expect(r.json).toMatchObject({ changed: true, hold: { urn: OPERATE, kind: "pause", seq: 1 } });
    const again = await h.call("POST", "/v1/agents/holds", await person(), body);
    expect(again.json).toMatchObject({ changed: false, hold: { seq: 1 } });
    expect(notices().map((n) => [n.type, n.subject])).toEqual([["com.admetos.events.agent.held", OPERATE]]);
    const triage = ((await registry()).json.agents as { title: string; status: string }[]).find((a) => a.title === "Triage")!;
    expect(triage.status).toBe("paused");
  });

  it("lets the agent's owner hold it and refuses any other member", async () => {
    await seed();
    const body = { urn: OPERATE, kind: "pause", reason: "owner" };
    expect((await h.call("POST", "/v1/agents/holds", await person(MEMBER), body)).status).toBe(403);
    expect((await h.call("POST", "/v1/agents/holds", await person(MEMBER, OWNER_SUB), body)).status).toBe(201);
    // An app or an agent never holds anything.
    const app = await token({ app: "operate", org: { ...ORG_A, role: "app" }, scope: "events:read" });
    expect((await h.call("POST", "/v1/agents/holds", app, body)).status).toBe(403);
    // A record that is not there is not there.
    expect((await h.call("POST", "/v1/agents/holds", await person(), { ...body, urn: PODIUM })).status).toBe(404);
  });

  it("releases a pause with a new seq, never a stop", async () => {
    await seed();
    await h.call("POST", "/v1/agents/holds", await person(), { urn: OPERATE, kind: "pause", reason: "admin" });
    const rel = await h.call("DELETE", `/v1/agents/holds?urn=${OPERATE}`, await person());
    expect(rel.status).toBe(204);
    // Releasing again is a no-op that publishes nothing new.
    expect((await h.call("DELETE", `/v1/agents/holds?urn=${OPERATE}`, await person())).status).toBe(204);
    expect(notices().map((n) => n.type)).toEqual(["com.admetos.events.agent.held", "com.admetos.events.agent.released"]);
    const released = JSON.parse(notices()[1]!.envelope) as { data: { seq: number } };
    expect(released.data.seq).toBe(2);
    const stop = await h.call("POST", "/v1/agents/holds", await person(), { urn: OPERATE, kind: "stop", reason: "incident" });
    expect(stop.json).toMatchObject({ changed: true, hold: { kind: "stop", seq: 3 } });
    expect((await h.call("DELETE", `/v1/agents/holds?urn=${OPERATE}`, await person())).status).toBe(409);
    // A stop is final: a pause after it changes nothing.
    expect((await h.call("POST", "/v1/agents/holds", await person(), { urn: OPERATE, kind: "pause", reason: "admin" })).json).toMatchObject({ changed: false, hold: { kind: "stop" } });
  });

  it("names the apps that honour holds by their subscription", async () => {
    await seed();
    await h.call("POST", "/v1/subscriptions", await token({ app: "operate", org: ORG_A, scope: "events:subscribe" }), { filter: "com.admetos.events.agent.*", endpoint: "https://hooks.example.com/holds" });
    const triage = ((await registry()).json.agents as { title: string; governance: string }[]).find((a) => a.title === "Triage")!;
    expect(triage.governance).toBe("honoured");
  });

  it("delivers the hold notice to a subscribed source", async () => {
    await seed();
    await h.call("POST", "/v1/subscriptions", await token({ app: "operate", org: ORG_A, scope: "events:subscribe" }), { filter: "com.admetos.events.agent.*", endpoint: "https://hooks.example.com/holds" });
    await h.drain();
    h.posts.length = 0;
    await h.call("POST", "/v1/agents/holds", await person(), { urn: OPERATE, kind: "pause", reason: "admin" });
    await h.drain();
    expect(h.posts.map((p) => p.url)).toEqual(["https://hooks.example.com/holds"]);
    expect(JSON.parse(h.posts[0]!.body)).toMatchObject({ type: "com.admetos.events.agent.held", subject: OPERATE, data: { hold: { kind: "pause", seq: 1 } } });
  });
});
