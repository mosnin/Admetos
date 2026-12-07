import { decodeJwt, type JWTVerifyGetKey } from "jose";
import {
  MCP_AUDIENCE,
  MCP_CLIENT_SCOPES,
  MCP_TOOL_SCOPES_META,
  MemberRole,
  ObjectUrn,
  PENDING_APPROVAL_META,
  POLICY_VERSION,
  Slug,
  agentIdFromSubject,
  federatedToolName,
  isAgentToken,
  splitFederatedToolName,
  type ActClaim,
  type DelegationHop,
  type OrgClaim,
  type PendingApproval,
  type PolicyDecision,
  type PolicyRequest,
  type ToolPolicyDeclaration,
} from "@admetos/contracts";
import { TokenRequestError, admetosVerifier, verifyAgentToken } from "@admetos/sdk/auth";
import { withSecurityHeaders } from "@admetos/sdk/headers";
import { memoryLimiter, tierFor, type RateDecision, type RateLimiter } from "@admetos/sdk/ratelimit";
import { DownstreamError, RpcError, openSession } from "./downstream.js";
import { rank, summary, type IndexedTool } from "./search.js";
import { DEFAULT_GATEWAY_LIMITS, addressBucket, type GatewayLimitClass, type GatewayLimits } from "./limits.js";
import { PolicyUnavailable, decisionCache, toolAction, type PolicyDecisionPoint } from "./policy.js";
import { currentTrace, startTrace } from "@admetos/sdk/trace";

/**
 * The org gateway (ADR 0012, specs/mcp-gateway.md): one Streamable HTTP MCP
 * address per org, `<origin>/<org slug>`, protected by Accounts, federating
 * the tools of the org's installed apps under `<app>_<tool>`.
 *
 * Stateless JSON-RPC: initialize, ping, tools/list, tools/call. Each request
 * is authorized from its bearer token alone. The caller's token goes to
 * Accounts (its issuer) and nowhere else; each app gets a token exchanged for
 * its own audience, and the event bus a read-only graph token.
 *
 * Two modes, one token. At `/<slug>` a client sees five tools that work with
 * every product: find a tool by intent, describe it, call it, and open or
 * follow any record by URN. Hundreds of federated tools in one list is more
 * than any model chooses well from. At `/<slug>/all` a client sees every
 * federated tool, paginated. Both call any `<app>_<tool>` directly.
 *
 * Every federated call is put to the policy decision point first (ADR 0025)
 * and forwarded only on allow. No answer is a refusal.
 */

export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
const SERVER_INFO = { name: "admetos", title: "Admetos", version: "0.1.0" };
const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;
const MAX_TOOL_PAGES = 10;

/** Who called, from a verified gateway token. */
export interface Caller {
  kind: "person" | "agent";
  sub: string;
  org: OrgClaim;
  scope: string;
  /** Who the token says acts for whom: the MCP client a person signed in through, and any `act` hops. */
  delegation?: DelegationHop[];
}

/** An installed app the caller may reach (Accounts' `GET /mcp/apps`). */
export interface CatalogApp {
  id: string;
  name: string;
  mcp: string;
  scopes: string[];
  /** What the installed manifest declares each tool does (ADR 0025). A tool not listed is undeclared. */
  tools?: ToolPolicyDeclaration[];
}

/** Accounts, as the gateway uses it. Every call presents the caller's token to its issuer only. */
export interface Accounts {
  catalog(callerToken: string, signal: AbortSignal): Promise<CatalogApp[]>;
  exchange(callerToken: string, appId: string, signal: AbortSignal): Promise<{ access_token: string; scope: string }>;
  /** A read-only token for the caller's org's shared graph at the event bus. Refused when the caller lacks `events:read`. */
  graphToken(callerToken: string, signal: AbortSignal): Promise<{ access_token: string }>;
}

/** A card from the shared graph (`GET /v1/objects/:urn`). */
export interface GraphObject {
  urn: string;
  app: string;
  kind: string;
  card: Record<string, unknown>;
  time: string;
}

export interface GraphLink {
  rel: string;
  urn: string;
  is?: string;
  title?: string;
  object?: Record<string, unknown>;
  time: string;
}

export interface GraphLinks {
  outgoing?: GraphLink[];
  incoming?: GraphLink[];
  next?: { outgoing?: string | null; incoming?: string | null };
}

/** The event bus's graph reads, with a graph token. */
export interface Graph {
  object(token: string, urn: string, signal: AbortSignal): Promise<GraphObject | null>;
  links(token: string, urn: string, q: { direction: "outgoing" | "incoming" | "both"; limit: number; after?: string }, signal: AbortSignal): Promise<GraphLinks>;
}

