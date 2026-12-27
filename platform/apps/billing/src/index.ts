import { ADMETOS_ISSUER, BILLING_AUDIENCE } from "@admetos/contracts";
import { admetosVerifier } from "@admetos/sdk/auth";
import { billingProduct } from "./mcp.js";
import manifest from "../admetos.app.json";
import { createApp } from "./app.js";
import { stripeProvider, type CardProvider } from "./card.js";
import { drainOutbox, httpBusPublisher, pruneOutbox, type BusPublisher } from "./outbox.js";
import { reconcileStale } from "./reconcile.js";
import { pruneIntents } from "./topups.js";
import { sweepExpired } from "./wallet.js";
import { configIssue, facilitatorFor, type X402Config } from "./x402.js";
import { DEFAULT_BILLING_LIMITS, billingLimits, type BillingLimits } from "./limits.js";
import { flushSpans, tracingFromEnv, type TracingEnv } from "@admetos/sdk/spans";
import { createLogger, errorFields, inTrace, tracedFetch, withTrace } from "@admetos/sdk/trace";
import { durableObjectLimiter, memoryLimiter, type RateLimiter } from "@admetos/sdk/ratelimit";

// The Durable Object that keeps rate-limit counters (ADR 0023), bound as RATE_LIMITER.
export { RateLimitCounter } from "@admetos/sdk/ratelimit";

const log = createLogger("billing");
// Outbound calls (Stripe, the facilitator, Accounts, the bus) carry the current trace on.
const outbound = tracedFetch((i, init) => fetch(i, init));

/**
 * Composition root: the only place that knows which vendors are configured.
 * Without x402 settings the wallet takes no crypto; without both Stripe
 * secrets it takes no cards and never calls Stripe; without billing's own
 * client credentials and the bus URL, ledger events wait in the outbox.
 */
export interface Env extends TracingEnv {
  DB: D1Database;
  ISSUER: string;
  /** Public origin of this service; x402 intents are resources under it. */
  PUBLIC_URL: string;
  X402_NETWORK?: string;
  X402_ASSET?: string;
  X402_ASSET_SYMBOL?: string;
  X402_ASSET_DECIMALS?: string;
  X402_PAY_TO?: string;
  X402_FACILITATOR_URL?: string;
  /** "1" lets the built-in mock facilitator settle when no facilitator URL is set. Development only. */
  X402_ALLOW_MOCK?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  /** Comma-separated app ids allowed to import legacy wallets during their migration window. */
  BILLING_IMPORT_APPS?: string;
  BILLING_CLIENT_ID?: string;
  BILLING_CLIENT_SECRET?: string;
  EVENTS_URL?: string;
  /** Comma-separated user ids of platform operators (the same list as Accounts'). Unset: nobody. */
  OPERATOR_USER_IDS?: string;
  /** Durable Object namespace of `RateLimitCounter`. Unset (a bare local run): each isolate counts alone. */
  RATE_LIMITER?: DurableObjectNamespace;
  /** Per-org cap overrides, JSON: `{"<org id>": {"meter": {"principal": n, "org": n}}}`. Malformed: logged, defaults kept. */
  RATE_LIMITS?: string;
}

export function x402ConfigFrom(env: Env): X402Config | null {
  if (!env.X402_PAY_TO && !env.X402_FACILITATOR_URL && env.X402_ALLOW_MOCK !== "1") return null;
  return {
    network: env.X402_NETWORK ?? "base",
    // USDC on Base by default.
    asset: env.X402_ASSET ?? "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    assetSymbol: env.X402_ASSET_SYMBOL ?? "USDC",
    assetDecimals: Number(env.X402_ASSET_DECIMALS ?? "6"),
    payTo: env.X402_PAY_TO ?? "",
    facilitatorUrl: env.X402_FACILITATOR_URL || null,
    allowMock: env.X402_ALLOW_MOCK === "1" && !env.X402_FACILITATOR_URL,
    publicUrl: env.PUBLIC_URL,
  };
}

function cardFor(env: Env): CardProvider | null {
  if (!env.STRIPE_SECRET_KEY || !env.STRIPE_WEBHOOK_SECRET) return null;
  return stripeProvider({ secretKey: env.STRIPE_SECRET_KEY, webhookSecret: env.STRIPE_WEBHOOK_SECRET, fetch: outbound });
}

function busFor(env: Env): BusPublisher | null {
  if (!env.BILLING_CLIENT_ID || !env.BILLING_CLIENT_SECRET || !env.EVENTS_URL) return null;
  return httpBusPublisher({ issuer: env.ISSUER || ADMETOS_ISSUER, clientId: env.BILLING_CLIENT_ID, clientSecret: env.BILLING_CLIENT_SECRET, eventsUrl: env.EVENTS_URL, fetch: outbound });
}

