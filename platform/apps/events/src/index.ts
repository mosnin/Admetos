import { EVENTS_AUDIENCE } from "@admetos/contracts";
import { createRemoteJWKSet } from "jose";
import { admetosVerifier, verifyAgentToken } from "@admetos/sdk/auth";
import { ablyProvider, type RealtimeProvider } from "@admetos/sdk/realtime";
import { createApp, type QueueMessage } from "./app.js";
import { drainOutbox, pruneOutbox } from "./outbox.js";
import { handleDeadLetterQueue, handleQueue } from "./queue.js";
import { unconfiguredDirectory, type InstallationDirectory } from "./installations.js";
import { importSecretKey } from "./secrets.js";
import { dohResolver } from "@admetos/sdk/ssrf";
import { createLogger, inTrace, tracedFetch, withTrace } from "@admetos/sdk/trace";

const log = createLogger("events");

/**
 * Composition root: the only place that knows which vendors are configured.
 * Ably when ABLY_API_KEY is set, otherwise realtime is a no-op (the event log
 * and webhooks are the source of truth; realtime is only a nudge).
 */
export interface Env {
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

// One verifier per isolate so the remote JWKS is cached between requests.
// Bus tokens and attached agent tokens are checked against the same key set.
let verifier: { issuer: string; v: ReturnType<typeof admetosVerifier>; jwks: ReturnType<typeof createRemoteJWKSet> } | undefined;
function verifierFor(env: Env) {
  if (!env.ISSUER) throw new Error("ISSUER is not configured");
  if (verifier?.issuer !== env.ISSUER) {
    const jwks = createRemoteJWKSet(new URL(`${env.ISSUER}/.well-known/jwks.json`));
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

export default {
  // Every request runs in a trace (traceparent in, or a new one), logged as one JSON line.
  fetch: withTrace("events", (request: Request, env: Env, ctx: ExecutionContext) => {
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
    });
    return app.fetch(request, env, ctx);
  }),
  async queue(batch, env) {
    if (batch.queue === DLQ) return handleDeadLetterQueue(batch, { db: env.DB, queue: env.EVENTS_QUEUE });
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
    });
  },
  /** Re-drains outbox rows a publish request did not get onto the queue. */
  scheduled(_controller, env) {
    return inTrace("events", async () => {
      const sent = await drainOutbox(env.DB, env.EVENTS_QUEUE, Date.now);
      if (sent) log.info("outbox re-drained", { events: sent });
      const pruned = await pruneOutbox(env.DB, Date.now());
      if (pruned) log.info("outbox pruned", { rows: pruned });
    });
  },
} satisfies ExportedHandler<Env, QueueMessage>;