export interface GatewayDeps {
  /** Public origin, e.g. https://mcp.admetos.org. */
  origin: string;
  issuer: string;
  /** Verify a gateway token; throw if it is not one. */
  verify(token: string): Promise<Caller>;
  accounts: Accounts;
  /** The shared graph. Without it `admetos_object` and `admetos_related` answer that it is unavailable. */
  graph?: Graph;
  /** For the apps' MCP endpoints. */
  fetch: typeof fetch;
  /**
   * The policy decision point every federated call is put to before it is
   * forwarded (ADR 0025). Without one, every call is refused.
   */
  policy?: PolicyDecisionPoint;
  /** Deadlines in ms. */
  timeouts?: { accounts?: number; list?: number; call?: number; graph?: number; policy?: number };
  /** How long a tool list is reused, per org, caller, app and scopes. Tool results are never cached. */
  listCacheMs?: number;
  now?: () => number;
  log?: (entry: Record<string, unknown>) => void;
  /**
   * Rate limits (ADR 0023). Defaults to one process's counters, which is right
   * for tests and local runs only; the Worker passes the Durable Object adapter.
   */
  limiter?: RateLimiter;
  /** The caps, with per-org overrides. Defaults to `DEFAULT_GATEWAY_LIMITS`. */
  limits?: GatewayLimits;
}

/** The JSON-RPC error code of a refusal for rate (implementation-defined server error range). */
export const RATE_LIMITED = -32029;
/** The JSON-RPC error code of a call the policy decision point denied. */
export const POLICY_DENIED = -32030;
/** The JSON-RPC error code of a call refused because no policy decision could be had. */
export const POLICY_UNAVAILABLE = -32031;
/** Seconds a client is asked to wait when the limiter cannot answer for an unauthenticated request. */
const LIMITER_DOWN_RETRY_SECONDS = 5;

/** Verify a gateway token: a person's (role owner, admin or member) or an agent's, with `MCP_AUDIENCE`. */
export function gatewayTokenVerifier(opts: { issuer: string; jwks?: JWTVerifyGetKey }): (token: string) => Promise<Caller> {
  const people = admetosVerifier({ issuer: opts.issuer, audience: MCP_AUDIENCE, ...(opts.jwks ? { jwks: opts.jwks } : {}) });
  return async (token) => {
    let unverified: Record<string, unknown>;
    try {
      unverified = decodeJwt(token) as Record<string, unknown>;
    } catch {
      throw new Error("not a JWT");
    }
    if (isAgentToken(unverified as { sub?: unknown; org?: { role?: unknown } })) {
      const c = await verifyAgentToken(token, { issuer: opts.issuer, audience: MCP_AUDIENCE, ...(opts.jwks ? { jwks: opts.jwks } : {}) });
      return { kind: "agent", sub: c.sub, org: c.org, scope: c.scope, delegation: [] };
    }
    const c = await people.verifyAccessToken(token);
    // Positively a person: an app's machine token never speaks through the gateway.
    if (!MemberRole.safeParse(c.org.role).success) throw new Error("not a person's or an agent's token");
    return { kind: "person", sub: c.sub, org: c.org, scope: c.scope, delegation: [{ kind: "client", id: c.client_id }, ...actHops(c.act)] };
  };
}

