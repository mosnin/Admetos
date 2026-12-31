import { EVENTS_AUDIENCE, type CallApprovalReactor } from "@admetos/contracts";
import { admetosVerifier, issuerKeys, verifyAgentToken, type IssuerKeys } from "@admetos/sdk/auth";
import { ablyProvider, type RealtimeProvider } from "@admetos/sdk/realtime";
import { createApp, type QueueMessage } from "./app.js";
import { drainOutbox, pruneOutbox } from "./outbox.js";
import { handleDeadLetterQueue, handleQueue } from "./queue.js";
import { unconfiguredDirectory, type InstallationDirectory } from "./installations.js";
import { importSecretKey } from "./secrets.js";
import { dohResolver } from "@admetos/sdk/ssrf";
import { flushSpans, tracingFromEnv, type TracingEnv } from "@admetos/sdk/spans";
import { createLogger, errorFields, inTrace, tracedFetch, withTrace } from "@admetos/sdk/trace";
import { durableObjectLimiter, memoryLimiter, type LimitPolicy, type RateLimiter } from "@admetos/sdk/ratelimit";
import { DEFAULT_BUS_LIMITS, busLimits, inflightLimitFor, parseHopLimits, parseInflightLimits, type BusLimitClass } from "./limits.js";
import { tickBackpressure } from "./backpressure.js";
import { pruneWebhooks } from "./webhook-store.js";
import { pruneReceipts } from "./receipts.js";
import { forget } from "./forget.js";
import { durableObjectQuietTimers, type QuietTimers } from "./quiet.js";

// The rate limit counters (ADR 0023): one Durable Object per org.
export { RateLimitCounter } from "@admetos/sdk/ratelimit";
// The quiet watch timers (ADR 0039): one Durable Object per subscription that declares `quiet`.
export { QuietTimer } from "./quiet.js";

const log = createLogger("events");

/**
 * Composition root: the only place that knows which vendors are configured.
 * Ably when ABLY_API_KEY is set, otherwise realtime is a no-op (the event log
 * and webhooks are the source of truth; realtime is only a nudge).
 */
export interface Env extends TracingEnv {
  DB: D1Database;
  EVENTS_QUEUE: Queue<QueueMessage>;
  ISSUER: string;
  ABLY_API_KEY?: string;
  /** Base64 32-byte AES key for webhook secrets at rest. Required: without it subscriptions and deliveries fail closed. */
  WEBHOOK_SECRET_KEY?: string;
  /**
   * Service binding to Accounts' `InstallationDirectory` entrypoint (RPC; the
   * public internet cannot call it). Required: without it every installation
   * check fails closed, so subscribing, cursor reads, machine-token publishing
   * and deliveries refuse or retry.
   */
  ACCOUNTS?: InstallationDirectory;
  /** Durable Object namespace of `RateLimitCounter`. Unset (a bare local run): each isolate counts alone. */
  RATE_LIMITER?: DurableObjectNamespace;
  /** Per-org rate limit overrides, JSON: `{"<org id>": {"publish": {"principal": 1200, "org": 3000}}}`. */
  RATE_LIMITS?: string;
  /** Per-org hop limits (ADR 0024), JSON: `{"<org id>": 4}`; 1 to 16, default 8. */
  HOP_LIMITS?: string;
  /** Per-org webhook deliveries in flight per subscription (ADR 0024 amendment), JSON: `{"<org id>": 25}`; 1 to 100, default 10. */
  INFLIGHT_LIMITS?: string;
  /** Durable Object namespace of `QuietTimer`. Unset: a subscription declaring `quiet` is refused with 503. */
  QUIET_TIMERS?: DurableObjectNamespace;
  /**
   * Service binding to Accounts' `ApprovalNotices` entrypoint (RPC): each of Govern's `call_approval.*`
   * events, so the people who may decide a held call find it in their inbox. Unset: nobody is notified there.
   */
  APPROVAL_NOTICES?: CallApprovalReactor;
}

function quietTimersFor(env: Env): QuietTimers | undefined {
  return env.QUIET_TIMERS ? durableObjectQuietTimers(env.QUIET_TIMERS) : undefined;
}

