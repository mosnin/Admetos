import { WorkerEntrypoint } from "cloudflare:workers";
import { mcp20260728 } from "@admetos/sdk/mcp";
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
import { durableObjectWaitpoints, HeldCallStore as StoredCall } from "./waitpoint.js";
import { durableObjectJournal } from "./journal.js";
import { httpCallEvents } from "./bus.js";
import { durableObjectTaintLabels, memoryTaintLabels } from "./taint.js";
import { DECISION_PAGE_MAX, d1DecisionStore, decisionLog, loggedWaitpoints, type DecisionLog, type DecisionRecord } from "./decisions.js";
import type { ApprovalState } from "@admetos/contracts";
import { REPORT_MAX_DAYS, autonomyMeters, autonomyReport, d1MeterStore, type AutonomyMeters, type AutonomyReport } from "./autonomy.js";

// The rate limit counters (ADR 0023): one Durable Object per org, and one per unauthenticated address.
export { RateLimitCounter } from "@admetos/sdk/ratelimit";
// Held calls waiting for approval (ADR 0026): one Durable Object per handle.
export class HeldCallStore extends StoredCall {
  constructor(state: DurableObjectState, env: Env) {
    // Delivery of a recorded outcome uses only a short-lived service grant.
    // Local shared-secret configurations keep explicit recovery only.
    const enabled = env.POLICY_URL && env.ISSUER && env.MCP_CLIENT_ID && env.MCP_CLIENT_SECRET && !env.POLICY_SECRET;
    super(state, {
      ...(enabled ? { report: httpApprovals({ url: env.POLICY_URL!, credential: credentialFor(env), fetch: outbound }).report } : {}),
      log: entry => log.info("waitpoint", entry),
    });
  }
}
export { JournalEntryStore } from "./journal.js";
// Taint labels (ADR 0040): one Durable Object per principal chain.
export { TaintLabelStore } from "./taint.js";

const log = createLogger("mcp");
// Every outbound call (Accounts, the bus, the apps' MCP servers) carries the current trace on.
const outbound = tracedFetch((input, init) => fetch(input, init));

