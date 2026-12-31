import { durableProofs } from "./proofs.js";
export { McpProofStore } from "./proofs.js";
import definitions from "../definitions.json";
import { durableOperations } from "./operations.js";
import { issuerKeys } from "@admetos/sdk/auth";
import { WorkerEntrypoint, waitUntil } from "cloudflare:workers";
import { dohResolver } from "@admetos/sdk/ssrf";
import { MCP_ORIGIN, MCP_REVIEWED_ROUTES } from "@admetos/contracts";
import type { SearchView } from "./search-view.js";
import { metadataSetting } from "./metadata-policy.js";
import { browserOrigins, deploymentCache, enterprise, policyFetch } from "./deployment.js";
import { httpAccounts } from "./accounts.js";
import { createGateway, gatewayTokenVerifier } from "./gateway.js";
import { httpGraph } from "./graph.js";
import { tracingFromEnv, type TracingEnv } from "@admetos/sdk/spans";
import { productRoutes, serviceFetch } from "./routes.js";
import { eventFields, requestFields } from "./telemetry.js";
import { createLogger, tracedFetch, withTrace } from "@admetos/sdk/trace";
import { durableObjectLimiter } from "@admetos/sdk/ratelimit";
import { memoryGatewayLimiter } from "./rate-counter.js";
import { DEFAULT_GATEWAY_LIMITS, gatewayLimits, type GatewayLimits } from "./limits.js";
import { httpPolicy } from "./policy.js";
import { accountsServiceToken, httpApprovals, sharedSecret, type ServiceCredential } from "./govern.js";
import { durableObjectWaitpoints } from "./waitpoint.js";
import { durableObjectJournal } from "./journal.js";
import { httpCallEvents } from "./bus.js";
import { durableObjectTaintLabels, memoryTaintLabels } from "./taint.js";
import { DECISION_PAGE_MAX, d1DecisionStore, decisionLog, loggedWaitpoints, type DecisionLog, type DecisionRecord } from "./decisions.js";
import type { ApprovalState } from "@admetos/contracts";
import { REPORT_MAX_DAYS, autonomyMeters, autonomyReport, d1MeterStore, type AutonomyMeters, type AutonomyReport } from "./autonomy.js";

// The rate limit counters (ADR 0023): one Durable Object per org, and one per unauthenticated address.
export { RateLimitCounter } from "./rate-counter.js";
// Held calls waiting for approval (ADR 0026): one Durable Object per handle.
export { HeldCallStore } from "./waitpoint.js";
export { OperationStore } from "./operations.js";
export { JournalEntryStore } from "./journal.js";
// Taint labels (ADR 0040): one Durable Object per principal chain.
export { TaintLabelStore } from "./taint.js";

const log = createLogger("mcp");
// Every outbound call (Accounts, the bus, the apps' MCP servers) carries the current trace on.
const outbound = tracedFetch((input, init) => fetch(input, init));

/** Composition root: the only place that reads configuration. */
export interface Env extends TracingEnv {
  MCP_ROUTES?: string;
  MCP_BROWSER_ORIGINS?: string;
  MCP_SEARCH_VIEW?: SearchView;
  MCP_ACCOUNTS?: Fetcher;
  MCP_EVENTS?: Fetcher;
  MCP_POLICY_TRANSPORT?: "https" | "service";
  MCP_POLICY?: Fetcher;
  [key: `MCP_PRODUCT_${string}`]: Fetcher | undefined;
  MCP_PROFILE?: "enterprise" | "development";
  MCP_DIRECTORY_ENCODING?: "json" | "compact";
  MCP_TICKET_TOOLS?: "standard" | "guarded";
  MCP_GROUP_GRANTS?: "separate" | "private-reads";
  MCP_BATCH_DISCOVERY?: "on" | "off" | "private-reads";
  MCP_METADATA_CACHE?: string;
  ISSUER: string;
  /** Public origin; defaults to https://mcp.admetos.org. */
  PUBLIC_ORIGIN?: string;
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
  /** One intent per globally serialized object (ADR 0081). */
  OPERATIONS?: DurableObjectNamespace;
  /** Durable replay claims for signed public requests. No memory fallback. */
  MCP_PROOFS?: DurableObjectNamespace;
  /** Durable Object namespace of `TaintLabelStore` (ADR 0040). Unset (a bare local run): each isolate keeps its own labels. */
  TAINT?: DurableObjectNamespace;
  /** D1 database of the autonomy meters (migrations/). Unset: nothing is counted and the console's Autonomy report says so. */
  METERS?: D1Database;
}