/** The dead-letter queue's name, as wrangler.toml binds it. */
const DLQ = "admetos-events-dlq";

const noRealtime: RealtimeProvider = {
  async publish() {},
  async issueSubscribeToken() {
    throw new Error("realtime is not configured");
  },
};

function realtimeFor(env: Env): RealtimeProvider {
  return env.ABLY_API_KEY ? ablyProvider({ apiKey: env.ABLY_API_KEY }) : noRealtime;
}

// One verifier per isolate so the remote JWKS is cached between requests (for two minutes, ADR 0028).
// Bus tokens and attached agent tokens are checked against the same key set.
let verifier: { issuer: string; v: ReturnType<typeof admetosVerifier>; jwks: IssuerKeys } | undefined;
function verifierFor(env: Env) {
  if (!env.ISSUER) throw new Error("ISSUER is not configured");
  if (verifier?.issuer !== env.ISSUER) {
    const jwks = issuerKeys(env.ISSUER);
    verifier = { issuer: env.ISSUER, jwks, v: admetosVerifier({ issuer: env.ISSUER, audience: EVENTS_AUDIENCE, jwks }) };
  }
  return verifier;
}

// One imported key per isolate; a missing or malformed key rejects on every use, never falls back to plaintext.
let sealing: { raw: string | undefined; key: Promise<CryptoKey> } | undefined;
function secretKeyFor(env: Env): Promise<CryptoKey> {
  if (!sealing || sealing.raw !== env.WEBHOOK_SECRET_KEY) {
    sealing = { raw: env.WEBHOOK_SECRET_KEY, key: importSecretKey(env.WEBHOOK_SECRET_KEY) };
  }
  const key = sealing.key;
  key.catch(() => {}); // the caller sees the rejection; this only stops an unhandled-rejection report
  return key;
}

// One parsed hop limit table per isolate. A malformed value never lifts the limit: the defaults hold.
let hops: { raw: string | undefined; limits: Record<string, number> } | undefined;
function hopLimitsFor(env: Env): Record<string, number> {
  if (!hops || hops.raw !== env.HOP_LIMITS) {
    let limits: Record<string, number> = {};
    try {
      limits = parseHopLimits(env.HOP_LIMITS);
    } catch (err) {
      log.error("HOP_LIMITS is malformed; using the default", errorFields(err));
    }
    hops = { raw: env.HOP_LIMITS, limits };
  }
  return hops.limits;
}

// One parsed in-flight limit table per isolate. A malformed value never lifts the cap: the default holds.
let inflight: { raw: string | undefined; limits: Record<string, number> } | undefined;
function inflightLimitsFor(env: Env): Record<string, number> {
  if (!inflight || inflight.raw !== env.INFLIGHT_LIMITS) {
    let limits: Record<string, number> = {};
    try {
      limits = parseInflightLimits(env.INFLIGHT_LIMITS);
    } catch (err) {
      log.error("INFLIGHT_LIMITS is malformed; using the default", errorFields(err));
    }
    inflight = { raw: env.INFLIGHT_LIMITS, limits };
  }
  return inflight.limits;
}

// One limiter and one parsed policy per isolate: the memory fallback must outlive a request to count anything.
let limiting: { raw: string | undefined; bound: boolean; limiter: RateLimiter; limits: LimitPolicy<BusLimitClass> } | undefined;
function limitingFor(env: Env) {
  if (!limiting || limiting.raw !== env.RATE_LIMITS || limiting.bound !== Boolean(env.RATE_LIMITER)) {
    let limits = DEFAULT_BUS_LIMITS;
    try {
      limits = busLimits(env.RATE_LIMITS);
    } catch (err) {
      // A bad override never takes the bus down: the defaults still hold.
      log.error("RATE_LIMITS is malformed; using the defaults", errorFields(err));
    }
    const limiter = env.RATE_LIMITER ? durableObjectLimiter(env.RATE_LIMITER) : memoryLimiter();
    limiting = { raw: env.RATE_LIMITS, bound: Boolean(env.RATE_LIMITER), limiter, limits };
  }
  return limiting;
}

