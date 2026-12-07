import { MCP_ORIGIN } from "@admetos/contracts";
import { httpAccounts } from "./accounts.js";
import { createGateway, gatewayTokenVerifier } from "./gateway.js";
import { httpGraph } from "./graph.js";
import { createLogger, errorFields, tracedFetch, withTrace } from "@admetos/sdk/trace";
import { durableObjectLimiter, memoryLimiter } from "@admetos/sdk/ratelimit";
import { DEFAULT_GATEWAY_LIMITS, gatewayLimits, type GatewayLimits } from "./limits.js";
import { httpPolicy } from "./policy.js";

// The rate limit counters (ADR 0023): one Durable Object per org, and one per unauthenticated address.
export { RateLimitCounter } from "@admetos/sdk/ratelimit";

const log = createLogger("mcp");
// Every outbound call (Accounts, the bus, the apps' MCP servers) carries the current trace on.
const outbound = tracedFetch((input, init) => fetch(input, init));

/** Composition root: the only place that reads configuration. */
export interface Env {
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
  /** Govern, the policy decision point (ADR 0025). Unset, or without its secret: every tool call is refused. */
  POLICY_URL?: string;
  /** Secret binding: the gateway's service credential at the decision point. */
  POLICY_SECRET?: string;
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
  const key = [env.ISSUER, env.PUBLIC_ORIGIN, env.MCP_CLIENT_ID, env.MCP_CLIENT_SECRET, env.EVENTS_URL, env.RATE_LIMITS, Boolean(env.RATE_LIMITER), env.POLICY_URL, env.POLICY_SECRET].join("\n");
  if (cached?.key !== key) {
    // Fail closed, loudly: without a decision point the gateway lists tools but runs none.
    if (!env.POLICY_URL || !env.POLICY_SECRET) log.error("POLICY_URL and POLICY_SECRET are required; every tool call will be refused");
    cached = {
      key,
      gateway: createGateway({
        origin: env.PUBLIC_ORIGIN || MCP_ORIGIN,
        issuer: env.ISSUER,
        verify: gatewayTokenVerifier({ issuer: env.ISSUER }),
        accounts: httpAccounts({ issuer: env.ISSUER, clientId: env.MCP_CLIENT_ID, clientSecret: env.MCP_CLIENT_SECRET, fetch: outbound }),
        ...(env.EVENTS_URL ? { graph: httpGraph({ eventsUrl: env.EVENTS_URL, fetch: outbound }) } : {}),
        fetch: outbound,
        ...(env.POLICY_URL && env.POLICY_SECRET ? { policy: httpPolicy({ url: env.POLICY_URL, secret: env.POLICY_SECRET, fetch: outbound }) } : {}),
        limiter: env.RATE_LIMITER ? durableObjectLimiter(env.RATE_LIMITER) : memoryLimiter(),
        limits: limitsFor(env.RATE_LIMITS),
        log: (entry) => log.info("gateway", entry),
      }),
    };
  }
  return cached.gateway;
}

export default {
  // Every request runs in a trace (traceparent in, or a new one), logged as one JSON line.
  fetch: withTrace("mcp", (request: Request, env: Env) => gatewayFor(env).fetch(request)),
} satisfies ExportedHandler<Env>;