function limitsFor(raw: string | undefined): GatewayLimits {
  try {
    return gatewayLimits(raw);
  } catch {
    // Development only. Enterprise validates the overrides at startup.
    log.error("Invalid RATE_LIMITS. Using development defaults.");
    return DEFAULT_GATEWAY_LIMITS;
  }
}

// A new gateway can reuse the pending reports for the same database.
// D1 identity keeps different deployments' reporting queues separate.
type Reports = { meters: AutonomyMeters; decisions: DecisionLog };
const reports = new WeakMap<D1Database, Reports>();
function reportsFor(db: D1Database | undefined) {
  if (!db) return;
  const active = reports.get(db);
  if (active) return active;
  const next = {
    meters: autonomyMeters({ store: d1MeterStore(db), log: entry => log.info("meters", eventFields(entry)) }),
    decisions: decisionLog({ store: d1DecisionStore(db), log: entry => log.info("decisions", eventFields(entry)) }),
  };
  reports.set(db, next);
  return next;
}

function accountsFetch(env: Env) {
  return env.MCP_ACCOUNTS ? serviceFetch(env.ISSUER, env.MCP_ACCOUNTS) : outbound;
}

function credentialFor(env: Env): ServiceCredential {
  return env.POLICY_SECRET
    ? sharedSecret(env.POLICY_SECRET)
    : accountsServiceToken({ issuer: env.ISSUER, clientId: env.MCP_CLIENT_ID, clientSecret: env.MCP_CLIENT_SECRET, fetch: accountsFetch(env), waitUntil });
}