/** Composition root: the only place that reads configuration. */
export interface Env extends TracingEnv {
  ISSUER: string;
  /** Public origin; defaults to https://mcp.admetos.org. */
  PUBLIC_ORIGIN?: string;
  /** Opt-in tools profile for a complete origin. Omit for the established handshake. */
  MCP_TOOL_REVISION?: string;
  /** The gateway's web client at Accounts (manifest id `mcp`, first party). */
  MCP_CLIENT_ID: string;
  /** Secret binding, never a var. */
  MCP_CLIENT_SECRET: string;
  /**
   * The event bus, for the shared graph (`admetos_object`, `admetos_related`)
   * and the gateway's own `call.compensated` (ADR 0032). Unset: those tools
   * say the graph is unavailable, and undo publishes nothing.
   */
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
  /** Durable Object namespace of `JournalEntryStore` (ADR 0032). Unset: nothing is journaled and admetos_undo says it is unavailable. */
  JOURNAL?: DurableObjectNamespace;
  /** Durable Object namespace of `TaintLabelStore` (ADR 0040). Unset (a bare local run): each isolate keeps its own labels. */
  TAINT?: DurableObjectNamespace;
  /** D1 database of the autonomy meters (migrations/). Unset: nothing is counted and the console's Autonomy report says so. */
  METERS?: D1Database;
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
let cached: { key: string; gateway: ReturnType<typeof createGateway>; meters: AutonomyMeters | undefined } | undefined;
// One set of meters per isolate and database, kept across configuration changes so no count is lost.
let meters: { db: D1Database; meters: AutonomyMeters } | undefined;

function metersFor(env: Env): AutonomyMeters | undefined {
  if (!env.METERS) return undefined;
  if (meters?.db !== env.METERS) meters = { db: env.METERS, meters: autonomyMeters({ store: d1MeterStore(env.METERS), log: (entry) => log.info("meters", entry) }) };
  return meters.meters;
}

// One decision log per isolate and database, like the meters.
let decisions: { db: D1Database; log: DecisionLog } | undefined;

function decisionsFor(env: Env): DecisionLog | undefined {
  if (!env.METERS) return undefined;
  if (decisions?.db !== env.METERS) decisions = { db: env.METERS, log: decisionLog({ store: d1DecisionStore(env.METERS), log: (entry) => log.info("decisions", entry) }) };
  return decisions.log;
}

function credentialFor(env: Env): ServiceCredential {
  return env.POLICY_SECRET
    ? sharedSecret(env.POLICY_SECRET)
    : accountsServiceToken({ issuer: env.ISSUER, clientId: env.MCP_CLIENT_ID, clientSecret: env.MCP_CLIENT_SECRET, fetch: outbound });
}

function gatewayFor(env: Env) {
  if (!env.ISSUER || !env.MCP_CLIENT_ID || !env.MCP_CLIENT_SECRET) throw new Error("ISSUER, MCP_CLIENT_ID and MCP_CLIENT_SECRET are required");
  const key = [env.ISSUER, env.PUBLIC_ORIGIN, env.MCP_TOOL_REVISION, env.MCP_CLIENT_ID, env.MCP_CLIENT_SECRET, env.EVENTS_URL, env.RATE_LIMITS, Boolean(env.RATE_LIMITER), env.POLICY_URL, env.POLICY_SECRET, Boolean(env.HELD_CALLS), Boolean(env.TAINT), Boolean(env.JOURNAL)].join("\n");
  const metered = metersFor(env);
  if (cached?.key !== key || cached.meters !== metered) {
    // Fail closed, loudly: without a decision point the gateway lists tools but runs none.
    if (!env.POLICY_URL) log.error("POLICY_URL is required; every tool call will be refused");
    const credential = credentialFor(env);
    const logged = decisionsFor(env);
    if (!env.TAINT) log.warn("TAINT is not bound: taint labels are kept per isolate, which only a local run may rely on");
    if (env.POLICY_SECRET) log.warn("POLICY_SECRET is set: using the development credential at Govern, which production Govern refuses");
    cached = {
      key,
      gateway: createGateway({
        ...(env.MCP_TOOL_REVISION === mcp20260728.version ? { mcp: mcp20260728 } : {}),
        origin: env.PUBLIC_ORIGIN || MCP_ORIGIN,
        issuer: env.ISSUER,
        verify: gatewayTokenVerifier({ issuer: env.ISSUER }),
        accounts: httpAccounts({ issuer: env.ISSUER, clientId: env.MCP_CLIENT_ID, clientSecret: env.MCP_CLIENT_SECRET, fetch: outbound }),
        ...(env.EVENTS_URL ? { graph: httpGraph({ eventsUrl: env.EVENTS_URL, fetch: outbound }) } : {}),
        fetch: outbound,
        resolve: dohResolver(outbound),
        ...(env.POLICY_URL ? { policy: httpPolicy({ url: env.POLICY_URL, credential, fetch: outbound }) } : {}),
        ...(env.POLICY_URL && env.HELD_CALLS
          ? { approvals: httpApprovals({ url: env.POLICY_URL, credential, fetch: outbound }), waitpoints: logged ? loggedWaitpoints(durableObjectWaitpoints(env.HELD_CALLS), logged) : durableObjectWaitpoints(env.HELD_CALLS) }
          : {}),
        ...(env.JOURNAL ? { journal: durableObjectJournal(env.JOURNAL) } : {}),
        // The gateway's own call.compensated (ADR 0032), as a platform publisher on its first-party client.
        ...(env.JOURNAL && env.EVENTS_URL
          ? { events: httpCallEvents({ issuer: env.ISSUER, clientId: env.MCP_CLIENT_ID, clientSecret: env.MCP_CLIENT_SECRET, eventsUrl: env.EVENTS_URL, fetch: outbound }) }
          : {}),
        limiter: env.RATE_LIMITER ? durableObjectLimiter(env.RATE_LIMITER) : memoryLimiter(),
        limits: limitsFor(env.RATE_LIMITS),
        taint: env.TAINT ? durableObjectTaintLabels(env.TAINT) : memoryTaintLabels(),
        log: (entry) => log.info("gateway", entry),
        ...(metered ? { meters: metered } : {}),
        ...(logged ? { decisions: logged } : {}),
      }),
      meters: metered,
    };
  }
  return cached.gateway;
}

// Every request runs in a trace (traceparent in, or a new one), logged as one JSON line.
// After the response, the meters write what they have counted when a flush is due (one D1 batch).
const handle = withTrace("mcp", async (request: Request, env: Env, ctx: ExecutionContext) => {
  const response = await gatewayFor(env).fetch(request);
  const m = metersFor(env);
  if (m?.due()) ctx.waitUntil(m.flush());
  const d = decisionsFor(env);
  if (d?.due()) ctx.waitUntil(d.flush());
  return response;
});

/**
 * The console's Autonomy report, over a service binding (RPC; specs/console.md
 * "Autonomy"): Accounts binds this entrypoint and asks for one org's numbers.
 * A named entrypoint, so it has no URL and only a Worker bound to it can ask;
 * Accounts decides who may see which org's report.
 */
export class AutonomyReports extends WorkerEntrypoint<Env> {
  async report(orgId: string, days: number): Promise<AutonomyReport | null> {
    if (!this.env.METERS || typeof orgId !== "string" || !orgId) return null;
    return autonomyReport(d1MeterStore(this.env.METERS), orgId, Math.min(Math.max(Number(days) || 30, 1), REPORT_MAX_DAYS));
  }