interface RpcMessage {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

type Tool = Record<string, unknown> & { name: string };

export function createGateway(deps: GatewayDeps) {
  const origin = new URL(deps.origin).origin;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((entry) => console.log(JSON.stringify(entry)));
  const t = { accounts: 5000, list: 8000, call: 30000, graph: 5000, policy: 1500, ...deps.timeouts };
  const listCacheMs = deps.listCacheMs ?? 30_000;
  const lists = new Map<string, { expires: number; tools: Tool[] }>();
  const limiter = deps.limiter ?? memoryLimiter({ now });
  const decisions = decisionCache({ now });
  const limits = deps.limits ?? DEFAULT_GATEWAY_LIMITS;

  function tooMany(id: unknown, retryAfterSeconds: number): Response {
    return Response.json(
      {
        jsonrpc: "2.0",
        id: rpcId(id),
        error: { code: RATE_LIMITED, message: `Too many requests. Retry after ${retryAfterSeconds} seconds.`, data: { retryAfter: retryAfterSeconds } },
      },
      { status: 429, headers: { "retry-after": String(retryAfterSeconds), "cache-control": "no-store" } },
    );
  }

  /**
   * A request without a valid token: counted per address, then answered by
   * `respond`. Fails closed: this is the limit on guessing tokens, so when the
   * limiter cannot answer the request is refused with 503.
   */
  async function unauthenticated(req: Request, respond: () => Response): Promise<Response> {
    const bucket = addressBucket(req.headers.get("cf-connecting-ip") ?? "unknown");
    let d: RateDecision;
    try {
      d = await limiter.take(`ip:${bucket}`, [{ key: `mcp:unauthenticated:ip:${bucket}`, max: limits.unauthenticated, windowSeconds: limits.windowSeconds }]);
    } catch (err) {
      log({ event: "mcp.ratelimit_unavailable", class: "unauthenticated", failed: "closed", reason: reason(err) });
      return Response.json(
        { jsonrpc: "2.0", id: null, error: { code: -32603, message: "Try again shortly." } },
        { status: 503, headers: { "retry-after": String(LIMITER_DOWN_RETRY_SECONDS), "cache-control": "no-store" } },
      );
    }
    if (d.ok) return respond();
    log({ event: "mcp.rate_limited", class: "unauthenticated", limit: "address", retryAfter: d.retryAfterSeconds });
    return tooMany(null, d.retryAfterSeconds);
  }

  /**
   * One request from a verified caller, counted per principal and per org in
   * its class. A refusal is the 429 to answer with. Fails open: these caps
   * guard throughput, not credentials, so a limiter that cannot answer is
   * logged and the request goes on.
   */
  async function limited(caller: Caller, cls: GatewayLimitClass, id: unknown): Promise<Response | undefined> {
    const tier = tierFor(limits, cls, caller.org.id);
    // Keys are whole on their own (the memory adapter has no scopes): a principal's key names its org.
    const principalKey = `mcp:${cls}:org:${caller.org.id}:principal:${caller.sub}`;
    let d: RateDecision;
    try {
      d = await limiter.take(`org:${caller.org.id}`, [
        { key: principalKey, max: tier.principal, windowSeconds: limits.windowSeconds },
        { key: `mcp:${cls}:org:${caller.org.id}`, max: tier.org, windowSeconds: limits.windowSeconds },
      ]);
    } catch (err) {
      log({ event: "mcp.ratelimit_unavailable", class: cls, org: caller.org.id, failed: "open", reason: reason(err) });
      return undefined;
    }
    if (d.ok) return undefined;
    log({
      event: "mcp.rate_limited",
      class: cls,
      limit: d.key === principalKey ? "principal" : "org",
      org: caller.org.id,
      principal: caller.kind,
      // An agent id names a machine; a person's id is left out of the line.
      ...(caller.kind === "agent" ? { agent: caller.sub } : {}),
      retryAfter: d.retryAfterSeconds,
    });
    return tooMany(id, d.retryAfterSeconds);
  }

  const metadataUrl = (path: string) => `${origin}/.well-known/oauth-protected-resource/${path}`;
  const issuer = deps.issuer.replace(/\/+$/, "");

  function challenge(path: string, status: 401 | 403, error?: string, description?: string): Response {
    const parts = [
      ...(error ? [`error="${error}"`] : []),
      ...(description ? [`error_description="${description}"`] : []),
      `resource_metadata="${metadataUrl(path)}"`,
      `scope="${MCP_CLIENT_SCOPES.join(" ")}"`,
    ];
    return Response.json(
      { error: error ?? "unauthorized", ...(description ? { error_description: description } : {}) },
      { status, headers: { "www-authenticate": `Bearer ${parts.join(", ")}`, "cache-control": "no-store" } },
    );
  }

  function protectedResourceMetadata(path: string): Response {
    return Response.json(
      {
        resource: `${origin}/${path}`,
        authorization_servers: [deps.issuer],
        scopes_supported: MCP_CLIENT_SCOPES,
        bearer_methods_supported: ["header"],
        resource_name: "Admetos",
      },
      { headers: { "cache-control": "public, max-age=3600" } },
    );
  }

  async function catalog(token: string): Promise<CatalogApp[]> {
    return deps.accounts.catalog(token, AbortSignal.timeout(t.accounts));
  }

  /** The app's tools this caller may use, filtered by the downstream token's scopes. Cached briefly. */
  async function appTools(caller: Caller, token: string, app: CatalogApp): Promise<Tool[]> {
    const key = [caller.org.id, caller.sub, app.id, app.mcp, [...app.scopes].sort().join(" ")].join("|");
    const hit = lists.get(key);
    if (hit && hit.expires > now()) return hit.tools;
    const signal = AbortSignal.timeout(t.list);
    const downstream = await deps.accounts.exchange(token, app.id, signal);
    const session = await openSession(deps.fetch, app.mcp, downstream.access_token, signal);
    const held = new Set(downstream.scope.split(/\s+/).filter(Boolean));
    const tools: Tool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_TOOL_PAGES; page++) {
      const result = (await session.request("tools/list", cursor ? { cursor } : {})) as { tools?: unknown; nextCursor?: unknown } | undefined;
      for (const tool of Array.isArray(result?.tools) ? result.tools : []) {
        if (permitted(tool, held)) tools.push(tool);
      }
      cursor = typeof result?.nextCursor === "string" && result.nextCursor ? result.nextCursor : undefined;
      if (!cursor) break;
    }
    if (lists.size > 1000) lists.delete(lists.keys().next().value!);
    lists.set(key, { expires: now() + listCacheMs, tools });
    return tools;
  }