const runtimeFor = deploymentCache((env: Env) => {
  const strict = enterprise(env);
  const routes = env.MCP_ROUTES === undefined ? undefined : productRoutes(env.MCP_ROUTES, env, strict || env.MCP_ROUTES === MCP_REVIEWED_ROUTES ? definitions : undefined);
  const busFetch = env.EVENTS_URL && env.MCP_EVENTS ? serviceFetch(env.EVENTS_URL, env.MCP_EVENTS) : outbound;
  const issuerFetch = accountsFetch(env);
  const issuerOrigin = new URL(env.ISSUER).origin;
  const sendEvent: typeof fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return (url.origin === issuerOrigin ? issuerFetch : busFetch)(input, init);
  };
  // Fail closed, loudly: without a decision point the gateway lists tools but runs none.
  if (!env.POLICY_URL) log.error("POLICY_URL is required; every tool call will be refused");
  const govern = policyFetch(env, outbound);
  const credential = credentialFor(env);
  const active = reportsFor(env.METERS);
  const logged = active?.decisions;
  if (!env.TAINT) log.warn("TAINT is not bound: taint labels are kept per isolate, which only a local run may rely on");
  if (env.POLICY_SECRET) log.warn("POLICY_SECRET is set: using the development credential at Govern, which production Govern refuses");
  return {
    bindingsCurrent: routes?.bindingsCurrent,
    reports: active,
    gateway: createGateway({
      enterprise: strict, routes, metadataCache: metadataSetting(env.MCP_METADATA_CACHE), searchView: env.MCP_SEARCH_VIEW,
      ticketTools: env.MCP_TICKET_TOOLS,
      browserOrigins: strict || env.MCP_BROWSER_ORIGINS !== undefined ? browserOrigins(env.MCP_BROWSER_ORIGINS) : undefined,
      operations: env.OPERATIONS ? durableOperations(env.OPERATIONS) : undefined,
      origin: env.PUBLIC_ORIGIN || MCP_ORIGIN,
      issuer: env.ISSUER,
      verify: gatewayTokenVerifier({ issuer: env.ISSUER, jwks: issuerKeys(env.ISSUER, { fetch: issuerFetch }) }),
      proofs: env.MCP_ACCOUNTS && env.MCP_PROOFS ? durableProofs(env.MCP_PROOFS) : undefined,
      accounts: httpAccounts({
        directoryEncoding: env.MCP_DIRECTORY_ENCODING,
        privateSubjects: !!env.MCP_ACCOUNTS, requireAccessVersion: strict, batchDiscovery: env.MCP_BATCH_DISCOVERY !== "off",
        groupService: strict && env.MCP_GROUP_GRANTS === "private-reads" ? routes?.readService : undefined,
        readService: strict && env.MCP_BATCH_DISCOVERY === "private-reads" ? routes?.readService : undefined,
        checkListing: routes?.checkListing, issuer: env.ISSUER, clientId: env.MCP_CLIENT_ID, clientSecret: env.MCP_CLIENT_SECRET, fetch: issuerFetch,
      }),
      ...(env.EVENTS_URL ? { graph: httpGraph({ eventsUrl: env.EVENTS_URL, fetch: busFetch }) } : {}),
      fetch: outbound,
      resolve: dohResolver(outbound),
      ...(env.POLICY_URL ? { policy: httpPolicy({ url: env.POLICY_URL, credential, fetch: govern }) } : {}),
      ...(env.POLICY_URL && env.HELD_CALLS
        ? { approvals: httpApprovals({ url: env.POLICY_URL, credential, fetch: govern }), waitpoints: logged ? loggedWaitpoints(durableObjectWaitpoints(env.HELD_CALLS), logged) : durableObjectWaitpoints(env.HELD_CALLS) }
        : {}),
      ...(env.JOURNAL ? { journal: durableObjectJournal(env.JOURNAL) } : {}),
      // The gateway's own call.compensated (ADR 0032), as a platform publisher on its first-party client.
      ...(env.JOURNAL && env.EVENTS_URL
        ? { events: httpCallEvents({ issuer: env.ISSUER, clientId: env.MCP_CLIENT_ID, clientSecret: env.MCP_CLIENT_SECRET, eventsUrl: env.EVENTS_URL, fetch: sendEvent }) }
        : {}),
      limiter: env.RATE_LIMITER ? durableObjectLimiter(env.RATE_LIMITER, { weighted: true }) : memoryGatewayLimiter(),
      limits: limitsFor(env.RATE_LIMITS),
      taint: env.TAINT ? durableObjectTaintLabels(env.TAINT) : memoryTaintLabels(),
      log: (entry) => log.info("gateway", entry),
      ...active,
    }),
  };
});

// Every request runs in a trace (traceparent in, or a new one), logged as one JSON line.
// After the response, the meters write what they have counted when a flush is due (one D1 batch).
const handle = withTrace("mcp", async (request: Request, env: Env, ctx: ExecutionContext) => {
  const { gateway, reports } = runtimeFor(env);
  const response = await gateway.fetch(request);
  // Finish with the exact runtime that admitted this request, even if a
  // replacement deployment was composed while waiting for a product.
  if (reports?.meters.due()) ctx.waitUntil(reports.meters.flush());
  if (reports?.decisions.due()) ctx.waitUntil(reports.decisions.flush());
  return response;
}, { pathLabel: "/:workspace", project: requestFields }); // Never log a workspace slug or approval handle in a path.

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
      enterprise(this.env);
      const approval = await httpApprovals({ url: this.env.POLICY_URL, credential: credentialFor(this.env), fetch: policyFetch(this.env, outbound) }).state(orgId, record.handle, AbortSignal.timeout(3000));
      return { record, approval };
    } catch {
      log.warn("approval state unavailable for the console", eventFields({ event: "mcp.approvals_unavailable" }));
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