// Every request runs in a trace (traceparent in, or a new one), logged as one JSON line.
const handle = withTrace("events", (request: Request, env: Env, ctx: ExecutionContext) => {
  const { limiter, limits } = limitingFor(env);
  const app = createApp({
    db: env.DB,
    queue: env.EVENTS_QUEUE,
    realtime: realtimeFor(env),
    verify: (token) => verifierFor(env).v.verifyAccessToken(token),
    verifyAgentToken: (token, audience) => {
      const { issuer, jwks } = verifierFor(env);
      return verifyAgentToken(token, { issuer, audience, jwks });
    },
    secretKey: () => secretKeyFor(env),
    installations: env.ACCOUNTS ?? unconfiguredDirectory,
    limiter,
    limits,
    hopLimits: hopLimitsFor(env),
    inflightLimits: inflightLimitsFor(env),
    quietTimers: quietTimersFor(env),
  });
  return app.fetch(request, env, ctx);
});

export default {
  // Each request is also a span when OTEL_EXPORTER_OTLP_ENDPOINT is set (ADR 0029); the spans are sent after the response.
  fetch(request, env, ctx) {
    tracingFromEnv(env);
    return handle(request, env, ctx);
  },
  async queue(batch, env, ctx) {
    tracingFromEnv(env);
    // Each delivery attempt is a span in its event's trace (queue.ts); they are sent once the batch is done.
    try {
      await consumeBatch(batch, env);
    } finally {
      ctx.waitUntil(flushSpans());
    }
  },
  /** Re-drains outbox rows a publish request did not get onto the queue. */
  async scheduled(_controller, env, ctx) {
    tracingFromEnv(env);
    try {
      await inTrace("events", () => tick(env), undefined, { name: "events.scheduled" });
    } finally {
      ctx.waitUntil(flushSpans());
    }
  },
} satisfies ExportedHandler<Env, QueueMessage>;

async function consumeBatch(batch: MessageBatch<QueueMessage>, env: Env): Promise<void> {
  if (batch.queue === DLQ) return handleDeadLetterQueue(batch, { db: env.DB, queue: env.EVENTS_QUEUE, inflightLimits: inflightLimitsFor(env) });
  // Webhooks carry the trace on; each message runs in its own (queue.ts).
  const fetcher: typeof fetch = tracedFetch((input, init) => fetch(input, init));
  await handleQueue(batch, {
    db: env.DB,
    queue: env.EVENTS_QUEUE,
    realtime: realtimeFor(env),
    fetch: fetcher,
    resolve: dohResolver(fetcher),
    secretKey: () => secretKeyFor(env),
    installations: env.ACCOUNTS ?? unconfiguredDirectory,
    inflightLimits: inflightLimitsFor(env),
    quietTimers: quietTimersFor(env),
    ...(env.APPROVAL_NOTICES ? { approvals: env.APPROVAL_NOTICES } : {}),
  });
}

/** The cron: re-drain the outbox, prune it, run backpressure, prune receipts, forget what Accounts said to. */
async function tick(env: Env): Promise<void> {
  const sent = await drainOutbox(env.DB, env.EVENTS_QUEUE, Date.now);
  if (sent) log.info("outbox re-drained", { events: sent });
  const pruned = await pruneOutbox(env.DB, Date.now());
  if (pruned) log.info("outbox pruned", { rows: pruned });
  // Backpressure: probe paused subscriptions, release backlogs within each cap, shed what waited too long.
  const limits = inflightLimitsFor(env);
  const bp = await tickBackpressure(env.DB, env.EVENTS_QUEUE, Date.now(), (org) => inflightLimitFor(limits, org));
  if (bp.probes || bp.released || bp.shed) log.info("backpressure", { ...bp });
  await pruneReceipts(env.DB, Date.now());
  await pruneWebhooks(env.DB, Date.now());
  const forgot = await forget(env.DB, Date.now());
  if (forgot.purged || forgot.erased) log.info("forgot", { ...forgot });
}