  /** Every federated tool the caller may use, and the apps that could not be listed. */
  async function federated(caller: Caller, token: string, only?: string): Promise<{ tools: IndexedTool[]; unavailable: string[] }> {
    const apps = (await catalog(token)).filter((a) => !only || a.id === only);
    const unavailable: string[] = [];
    const perApp = await Promise.all(
      apps.map((app) =>
        appTools(caller, token, app).then(
          (tools) => tools.map((tool) => ({ name: federatedToolName(app.id, tool.name), app: { id: app.id, name: app.name }, tool })),
          (err: unknown) => {
            // One app failing never breaks the listing: leave it out and say why.
            log({ event: "mcp.app_unavailable", org: caller.org.id, app: app.id, op: "tools/list", reason: reason(err) });
            unavailable.push(app.name);
            return [];
          },
        ),
      ),
    );
    return { tools: perApp.flat(), unavailable };
  }

  /** Every federated tool, in a stable order, as `tools/list` shows it at `/<slug>/all`. */
  async function listAll(caller: Caller, token: string): Promise<Tool[]> {
    return (await federated(caller, token)).tools.map((t) => ({ ...t.tool, name: t.name }));
  }

  async function callTool(caller: Caller, token: string, params: Record<string, unknown>): Promise<CallOutcome> {
    const name = typeof params.name === "string" ? params.name : "";
    const split = splitFederatedToolName(name);
    const unknown = { error: { code: -32602, message: `Unknown tool: ${name}` } };
    if (!split) return unknown;
    const app = (await catalog(token)).find((a) => a.id === split.appId);
    if (!app) return unknown;
    // Only a tool the caller would see listed may be called.
    let tools: Tool[];
    try {
      tools = await appTools(caller, token, app);
    } catch (err) {
      log({ event: "mcp.app_unavailable", org: caller.org.id, app: app.id, op: "tools/list", reason: reason(err) });
      return unavailable(app);
    }
    if (!tools.some((tool) => tool.name === split.tool)) return unknown;
    const args = params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments) ? (params.arguments as Record<string, unknown>) : {};
    // Nothing is forwarded until the decision point allows it (ADR 0025).
    const gate = await checkPolicy(caller, app, split.tool, args);
    if (gate) return gate;
    const signal = AbortSignal.timeout(t.call);
    try {
      const downstream = await deps.accounts.exchange(token, app.id, signal);
      const session = await openSession(deps.fetch, app.mcp, downstream.access_token, signal);
      return { result: await session.request("tools/call", { name: split.tool, arguments: args }) };
    } catch (err) {
      if (err instanceof RpcError) return { error: { code: err.code, message: err.message, ...(err.data !== undefined ? { data: err.data } : {}) } };
      log({ event: "mcp.app_unavailable", org: caller.org.id, app: app.id, op: "tools/call", reason: reason(err) });
      return unavailable(app);
    }
  }

  /**
   * Ask the decision point about one federated call. Undefined means go on;
   * anything else is the answer to give instead, and the call is not made.
   * The facts come from the verified token and the installed manifest only.
   */
  async function checkPolicy(caller: Caller, app: CatalogApp, tool: string, args: Record<string, unknown>): Promise<CallOutcome | undefined> {
    const traceId = currentTrace()?.traceId ?? startTrace().traceId;
    const agentId = caller.kind === "agent" ? agentIdFromSubject(caller.sub) : null;
    const request: PolicyRequest = {
      version: POLICY_VERSION,
      principal: {
        kind: caller.kind,
        id: agentId ?? caller.sub,
        org: { id: caller.org.id, slug: caller.org.slug },
        // The verifier lets only people (owner, admin, member) and agents through; `app` never arrives here.
        role: caller.org.role === "app" ? "member" : caller.org.role,
        scopes: caller.scope.split(/\s+/).filter(Boolean).sort(),
        delegation: caller.delegation ?? [],
      },
      action: await toolAction(app.id, tool, app.tools?.find((d) => d.name === tool), args),
      context: { traceId, at: new Date(now()).toISOString() },
    };
    const base = { org: caller.org.id, app: app.id, tool, principal: caller.kind, ...(agentId ? { agent: agentId } : {}) };
    let decision: PolicyDecision | undefined = decisions.get(request);
    const cached = Boolean(decision);
    if (!decision) {
      try {
        if (!deps.policy) throw new PolicyUnavailable("no decision point is configured");
        const signal = AbortSignal.timeout(t.policy);
        decision = await Promise.race([
          deps.policy.decide(request, signal),
          new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new PolicyUnavailable("timed out")), { once: true })),
        ]);
      } catch (err) {
        log({ event: "mcp.policy_unavailable", ...base, failed: "closed", reason: err instanceof PolicyUnavailable ? err.message : reason(err) });
        return {
          error: { code: POLICY_UNAVAILABLE, message: "Refused: the policy check could not be made. Nothing was run; try again shortly.", data: { reasons: [{ code: "policy.unavailable" }], traceId } },
        };
      }
      decisions.set(request, decision);
    }
    log({ event: "mcp.policy_decision", ...base, decision: decision.decision, reasons: decision.reasons.map((r) => r.code), receipt: decision.receipt.id, cached });
    if (decision.decision === "allow") return undefined;
    const codes = decision.reasons.map((r) => r.code).join(", ");
    if (decision.decision === "deny") {
      return {
        error: {
          code: POLICY_DENIED,
          message: `Refused by policy (${codes}). Nothing was run.`,
          data: { decision: "deny", reasons: decision.reasons, receipt: decision.receipt, traceId: decision.traceId },
        },
      };
    }
    // Needs approval. There is no waitpoint yet to park it at, so nothing runs; the result says what it would take.
    const pending: PendingApproval = {
      status: "pending_approval",
      tool: federatedToolName(app.id, tool),
      reasons: decision.reasons,
      obligations: decision.obligations,
      argumentsHash: request.action.argumentsHash,
      receipt: decision.receipt,
      traceId: decision.traceId,
    };
    return {
      result: {
        isError: true,
        content: [{ type: "text", text: `Not run: this call needs approval first (${codes}). Nothing was changed.` }],
        structuredContent: pending,
        _meta: { [PENDING_APPROVAL_META]: true },
      },
    };
  }

  // ---- the five tools every connection gets -------------------------------

  const openUrl = (urn: string) => `${issuer}/l/${urn}`;

  async function search(caller: Caller, token: string, args: Record<string, unknown>): Promise<ToolResult> {
    const query = typeof args.query === "string" ? args.query.slice(0, 500) : "";
    const app = typeof args.app === "string" && args.app ? args.app : undefined;
    const limit = clampInt(args.limit, 1, 25, 8);
    if (!query.trim() && !app) {
      // Nothing asked: say what is installed, so the next search can be narrower.
      const apps = await catalog(token);
      return ok({ apps: apps.map((a) => ({ id: a.id, name: a.name })), hint: "Search with a query, an app, or both." });
    }
    const { tools, unavailable: down } = await federated(caller, token, app);
    const ranked = query.trim() ? rank(tools, query).map((r) => r.tool) : [...tools].sort((a, b) => a.name.localeCompare(b.name));
    return ok({
      tools: ranked.slice(0, limit).map(summary),
      matches: ranked.length,
      ...(down.length ? { unavailable: down } : {}),
    });
  }

  async function describe(caller: Caller, token: string, args: Record<string, unknown>): Promise<ToolResult> {
    const name = typeof args.name === "string" ? args.name : "";
    const core = CORE_TOOLS.find((c) => c.name === name);
    if (core) return ok({ ...core, app: "admetos" });
    const split = splitFederatedToolName(name);
    const app = split && (await catalog(token)).find((a) => a.id === split.appId);
    if (!split || !app) return fail(`No tool is named ${name}. Find one with admetos_search.`);
    let tools: Tool[];
    try {
      tools = await appTools(caller, token, app);
    } catch (err) {
      log({ event: "mcp.app_unavailable", org: caller.org.id, app: app.id, op: "tools/list", reason: reason(err) });
      return unavailable(app).result;
    }
    const tool = tools.find((x) => x.name === split.tool);
    if (!tool) return fail(`No tool is named ${name}. Find one with admetos_search.`);
    return ok({ ...tool, name, app: app.id });
  }

  async function call(caller: Caller, token: string, args: Record<string, unknown>): Promise<ToolResult> {
    const name = typeof args.name === "string" ? args.name : "";
    const inner = args.arguments && typeof args.arguments === "object" && !Array.isArray(args.arguments) ? (args.arguments as Record<string, unknown>) : {};
    if (name === "admetos_call") return fail("admetos_call cannot call itself.");
    if (CORE_NAMES.has(name)) return core(caller, token, name, inner);
    const { result, error } = await callTool(caller, token, { name, arguments: inner });
    // Through the meta tool an app's refusal is a tool result, which a model reads and can recover from.
    if (error) return fail(error.code === -32602 && error.message.startsWith("Unknown tool") ? `No tool is named ${name}. Find one with admetos_search.` : error.message);
    return result as ToolResult;
  }

  /** A graph token for the caller, or the tool result that explains why there is none. */
  async function graphAccess(caller: Caller, token: string): Promise<{ graph: Graph; token: string } | { refused: ToolResult }> {
    if (!deps.graph) return { refused: fail("The workspace graph is not available on this connection.") };
    try {
      const g = await deps.accounts.graphToken(token, AbortSignal.timeout(t.accounts));
      return { graph: deps.graph, token: g.access_token };
    } catch (err) {
      if (err instanceof TokenRequestError && err.code === "invalid_scope") {
        return { refused: fail("This connection may not read the workspace graph: it needs the events:read permission.") };
      }
      log({ event: "mcp.graph_unavailable", org: caller.org.id, op: "token", reason: reason(err) });
      return { refused: fail("The workspace graph is unavailable right now.") };
    }
  }

  async function object(caller: Caller, token: string, args: Record<string, unknown>): Promise<ToolResult> {
    const urn = ObjectUrn.safeParse(args.urn);
    if (!urn.success) return fail("urn must look like urn:admetos:<app>:<kind>:<id>.");
    const access = await graphAccess(caller, token);
    if ("refused" in access) return access.refused;
    try {
      const found = await access.graph.object(access.token, urn.data, AbortSignal.timeout(t.graph));
      if (!found) return fail(`Nothing is known about ${urn.data} in this workspace.`);
      return ok({ urn: found.urn, app: found.app, kind: found.kind, card: found.card, url: openUrl(found.urn), updated: found.time });
    } catch (err) {
      log({ event: "mcp.graph_unavailable", org: caller.org.id, op: "object", reason: reason(err) });
      return fail("The workspace graph is unavailable right now.");
    }
  }

  async function related(caller: Caller, token: string, args: Record<string, unknown>): Promise<ToolResult> {
    const urn = ObjectUrn.safeParse(args.urn);
    if (!urn.success) return fail("urn must look like urn:admetos:<app>:<kind>:<id>.");
    const limit = clampInt(args.limit, 1, 100, 25);
    // A cursor names its direction (`o.` or `i.`), so continuing one list needs nothing else.
    const cursor = typeof args.cursor === "string" ? /^([oi])\.(.+)$/.exec(args.cursor) : null;
    if (args.cursor !== undefined && !cursor) return fail("cursor must be one this tool returned.");
    const asked = args.direction === "outgoing" || args.direction === "incoming" ? args.direction : "both";
    const direction = cursor ? (cursor[1] === "o" ? "outgoing" : "incoming") : asked;
    const access = await graphAccess(caller, token);
    if ("refused" in access) return access.refused;
    try {
      const page = await access.graph.links(access.token, urn.data, { direction, limit, ...(cursor ? { after: cursor[2]! } : {}) }, AbortSignal.timeout(t.graph));
      const shape = (links: GraphLink[] | undefined) =>
        (links ?? []).map((l) => ({
          rel: l.rel,
          urn: l.urn,
          ...(l.object ? { card: l.object } : { ...(l.is ? { is: l.is } : {}), ...(l.title ? { title: l.title } : {}) }),
          url: openUrl(l.urn),
        }));
      const next = {
        ...(page.next?.outgoing ? { outgoing: `o.${page.next.outgoing}` } : {}),
        ...(page.next?.incoming ? { incoming: `i.${page.next.incoming}` } : {}),
      };
      return ok({
        urn: urn.data,
        url: openUrl(urn.data),
        ...(direction !== "incoming" ? { outgoing: shape(page.outgoing) } : {}),
        ...(direction !== "outgoing" ? { incoming: shape(page.incoming) } : {}),
        ...(Object.keys(next).length ? { next } : {}),
      });
    } catch (err) {
      log({ event: "mcp.graph_unavailable", org: caller.org.id, op: "related", reason: reason(err) });
      return fail("The workspace graph is unavailable right now.");
    }
  }

  function core(caller: Caller, token: string, name: string, args: Record<string, unknown>): Promise<ToolResult> {
    switch (name) {
      case "admetos_search":
        return search(caller, token, args);
      case "admetos_describe":
        return describe(caller, token, args);
      case "admetos_call":
        return call(caller, token, args);
      case "admetos_object":
        return object(caller, token, args);
      default:
        return related(caller, token, args);
    }
  }

  async function handleRpc(caller: Caller, token: string, msg: RpcMessage, mode: Mode): Promise<Response> {
    const id = msg.id;
    const reply = (body: { result?: unknown; error?: unknown }) => Response.json({ jsonrpc: "2.0", id, ...body });
    const params = msg.params && typeof msg.params === "object" ? (msg.params as Record<string, unknown>) : {};
    switch (msg.method) {
      case "initialize": {
        const asked = params.protocolVersion;
        const protocolVersion = (PROTOCOL_VERSIONS as readonly unknown[]).includes(asked) ? asked : PROTOCOL_VERSIONS[0];
        return reply({ result: { protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS } });
      }
      case "ping":
        return reply({ result: {} });
      case "tools/list": {
        if (mode === "core") return reply({ result: { tools: CORE_TOOLS } });
        const offset = params.cursor === undefined ? 0 : decodeOffset(params.cursor);
        if (offset === null) return reply({ error: { code: -32602, message: "Invalid cursor" } });
        const all = [...CORE_TOOLS, ...(await listAll(caller, token))];
        const page = all.slice(offset, offset + TOOLS_PAGE_SIZE);
        const nextCursor = offset + TOOLS_PAGE_SIZE < all.length ? encodeOffset(offset + TOOLS_PAGE_SIZE) : undefined;
        return reply({ result: { tools: page, ...(nextCursor ? { nextCursor } : {}) } });
      }
      case "tools/call": {
        const name = typeof params.name === "string" ? params.name : "";
        if (CORE_NAMES.has(name)) {
          const args = params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments) ? (params.arguments as Record<string, unknown>) : {};
          return reply({ result: await core(caller, token, name, args) });
        }
        return reply(await callTool(caller, token, params));
      }
      default:
        return reply({ error: { code: -32601, message: `Method not found: ${String(msg.method)}` } });
    }
  }

  async function handleMcp(req: Request, slug: string, mode: Mode): Promise<Response> {
    const path = mode === "all" ? `${slug}/${ALL_SEGMENT}` : slug;
    if (req.method !== "POST") return unauthenticated(req, () => new Response(null, { status: 405, headers: { allow: "POST" } }));
    const bearer = /^Bearer (\S+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
    if (!bearer) return unauthenticated(req, () => challenge(path, 401));
    let caller: Caller;
    try {
      caller = await deps.verify(bearer);
    } catch {
      return unauthenticated(req, () => challenge(path, 401, "invalid_token", "the token is not valid here"));
    }
    // From here every request is counted against the token's own principal and org.
    if (caller.org.slug !== slug) {
      return (await limited(caller, "list", null)) ?? challenge(path, 403, "invalid_token", "this address belongs to another organization");
    }

    let msg: unknown;
    try {
      msg = await req.json();
    } catch {
      return (await limited(caller, "list", null)) ?? Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
    }
    if (Array.isArray(msg) || !msg || typeof msg !== "object") {
      return (await limited(caller, "list", null)) ?? Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Send one JSON-RPC message" } }, { status: 400 });
    }
    const m = msg as RpcMessage;
    const refused = await limited(caller, m.method === "tools/call" ? "call" : "list", m.id);
    if (refused) return refused;
    // Notifications and responses get no answer.
    if (m.id === undefined || m.id === null || typeof m.method !== "string") return new Response(null, { status: 202 });
    return handleRpc(caller, bearer, m, mode);
  }

  /** `<slug>` or `<slug>/all`; anything else is not an address. */
  function address(segments: string[]): { slug: string; mode: Mode } | undefined {
    if (!Slug.safeParse(segments[0]).success) return undefined;
    if (segments.length === 1) return { slug: segments[0]!, mode: "core" };
    if (segments.length === 2 && segments[1] === ALL_SEGMENT) return { slug: segments[0]!, mode: "all" };
    return undefined;
  }

  async function route(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const prm = /^\/\.well-known\/oauth-protected-resource\/(.+)$/.exec(url.pathname);
    if (prm && req.method === "GET") {
      const at = address(prm[1]!.split("/"));
      return unauthenticated(req, () => (at ? protectedResourceMetadata(at.mode === "all" ? `${at.slug}/${ALL_SEGMENT}` : at.slug) : notFound()));
    }
    const at = address(url.pathname.split("/").filter(Boolean));
    if (at) return handleMcp(req, at.slug, at.mode);
    return unauthenticated(req, notFound);
  }

  return {
    // The same security headers as every platform Worker (@admetos/sdk/headers).
    async fetch(req: Request): Promise<Response> {
      return withSecurityHeaders(await route(req));
    },
  };
}