  /**
   * One org's logged decisions, newest first (decisions.ts): the console's
   * approvals queue (`waiting`) and the Autonomy page's recent decisions.
   */
  async decisions(orgId: string, opts: { before?: string; limit?: number; waiting?: boolean } = {}): Promise<DecisionRecord[] | null> {
    if (!this.env.METERS || typeof orgId !== "string" || !orgId) return null;
    const before = typeof opts.before === "string" && !Number.isNaN(Date.parse(opts.before)) ? opts.before : undefined;
    return d1DecisionStore(this.env.METERS).list(orgId, { limit: Math.min(Math.max(Number(opts.limit) || 50, 1), DECISION_PAGE_MAX), waiting: opts.waiting === true, ...(before ? { before } : {}) });
  }

  /**
   * One decision in this org, by receipt id or held-call handle, with
   * Govern's approval state when it was held (who has answered so far).
   * `approval` is null when Govern has no record, undefined when it could
   * not be asked.
   */
  async decision(orgId: string, id: string): Promise<{ record: DecisionRecord; approval?: ApprovalState | null } | null> {
    if (!this.env.METERS || typeof orgId !== "string" || !orgId || typeof id !== "string" || !id || id.length > 120) return null;
    const record = await d1DecisionStore(this.env.METERS).get(orgId, id);
    if (!record) return null;
    if (!record.handle || !this.env.POLICY_URL || !this.env.ISSUER || !this.env.MCP_CLIENT_ID || !this.env.MCP_CLIENT_SECRET) return { record };
    try {
      const approval = await httpApprovals({ url: this.env.POLICY_URL, credential: credentialFor(this.env), fetch: outbound }).state(orgId, record.handle, AbortSignal.timeout(3000));
      return { record, approval };
    } catch (err) {
      log.warn("approval state unavailable for the console", { org: orgId, handle: record.handle, ...errorFields(err) });
      return { record };
    }
  }
}

export default {
  // Each request is also a span when OTEL_EXPORTER_OTLP_ENDPOINT is set (ADR 0029); withTrace sends
  // the spans through ctx.waitUntil after the response.
  fetch(request, env, ctx) {
    tracingFromEnv(env);
    return handle(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