function list(value: string | undefined): string[] {
  return (value ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

// One verifier per isolate so the remote JWKS is cached between requests.
let verifier: { issuer: string; v: ReturnType<typeof admetosVerifier> } | undefined;
function verifierFor(env: Env) {
  if (!env.ISSUER) throw new Error("ISSUER is not configured");
  if (verifier?.issuer !== env.ISSUER) verifier = { issuer: env.ISSUER, v: admetosVerifier({ issuer: env.ISSUER, audience: BILLING_AUDIENCE }) };
  return verifier.v;
}

// One limiter and one parsed policy per isolate: the memory fallback must outlive a request to count anything.
let limiting: { raw: string | undefined; bound: boolean; limiter: RateLimiter; limits: BillingLimits } | undefined;
function limitingFor(env: Env) {
  if (!limiting || limiting.raw !== env.RATE_LIMITS || limiting.bound !== Boolean(env.RATE_LIMITER)) {
    let limits = DEFAULT_BILLING_LIMITS;
    try {
      limits = billingLimits(env.RATE_LIMITS);
    } catch (err) {
      // A bad override never takes billing down or lifts a limit: the defaults still hold.
      log.error("RATE_LIMITS is malformed; using the defaults", errorFields(err));
    }
    const limiter = env.RATE_LIMITER ? durableObjectLimiter(env.RATE_LIMITER) : memoryLimiter();
    limiting = { raw: env.RATE_LIMITS, bound: Boolean(env.RATE_LIMITER), limiter, limits };
  }
  return limiting;
}

// Reuse the product's key cache for the lifetime of this environment.
// Only mount the reviewed service on its registered origin with a durable limiter.
const products = new WeakMap<Env, ReturnType<typeof billingProduct>>();
function productFor(request: Request, env: Env) {
  if (!env.RATE_LIMITER || !env.ISSUER || env.PUBLIC_URL !== manifest.homepage) return;
  const { pathname } = new URL(request.url);
  if (pathname !== "/mcp" && pathname !== "/.well-known/admetos-app.json") return;
  let product = products.get(env);
  if (!product) {
    product = billingProduct({ db: env.DB, issuer: env.ISSUER, ...limitingFor(env) });
    products.set(env, product);
  }
  return product;
}

const handle = withTrace("billing", (request: Request, env: Env, ctx: ExecutionContext) => {
  const x402 = x402ConfigFrom(env);
  const issue = configIssue(x402);
  if (x402 && issue) log.warn("x402 disabled", { issue });
  const { limiter, limits } = limitingFor(env);
  const app = createApp({
    mcp: productFor(request, env),
    db: env.DB,
    verify: (token) => verifierFor(env).verifyAccessToken(token),
    x402,
    facilitator: facilitatorFor(x402, outbound),
    card: cardFor(env),
    importApps: list(env.BILLING_IMPORT_APPS),
    operators: list(env.OPERATOR_USER_IDS),
    limiter,
    limits,
  });
  return app.fetch(request, env, ctx);
});

/** Releases expired holds, reconciles stuck x402 settlements, prunes unpaid intents and publishes ledger events. */
function scheduled(env: Env): Promise<void> {
  return inTrace("billing", async () => {
    const now = Date.now();
    const released = await sweepExpired(env.DB, now);
    if (released) log.info("released expired holds", { holds: released });
    try {
      const decided = await reconcileStale(env.DB, facilitatorFor(x402ConfigFrom(env), outbound), now);
      if (Object.values(decided).some(Boolean)) log.info("reconciled x402 settlements", decided);
    } catch (err) {
      log.error("x402 reconciliation run failed", errorFields(err));
    }
    await pruneIntents(env.DB, now);
    const bus = busFor(env);
    if (bus) {
      const sent = await drainOutbox(env.DB, bus, now);
      if (sent) log.info("published events", { events: sent });
      await pruneOutbox(env.DB, now);
    }
  }, undefined, { name: "billing.scheduled" });
}

export default {
  // Each request is also a span when OTEL_EXPORTER_OTLP_ENDPOINT is set (ADR 0029); withTrace sends
  // the spans through ctx.waitUntil after the response.
  fetch(request, env, ctx) {
    tracingFromEnv(env);
    return handle(request, env, ctx);
  },
  scheduled(_controller, env) {
    tracingFromEnv(env);
    return scheduled(env).finally(flushSpans);
  },
} satisfies ExportedHandler<Env>;