type Mode = "core" | "all";
type CallOutcome = { result?: unknown; error?: { code: number; message: string; data?: unknown } };
type ToolResult = { content: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };

/** The second path segment of the address that lists every federated tool. */
export const ALL_SEGMENT = "all";
/** Federated tools per `tools/list` page at `/<slug>/all`. */
export const TOOLS_PAGE_SIZE = 100;

const INSTRUCTIONS =
  "Admetos connects every product installed in this workspace. To act in one, find a tool with admetos_search (describe the intent in plain words), check its arguments with admetos_describe, then run it with admetos_call. Records in any product are named by URN (urn:admetos:<app>:<kind>:<id>): admetos_object shows one and the link to open it, admetos_related shows what it links to and what links to it.";

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const URN_PROPERTY = { type: "string", description: "A record's URN, urn:admetos:<app>:<kind>:<id>." };

export const CORE_TOOLS = [
  {
    name: "admetos_search",
    title: "Find a tool",
    description:
      "Search the tools of every product installed in this workspace by what you want to do, for example \"create a task\", \"find a contact by email\" or \"send a message\". Returns the best matches with their arguments (? marks optional). Pass app to look inside one product; with no query and no app, lists the installed products.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "What you want to do, in plain words." },
        app: { type: "string", description: "Only this product's tools, by id (the part of a tool name before the first _)." },
        limit: { type: "integer", minimum: 1, maximum: 25, description: "Most results to return. Default 8." },
      },
      additionalProperties: false,
    },
    annotations: { title: "Find a tool", ...READ_ONLY },
  },
  {
    name: "admetos_describe",
    title: "Describe a tool",
    description: "The full definition of one tool found with admetos_search: its description and the JSON Schema of its arguments.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", description: "The tool's name, <app>_<tool>." } },
      required: ["name"],
      additionalProperties: false,
    },
    annotations: { title: "Describe a tool", ...READ_ONLY },
  },
  {
    name: "admetos_call",
    title: "Run a tool",
    description: "Run any tool found with admetos_search, in the product that owns it, as you. Returns that tool's own result.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "The tool's name, <app>_<tool>." },
        arguments: { type: "object", description: "The tool's arguments, as admetos_describe shows them.", additionalProperties: true },
      },
      required: ["name"],
      additionalProperties: false,
    },
    annotations: { title: "Run a tool", openWorldHint: true },
  },
  {
    name: "admetos_object",
    title: "Open a record",
    description: "What any product in this workspace last said about a record: its kind, title and state, and the link that opens it.",
    inputSchema: { type: "object", properties: { urn: URN_PROPERTY }, required: ["urn"], additionalProperties: false },
    annotations: { title: "Open a record", ...READ_ONLY },
  },
  {
    name: "admetos_related",
    title: "Related records",
    description:
      "What a record links to (outgoing) and what links to it (incoming), across every product in this workspace, each with its card and link. Relations: from, about, part_of, blocks, mentions, result_of, same_as.",
    inputSchema: {
      type: "object",
      properties: {
        urn: URN_PROPERTY,
        direction: { type: "string", enum: ["both", "outgoing", "incoming"], description: "Default both." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Most links per direction. Default 25." },
        cursor: { type: "string", description: "A next cursor from an earlier answer, to continue that list." },
      },
      required: ["urn"],
      additionalProperties: false,
    },
    annotations: { title: "Related records", ...READ_ONLY },
  },
] as const satisfies readonly Tool[];
const CORE_NAMES = new Set<string>(CORE_TOOLS.map((c) => c.name));

