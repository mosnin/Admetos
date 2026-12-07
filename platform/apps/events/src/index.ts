import { EVENTS_AUDIENCE } from "@admetos/contracts";
import { admetosVerifier } from "@admetos/sdk/auth";
import { ablyProvider, type RealtimeProvider } from "@admetos/sdk/realtime";
import { createApp, type QueueMessage } from "./app.js";
import { drainOutbox, pruneOutbox } from "./outbox.js";
import { handleDeadLetterQueue, handleQueue } from "./queue.js";
import { unconfiguredDirectory, type InstallationDirectory } from "./installations.js";
import { importSecretKey } from "./secrets.js";
import { dohResolver } from "@admetos/sdk/ssrf";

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
let verifier: { issuer: string; v: ReturnType<typeof admetosVerifier> } | undefined;
function verifierFor(env: Env) {
  if (!env.ISSUER) throw new Error("ISSUER is not configured");
  if (verifier?.issuer !== env.ISSUER) verifier = { issuer: env.ISSUER, v: admetosVerifier({ issuer: env.ISSUER, audience: EVENTS_AUDIENCE }) };
  return verifier.v;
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
  fetch(request, env, ctx) {
    const app = createApp({
      db: env.DB,
      queue: env.EVENTS_QUEUE,
      realtime: realtimeFor(env),
      verify: (token) => verifierFor(env).verifyAccessToken(token),
      secretKey: () => secretKeyFor(env),
      installations: env.ACCOUNTS ?? unconfiguredDirectory,
    });
    return app.fetch(request, env, ctx);
  },
  async queue(batch, env) {
    if (batch.queue === DLQ) return handleDeadLetterQueue(batch, { db: env.DB, queue: env.EVENTS_QUEUE });
    const fetcher: typeof fetch = (input, init) => fetch(input, init);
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
  async scheduled(_controller, env) {
    const sent = await drainOutbox(env.DB, env.EVENTS_QUEUE, Date.now);
    if (sent) console.log(`events: outbox re-drained ${sent} event(s)`);
    const pruned = await pruneOutbox(env.DB, Date.now());
    if (pruned) console.log(`events: outbox pruned ${pruned} sent row(s)`);
  },
} satisfies ExportedHandler<Env, QueueMessage>;
