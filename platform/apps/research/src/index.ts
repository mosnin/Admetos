import { ADMETOS_ISSUER, APP_ROLE, RESEARCH_APP, RESEARCH_AUDIENCE, isAgentToken, researchPrices } from "@admetos/contracts";
import { admetosVerifier, verifyAgentToken } from "@admetos/sdk/auth";
import { dohResolver, guardedFetch, workersConnect } from "@admetos/sdk/ssrf";
import { flushSpans, tracingFromEnv, type TracingEnv } from "@admetos/sdk/spans";
import { createLogger, errorFields, inTrace, tracedFetch, withTrace } from "@admetos/sdk/trace";
import { durableObjectLimiter, memoryLimiter, type RateLimiter } from "@admetos/sdk/ratelimit";
import { decodeJwt } from "jose";
import { createApp, type Principal } from "./app.js";
import { tregCatalog } from "./catalog.js";
import { DEFAULT_RESEARCH_LIMITS, researchLimits, type ResearchLimits } from "./limits.js";
import { httpMeter } from "./meter.js";
import { drainOutbox, httpBusPublisher, pruneOutbox } from "./outbox.js";
import { parallelProvider } from "./providers.js";
import { createService } from "./service.js";

export { RateLimitCounter } from "@admetos/sdk/ratelimit";

const log = createLogger("research");
const outbound = tracedFetch((i, init) => fetch(i, init));
/** Every call to a provider: resolved, refused if private, never redirected, with the current trace. */
const providerFetch = guardedFetch(dohResolver(outbound), workersConnect(outbound));

/**
 * Composition root: the only place that knows the vendors. Without a
 * provider's secret its routes answer 503; without research's own client the
 * wallet cannot be charged and paid routes answer 503 too.
 */
export interface Env extends TracingEnv {
  DB: D1Database;
  ISSUER: string;
  PUBLIC_URL: string;
  BILLING_URL?: string;
  EVENTS_URL?: string;
  PARALLEL_API_KEY?: string;
  PARALLEL_WEBHOOK_SECRET?: string;
  TREG_TOKEN?: string;
  RESEARCH_CLIENT_ID?: string;
  RESEARCH_CLIENT_SECRET?: string;
  RESEARCH_PRICES?: string;
  RATE_LIMITER?: DurableObjectNamespace;
  RATE_LIMITS?: string;
}

let verifiers: { issuer: string; v: ReturnType<typeof admetosVerifier> } | undefined;

/** A person's, an app's or an agent's token at the research audience or research's own. */
async function verify(env: Env, token: string): Promise<Principal> {
  const issuer = env.ISSUER || ADMETOS_ISSUER;
  if (verifiers?.issuer !== issuer) verifiers = { issuer, v: admetosVerifier({ issuer, audience: [RESEARCH_AUDIENCE, RESEARCH_APP] }) };
  let unverified: Record<string, unknown> = {};
  try {
    unverified = decodeJwt(token);
  } catch {
    throw new Error("not a JWT");
  }
  if (isAgentToken(unverified as { sub?: unknown; org?: { role?: unknown } })) {
    // Agent tokens are minted for one app audience only: research's own.
    const a = await verifyAgentToken(token, { issuer, audience: RESEARCH_APP });
    return { org: a.org.id, app: a.app, scopes: a.scope.split(/\s+/).filter(Boolean), kind: "agent", id: a.agent.id, agentId: a.agent.id };
  }
  const claims = await verifiers.v.verifyAccessToken(token);
  const kind = claims.org.role === APP_ROLE ? "app" : "person";
  return { org: claims.org.id, app: claims.app ?? null, scopes: claims.scope.split(/\s+/).filter(Boolean), kind, id: kind === "app" ? (claims.app ?? claims.sub) : claims.sub, agentId: null };
}

let limiting: { raw: string | undefined; bound: boolean; limiter: RateLimiter; limits: ResearchLimits } | undefined;
function limitingFor(env: Env) {
  if (!limiting || limiting.raw !== env.RATE_LIMITS || limiting.bound !== Boolean(env.RATE_LIMITER)) {
    let limits = DEFAULT_RESEARCH_LIMITS;
    try {
      limits = researchLimits(env.RATE_LIMITS);
    } catch (err) {
      log.error("RATE_LIMITS is malformed; using the defaults", errorFields(err));
    }
    limiting = { raw: env.RATE_LIMITS, bound: Boolean(env.RATE_LIMITER), limiter: env.RATE_LIMITER ? durableObjectLimiter(env.RATE_LIMITER) : memoryLimiter(), limits };
  }
  return limiting;
}

function depsFrom(env: Env) {
  const issuer = env.ISSUER || ADMETOS_ISSUER;
  const meter =
    env.RESEARCH_CLIENT_ID && env.RESEARCH_CLIENT_SECRET && env.BILLING_URL
      ? httpMeter({ issuer, clientId: env.RESEARCH_CLIENT_ID, clientSecret: env.RESEARCH_CLIENT_SECRET, billingUrl: env.BILLING_URL, fetch: outbound })
      : null;
  return {
    db: env.DB,
    provider: env.PARALLEL_API_KEY ? parallelProvider({ apiKey: env.PARALLEL_API_KEY, fetch: providerFetch }) : null,
    catalog: env.TREG_TOKEN ? tregCatalog({ token: env.TREG_TOKEN, fetch: providerFetch }) : null,
    meter,
    prices: researchPrices(env.RESEARCH_PRICES),
    webhookUrl: env.PARALLEL_WEBHOOK_SECRET && env.PUBLIC_URL ? `${env.PUBLIC_URL.replace(/\/$/, "")}/v1/webhooks/parallel` : null,
  };
}

const handle = withTrace("research", (request: Request, env: Env, ctx: ExecutionContext) => {
  const { limiter, limits } = limitingFor(env);
  const { app } = createApp({ ...depsFrom(env), verify: (t) => verify(env, t), webhookSecret: env.PARALLEL_WEBHOOK_SECRET ?? null, limiter, limits });
  return app.fetch(request, env, ctx);
});

/** Poll unfinished tasks, publish completion events, prune old outputs and sent events. */
function scheduled(env: Env): Promise<void> {
  return inTrace(
    "research",
    async () => {
      const now = Date.now();
      const service = createService({ ...depsFrom(env), now: () => now });
      const finished = await service.pollRunning();
      if (finished) log.info("finished tasks by polling", { tasks: finished });
      await service.pruneTasks();
      if (env.RESEARCH_CLIENT_ID && env.RESEARCH_CLIENT_SECRET && env.EVENTS_URL) {
        const bus = httpBusPublisher({ issuer: env.ISSUER || ADMETOS_ISSUER, clientId: env.RESEARCH_CLIENT_ID, clientSecret: env.RESEARCH_CLIENT_SECRET, eventsUrl: env.EVENTS_URL, fetch: outbound });
        const sent = await drainOutbox(env.DB, bus, now);
        if (sent) log.info("published events", { events: sent });
        await pruneOutbox(env.DB, now);
      }
    },
    undefined,
    { name: "research.scheduled" },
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