function ok(data: Record<string, unknown>): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data };
}

function fail(message: string): ToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  return typeof v === "number" && Number.isInteger(v) ? Math.min(max, Math.max(min, v)) : fallback;
}

function encodeOffset(n: number): string {
  return btoa(`o${n}`).replace(/=+$/, "");
}

function decodeOffset(cursor: unknown): number | null {
  if (typeof cursor !== "string" || cursor.length > 32) return null;
  try {
    const m = /^o(\d{1,7})$/.exec(atob(cursor + "=".repeat((4 - (cursor.length % 4)) % 4)));
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

function unavailable(app: CatalogApp): { result: ToolResult } {
  return { result: { isError: true, content: [{ type: "text", text: `${app.name} is unavailable right now.` }] } };
}

function permitted(tool: unknown, held: Set<string>): tool is Tool {
  if (!tool || typeof tool !== "object") return false;
  const name = (tool as { name?: unknown }).name;
  if (typeof name !== "string" || !TOOL_NAME.test(name)) return false;
  const meta = (tool as { _meta?: unknown })._meta;
  const needs = meta && typeof meta === "object" ? (meta as Record<string, unknown>)[MCP_TOOL_SCOPES_META] : undefined;
  if (needs === undefined) return true;
  return Array.isArray(needs) && needs.every((s) => typeof s === "string" && held.has(s));
}

function reason(err: unknown): string {
  if (err instanceof DownstreamError || err instanceof RpcError) return err.message;
  if (err instanceof Error) return err.name === "TimeoutError" || err.name === "AbortError" ? "timed out" : err.message;
  return String(err);
}

/** The `act` chain of a token as hops, outermost first. */
function actHops(act: ActClaim | undefined): DelegationHop[] {
  const hops: DelegationHop[] = [];
  for (let a = act; a && hops.length < 8; a = a.act) {
    const agent = agentIdFromSubject(a.sub);
    hops.push(agent ? { kind: "agent", id: agent } : { kind: "person", id: a.sub });
  }
  return hops;
}

/** A JSON-RPC id to echo: a string or number the client sent, otherwise null. */
function rpcId(id: unknown): string | number | null {
  return typeof id === "string" || typeof id === "number" ? id : null;
}

function notFound(): Response {
  return Response.json({ error: "not_found" }, { status: 404 });
}
