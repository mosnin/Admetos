import { dohResolver } from "@admetos/sdk/ssrf";
import { MCP_ORIGIN } from "@admetos/contracts";
import { httpAccounts } from "./accounts.js";
import { createGateway, gatewayTokenVerifier } from "./gateway.js";
import { httpGraph } from "./graph.js";
import { tracingFromEnv, type TracingEnv } from "@admetos/sdk/spans";
import { createLogger, errorFields, tracedFetch, withTrace } from "@admetos/sdk/trace";
import { durableObjectLimiter, memoryLimiter } from "@admetos/sdk/ratelimit";
import { DEFAULT_GATEWAY_LIMITS, gatewayLimits, type GatewayLimits } from "./limits.js";
import { httpPolicy } from "./policy.js";
import { accountsServiceToken, httpApprovals, sharedSecret, type ServiceCredential } from "./govern.js";
import { durableObjectWaitpoints } from "./waitpoint.js";

// The rate limit counters (ADR 0023): one Durable Object per org, and one per unauthenticated address.
export { RateLimitCounter } from "@admetos/sdk/ratelimit";
// Held calls waiting for approval (ADR 0026): one Durable Object per handle.
export { HeldCallStore } from "./waitpoint.js";

const log = createLogger("mcp");
// Every outbound call (Accounts, the bus, the apps' MCP servers) carries the current trace on.
const outbound = tracedFetch((input, init) => fetch(input, init));

/** Composition root: the only place that reads configuration. */
export interface Env extends TracingEnv {
  ISSUER: string;
  /** Public origin; defaults to https://mcp.admetos.org. */
  PUBLIC_ORIGIN?: string;
  /** The gateway's web client at Accounts (manifest id `mcp`, first party). */
  MCP_CLIENT_ID: string;
  /** Secret binding, never a var. */
  MCP_CLIENT_SECRET: string;
  /** The event bus, for the shared graph (`admetos_object`, `admetos_related`). Unset: those tools say the graph is unavailable. */
  EVENTS_URL?: string;
  /** Durable Object namespace of `RateLimitCounter`. Unset (a bare local run): each isolate counts alone. */
  RATE_LIMITER?: DurableObjectNamespace;
  /** Per-org rate limit overrides, JSON: `{"<org id>": {"call": {"principal": 300, "org": 2000}}}`. */
  RATE_LIMITS?: string;
  /** Govern, the policy decision point (ADR 0025) and approval authority (ADR 0026). Unset: every tool call is refused. */
  POLICY_URL?: string;
  /**
   * Development only: a fixed bearer Govern accepts outside production
   * (ADMETOS_POLICY_SECRET there). In production the gateway presents a
   * service token from Accounts (client credentials, audience
   * urn:admetos:policy), minted with MCP_CLIENT_ID and MCP_CLIENT_SECRET.
   */
  POLICY_SECRET?: string;
  /** Durable Object namespace of `HeldCallStore`. Unset: calls that need approval are refused, not held. */
  HELD_CALLS?: DurableObjectNamespace;
}

function limitsFor(raw: string | undefined): GatewayLimits {
  try {
    return gatewayLimits(raw);
  } catch (err) {
    // A bad override never takes the gateway down: the defaults still hold.
    log.error("RATE_LIMITS is malformed; using the defaults", errorFields(err));
    return DEFAULT_GATEWAY_LIMITS;
  }
}

// One gateway per isolate, so the remote JWKS and the brief tool-list cache are reused.
let cached: { key: string; gateway: ReturnType<typeof createGateway> } | undefined;

function gatewayFor(env: Env) {
  if (!env.ISSUER || !env.MCP_CLIENT_ID || !env.MCP_CLIENT_SECRET) throw new Error("ISSUER, MCP_CLIENT_ID and MCP_CLIENT_SECRET are required");
  const key = [env.ISSUER, env.PUBLIC_ORIGIN, env.MCP_CLIENT_ID, env.MCP_CLIENT_SECRET, env.EVENTS_URL, env.RATE_LIMITS, Boolean(env.RATE_LIMITER), env.POLICY_URL, env.POLICY_SECRET, Boolean(env.HELD_CALLS)].join("\n");
  if (cached?.key !== key) {
    // Fail closed, loudly: without a decision point the gateway lists tools but runs none.
    if (!env.POLICY_URL) log.error("POLICY_URL is required; every tool call will be refused");
    const credential: ServiceCredential = env.POLICY_SECRET
      ? sharedSecret(env.POLICY_SECRET)
      : accountsServiceToken({ issuer: env.ISSUER, clientId: env.MCP_CLIENT_ID, clientSecret: env.MCP_CLIENT_SECRET, fetch: outbound });
    if (env.POLICY_SECRET) log.warn("POLICY_SECRET is set: using the development credential at Govern, which production Govern refuses");
    cached = {
      key,
      gateway: createGateway({
        origin: env.PUBLIC_ORIGIN || MCP_ORIGIN,
        issuer: env.ISSUER,
        verify: gatewayTokenVerifier({ issuer: env.ISSUER }),
        accounts: httpAccounts({ issuer: env.ISSUER, clientId: env.MCP_CLIENT_ID, clientSecret: env.MCP_CLIENT_SECRET, fetch: outbound }),
        ...(env.EVENTS_URL ? { graph: httpGraph({ eventsUrl: env.EVENTS_URL, fetch: outbound }) } : {}),
        fetch: outbound,
        resolve: dohResolver(outbound),
        ...(env.POLICY_URL ? { policy: httpPolicy({ url: env.POLICY_URL, credential, fetch: outbound }) } : {}),
        ...(env.POLICY_URL && env.HELD_CALLS
          ? { approvals: httpApprovals({ url: env.POLICY_URL, credential, fetch: outbound }), waitpoints: durableObjectWaitpoints(env.HELD_CALLS) }
          : {}),
        limiter: env.RATE_LIMITER ? durableObjectLimiter(env.RATE_LIMITER) : memoryLimiter(),
        limits: limitsFor(env.RATE_LIMITS),
        log: (entry) => log.info("gateway", entry),
      }),
    };
  }
  return cached.gateway;
}

// Every request runs in a trace (traceparent in, or a new one), logged as one JSON line.
const handle = withTrace("mcp", (request: Request, env: Env, _ctx: ExecutionContext) => gatewayFor(env).fetch(request));

export default {
  // Each request is also a span when OTEL_EXPORTER_OTLP_ENDPOINT is set (ADR 0029); withTrace sends
  // the spans through ctx.waitUntil after the response.
  fetch(request, env, ctx) {
    tracingFromEnv(env);
    return handle(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
