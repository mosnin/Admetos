import { ADMETOS_ISSUER, EVENTS_AUDIENCE } from "@admetos/contracts";
import { durableObjectLimiter, memoryLimiter, type RateLimiter } from "@admetos/sdk/ratelimit";
import { flushSpans, tracingFromEnv, type TracingEnv } from "@admetos/sdk/spans";
import { createLogger, errorFields, inTrace, tracedFetch, withTrace } from "@admetos/sdk/trace";
import manifest from "../admetos-app.json" with { type: "json" };
import { createApp } from "./app.js";
import { tokenVerifier, type TokenVerifier } from "./auth.js";
import { DEFAULT_CANDOR_LIMITS, candorLimits, type CandorLimits } from "./limits.js";
import { appTokens, drainOutbox, httpBusPublisher, pruneOutbox } from "./outbox.js";
import { pruneExpired } from "./retention.js";
import { ensureSubscriptions, httpSubscriptionClient, secretKey, secretsFor } from "./subscriptions.js";

export { RateLimitCounter } from "@admetos/sdk/ratelimit";

const log = createLogger("candor");
const outbound = tracedFetch((i, init) => fetch(i, init));

/**
 * Composition root: the only place that reads the environment. Candor has no
 * R2 binding (ADR 0078 decision 4). Without Candor's client credentials the
 * cron publishes nothing and makes no subscriptions; without the
 * subscription key no delivery verifies. Neither falls back to a fake.
 */
export interface Env extends TracingEnv {
  DB: D1Database;
  ISSUER: string;
  PUBLIC_URL: string;
  EVENTS_URL?: string;
  BILLING_URL?: string;
  DRIVE_URL?: string;
  CANDOR_CLIENT_ID?: string;
  CANDOR_CLIENT_SECRET?: string;
  SUBSCRIPTION_SECRET_KEY?: string;
  RATE_LIMITER?: DurableObjectNamespace;
  RATE_LIMITS?: string;
}

let verifier: { issuer: string; v: TokenVerifier } | undefined;
function verifierFor(env: Env): TokenVerifier {
  const issuer = env.ISSUER || ADMETOS_ISSUER;
  if (verifier?.issuer !== issuer) verifier = { issuer, v: tokenVerifier({ issuer }) };
  return verifier.v;
}

let keyCache: { raw: string; key: Promise<CryptoKey> } | undefined;
function subscriptionKey(env: Env): Promise<CryptoKey> | null {
  if (!env.SUBSCRIPTION_SECRET_KEY) return null;
  if (keyCache?.raw !== env.SUBSCRIPTION_SECRET_KEY) keyCache = { raw: env.SUBSCRIPTION_SECRET_KEY, key: secretKey(env.SUBSCRIPTION_SECRET_KEY) };
  return keyCache.key;
}

let limiting: { raw: string | undefined; bound: boolean; limiter: RateLimiter; limits: CandorLimits } | undefined;
function limitingFor(env: Env) {
  if (!limiting || limiting.raw !== env.RATE_LIMITS || limiting.bound !== Boolean(env.RATE_LIMITER)) {
    let limits = DEFAULT_CANDOR_LIMITS;
    try {
      limits = candorLimits(env.RATE_LIMITS);
    } catch (err) {
      log.error("RATE_LIMITS is malformed; using the defaults", errorFields(err));
    }
    limiting = { raw: env.RATE_LIMITS, bound: Boolean(env.RATE_LIMITER), limiter: env.RATE_LIMITER ? durableObjectLimiter(env.RATE_LIMITER) : memoryLimiter(), limits };
  }
  return limiting;
}

const handle = withTrace("candor", (request: Request, env: Env, ctx: ExecutionContext) => {
  const { limiter, limits } = limitingFor(env);
  const { app } = createApp({
    db: env.DB,
    verifier: verifierFor(env),
    webhookSecrets: async (org, type) => {
      const key = subscriptionKey(env);
      return key ? secretsFor(env.DB, await key, org, type) : [];
    },
    manifest,
    limiter,
    limits,
  });
  return app.fetch(request, env, ctx);
});

/** Drain the outbox, make missing subscriptions, prune what has expired. */
function scheduled(env: Env): Promise<void> {
  return inTrace(
    "candor",
    async () => {
      const now = Date.now();
      await pruneExpired(env.DB, now);
      if (!env.CANDOR_CLIENT_ID || !env.CANDOR_CLIENT_SECRET || !env.EVENTS_URL) return;
      const tokens = appTokens({ issuer: env.ISSUER || ADMETOS_ISSUER, clientId: env.CANDOR_CLIENT_ID, clientSecret: env.CANDOR_CLIENT_SECRET, fetch: outbound });
      const bus = httpBusPublisher({ eventsUrl: env.EVENTS_URL, tokenFor: (org) => tokens(org, EVENTS_AUDIENCE, ["events:publish"]), fetch: outbound });
      const sent = await drainOutbox(env.DB, bus, now);
      if (sent) log.info("published events", { events: sent });
      await pruneOutbox(env.DB, now);
      const key = subscriptionKey(env);
      if (key) {
        const client = httpSubscriptionClient({ eventsUrl: env.EVENTS_URL, tokenFor: (org) => tokens(org, EVENTS_AUDIENCE, ["events:subscribe"]), fetch: outbound });
        const made = await ensureSubscriptions(env.DB, { client, key: await key, subscribes: manifest.events.subscribes, now });
        if (made) log.info("made subscriptions", { subscriptions: made });
      }
    },
    undefined,
    { name: "candor.scheduled" },
  );
}

export default {
  fetch(request, env, ctx) {
    tracingFromEnv(env);
    return handle(request, env, ctx);
  },
  scheduled(_controller, env) {
    tracingFromEnv(env);
    return scheduled(env).finally(flushSpans);
  },
} satisfies ExportedHandler<Env>;
