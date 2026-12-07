import { admetosVerifier } from "@admetos/sdk/auth";
import { ablyProvider, type RealtimeProvider } from "@admetos/sdk/realtime";
import { createApp, type QueueMessage } from "./app.js";
import { handleQueue } from "./queue.js";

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
}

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
  if (verifier?.issuer !== env.ISSUER) verifier = { issuer: env.ISSUER, v: admetosVerifier({ issuer: env.ISSUER, audience: "events" }) };
  return verifier.v;
}

export default {
  fetch(request, env, ctx) {
    const app = createApp({
      db: env.DB,
      queue: env.EVENTS_QUEUE,
      realtime: realtimeFor(env),
      verify: (token) => verifierFor(env).verifyAccessToken(token),
    });
    return app.fetch(request, env, ctx);
  },
  async queue(batch, env) {
    await handleQueue(batch, { db: env.DB, queue: env.EVENTS_QUEUE, realtime: realtimeFor(env), fetch: (input, init) => fetch(input, init) });
  },
} satisfies ExportedHandler<Env, QueueMessage>;
