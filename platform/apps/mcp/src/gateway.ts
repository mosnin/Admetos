import { decodeJwt, type JWTVerifyGetKey } from "jose";
import {
  CLIENT_TOOL_NAME,
  CatalogSelection,
  MCP_CATALOG_META,
  MCP_QUALIFIED_META,
  QUALIFIED_CALL_PREFIX,
  QualifiedCallV1,
  MCP_TOOL_ERROR_META,
  toolErrorDetails,
  MCP_CORS_EXPOSED_HEADERS,
  MCP_CORS_REQUEST_HEADERS,
  MCP_PROTOCOL_VERSIONS,
  isMcpAccessKey,
  acceptableOrigin,
  ApprovalHandle,
  ApprovalObservation,
  MCP_APPROVAL_META,
  parseUrn,
  RecordHold,
  recordHoldBinding,
  COMPENSATION_META,
  JOURNAL_META,
  changedFields,
  observedValue,
  writtenFields,
  missingWrittenField,
  ETAG_META,
  IF_MATCH_META,
  strongEtag,
  type PolicyContext,
  compensationFor,
  type BuiltToolCall,
  buildCompensatingCall,
  HELD_CALL_TTL_SECONDS,
  MANDATE_META,
  IDEMPOTENCY_META,
  MandateId,
  toolOutput,
  INDETERMINATE_META,
  type IndeterminateCall,
  type PolicyEffect,
  MAX_HELD_ARGUMENTS_BYTES,
  MAX_HELD_RESULT_BYTES,
  approvalSatisfied,
  approvalRefused,
  canonicalJson,
  requesterIds,
  type ApprovalObligation,
  type ApprovalState,
  type ApprovalOutcome,
  MCP_AUDIENCE,
  MCP_CLIENT_SCOPES,
  MCP_TOOL_SCOPES_META,
  MemberRole,
  ObjectUrn,
  returnsCredential,
  scrubJson,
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
  RECEIPT_ID_HEADER,
  ReceiptId,
  TaintLabel,
  UNTRUSTED_INPUT_META,
  UNTRUSTED_OUTPUT_META,
} from "@admetos/contracts";
import { AdmetosError, parseWireJson, readUtf8 } from "@admetos/sdk/http";
import { TokenRequestError, admetosVerifier, verifyAgentToken } from "@admetos/sdk/auth";
import type { McpToolsMethod, mcp20260728 } from "@admetos/sdk/mcp";
import { withSecurityHeaders } from "@admetos/sdk/headers";
import { memoryLimiter, tierFor, type RateDecision, type RateLimiter } from "@admetos/sdk/ratelimit";
import { guardedFetch, workersConnect, type PinnedFetch, type Resolver } from "@admetos/sdk/ssrf";
import { DownstreamError, RpcError, openSession, type DownstreamSession } from "./downstream.js";
import { DIRECTORY_LIMITS, boundedCache, listingCache, loadDirectory, observePage, type AppListing, type MeasuredListing } from "./catalog.js";
import { carriesBearer, productReply } from "./privacy.js";
import { rank, summary, type IndexedTool } from "./search.js";
import { DEFAULT_GATEWAY_LIMITS, addressBucket, type GatewayLimitClass, type GatewayLimits } from "./limits.js";
import { PolicyUnavailable, argumentsHash, decisionCache, toolAction, type PolicyDecisionPoint } from "./policy.js";
import type { ApprovalAuthority } from "./govern.js";
import { scheduleReport, type HeldCall, type PendingReport, type Waitpoints } from "./waitpoint.js";
import { compensatedEvent, type CallEvents } from "./bus.js";
import { JOURNAL_ID, JOURNAL_RETENTION_DAYS, MAX_JOURNAL_CALL_BYTES, type Journal, type JournalEntry, type ManualReason } from "./journal.js";
import { callFacts, type AutonomyMeters, type MeteredCall } from "./autonomy.js";
import type { DecisionLog } from "./decisions.js";
import { currentTrace, setSpanAttributes, startTrace } from "@admetos/sdk/trace";
import { memoryTaintLabels, taintKey, type TaintLabels } from "./taint.js";
import { BRIEF_DEPTH, BRIEF_NODES, assembleBrief, type GraphNeighbourhood, type GraphNodeView } from "./brief.js";
import { FITNESS_LIST_DEFAULT, FITNESS_LIST_MAX, fitnessRow, type FitnessEntryView } from "./fitness.js";

/** The shape of an idempotency key a caller may pass on (the wallet's `IdempotencyKey`, which an effect key fits). */
const IDEMPOTENCY_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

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
 * and forwarded only on allow. No answer is a refusal. A call that needs
 * approval is held (ADR 0026): its exact arguments wait behind a handle while
 * Govern collects the approvals, and run once, re-checked, when the caller
 * follows the handle with `admetos_approval` after they are given.
 */

export const PROTOCOL_VERSIONS = MCP_PROTOCOL_VERSIONS;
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
  /** Accounts binds the installation and the precise grant it listed. */
  catalogBinding: string;
  installationBinding: string;
  /** What the installed manifest declares each tool does (ADR 0025). A tool not listed is undeclared. */
  tools?: ToolPolicyDeclaration[];
}

/** Accounts, as the gateway uses it. Every call presents the caller's token to its issuer only. */
export interface Accounts {
  /** Request one app when known. Check the workspace even when the issuer returns a full catalog. */
  catalog(callerToken: string, signal: AbortSignal, only: string | undefined, expected: Pick<OrgClaim, "id" | "slug">): Promise<CatalogApp[]>;
  exchange(callerToken: string, appId: string, signal: AbortSignal, entry: CatalogApp): Promise<{ access_token: string; scope: string; expires_in?: number }>;
  /** A read-only token for the caller's org's shared graph at the event bus. Refused when the caller lacks `events:read`. */
  graphToken(callerToken: string, signal: AbortSignal): Promise<{ access_token: string }>;
  /**
   * A gateway token for a person's MCP access key (ADR 0059), asked on every
   * request that presents one. Without it, keys are refused.
   */
  accessKeyToken?(key: string, signal: AbortSignal): Promise<{ access_token: string }>;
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
  /** The node a record belongs to, with its recent events and open claims (`GET /v1/graph/nodes/:urn`, ADR 0067). Without it `admetos_brief` is unavailable. */
  node?(token: string, urn: string, signal: AbortSignal): Promise<GraphNodeView | null>;
  /** The nodes within `depth` links (`GET /v1/graph/neighbours`, ADR 0067). */
  neighbours?(token: string, urn: string, q: { depth: number; limit: number }, signal: AbortSignal): Promise<GraphNeighbourhood>;
  /** The fitness ledger (ADR 0068): one agent's entry (`GET /v1/fitness/agents/:urn`, null when it is not an agent) or the ranked list. Without it `admetos_fitness` is unavailable. */
  fitness?(token: string, q: { urn?: string; days: number; limit: number }, signal: AbortSignal): Promise<FitnessEntryView | { agents: FitnessEntryView[]; truncated: boolean } | null>;
}

export interface GatewayDeps {
  /** Opt in for every workspace at this origin. The default is ADR 0058. */
  mcp?: typeof mcp20260728;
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
   * Every address an app's MCP host resolves to, asked again on every call
   * (ADR 0028): a host that resolves to a private, loopback, link-local or
   * metadata address at call time is refused, whatever it resolved to when
   * the app was registered. The Worker uses DNS over HTTPS.
   */
  resolve: Resolver;
  /** Connects to the address just checked. Defaults to `workersConnect(fetch)`, which cannot pin (ADR 0028). */
  connect?: PinnedFetch;
  /**
   * The policy decision point every federated call is put to before it is
   * forwarded (ADR 0025). Without one, every call is refused.
   */
  policy?: PolicyDecisionPoint;
  /**
   * Where held calls wait (ADR 0026), and Govern's approvals. Without both, a
   * call that needs approval is refused with what it would take, as before.
   */
  waitpoints?: Waitpoints;
  approvals?: ApprovalAuthority;
  /**
   * The action journal (ADR 0032): every call let through whose tool says how
   * it is taken back, with the inverse built, for `admetos_undo`. Without it
   * nothing is journaled and undo answers that it is unavailable.
   */
  journal?: Journal;
  /**
   * The bus, for the gateway's own `call.compensated` (ADR 0032 decision 7).
   * Without it nothing is published; the journal still records each undo.
   */
  events?: CallEvents;
  /** A new `apr_` handle. Defaults to 130 random bits. */
  newHandle?: () => string;
  /** How long a held call waits for approval. Defaults to `HELD_CALL_TTL_SECONDS` (24 hours). */
  heldCallTtlSeconds?: number;
  /** Deadlines in ms. */
  timeouts?: { accounts?: number; list?: number; call?: number; graph?: number; policy?: number; approvals?: number };
  /** How long a tool list is reused, per org, caller, app and scopes. Tool results are never cached. */
  listCacheMs?: number;
  /**
   * How long an open session with an app, and the downstream token it was
   * opened with, is reused for the same caller token (ADR 0049). Never longer
   * than the downstream token lives. 0 opens one per call. Defaults to
   * `SESSION_CACHE_MS`.
   */
  sessionCacheMs?: number;
  now?: () => number;
  log?: (entry: Record<string, unknown>) => void;
  /**
   * Rate limits (ADR 0023). Defaults to one process's counters, which is right
   * for tests and local runs only; the Worker passes the Durable Object adapter.
   */
  limiter?: RateLimiter;
  /** The caps, with per-org overrides. Defaults to `DEFAULT_GATEWAY_LIMITS`. */
  limits?: GatewayLimits;
  /**
   * Taint labels (ADR 0040). Defaults to one process's labels, which is right
   * for tests and local runs only; the Worker passes the Durable Object adapter.
   */
  taint?: TaintLabels;
  /**
   * The autonomy meters (autonomy.ts): agents' calls, the decisions they get,
   * and what they reach, counted in memory and flushed in batches. They only
   * observe. Without them nothing is counted.
   */
  meters?: AutonomyMeters;
  /**
   * The decision log (decisions.ts): every call the decision point did not
   * simply allow, for the console's approvals and decision detail. Observes
   * only; without it nothing is logged.
   */
  decisions?: DecisionLog;
}

/** How long a downstream session is reused by default (ADR 0049): the tool list's own window. */
export const SESSION_CACHE_MS = 30_000;
/** A downstream token is not reused in its last this many ms, so it never expires on the wire. */
const SESSION_EXPIRY_MARGIN_MS = 30_000;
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

/** Raised only while the issuer is deciding access, before a product dispatch. */
class DirectoryFailure extends Error {
  constructor(readonly revoked: boolean) { super("Directory check failed"); }
}

interface RpcMessage {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

type Tool = Record<string, unknown> & { name: string };

export function createGateway(deps: GatewayDeps) {
  const profile = deps.mcp;
  const origin = new URL(deps.origin).origin;
  const now = deps.now ?? Date.now;
  const rawLog = deps.log ?? ((entry) => console.log(JSON.stringify(entry)));
  // Every line the gateway logs is scrubbed of credential shapes (ADR 0075): a reason can quote an app's answer.
  const log: (entry: Record<string, unknown>) => void = (entry) => rawLog(scrubJson(entry).value);
  const t = { accounts: 5000, list: 8000, call: 30000, graph: 5000, policy: 1500, approvals: 3000, ...deps.timeouts };
  const newHandle = deps.newHandle ?? randomHandle;
  const heldTtlMs = (deps.heldCallTtlSeconds ?? HELD_CALL_TTL_SECONDS) * 1000;
  const listCacheMs = deps.listCacheMs ?? 30_000;
  const lists = listingCache();
  const sessionCacheMs = deps.sessionCacheMs ?? SESSION_CACHE_MS;
  // `secret`: the downstream token the session speaks with, kept beside it so an answer that echoes it is scrubbed (ADR 0075).
  const sessions = boundedCache<{ session: DownstreamSession; scope: string; secret: string }>(
    value => value.session.retainedBytes + new TextEncoder().encode(value.scope + value.secret).length,
  );
  const limiter = deps.limiter ?? memoryLimiter({ now });
  const decisions = decisionCache({ now });
  const taint = deps.taint ?? memoryTaintLabels({ now });
  const limits = deps.limits ?? DEFAULT_GATEWAY_LIMITS;
  // The one way the gateway reaches an app: checked, resolved and refused-if-private on every call, never redirected.
  const downstreamFetch = guardedFetch(deps.resolve, deps.connect ?? workersConnect(deps.fetch));

  function tooMany(id: unknown, retryAfterSeconds: number, modern = false): Response {
    return Response.json(
      {
        jsonrpc: "2.0",
        id: modern ? perRequestId(id) : rpcId(id),
        error: { code: modern ? profile!.policyCode(RATE_LIMITED) : RATE_LIMITED, message: `Too many requests. Retry after ${retryAfterSeconds} seconds.`, data: { retryAfter: retryAfterSeconds } },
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
        { jsonrpc: "2.0", id: profile?.modernHeaders(req.headers) ? undefined : null, error: { code: -32603, message: "Try again shortly." } },
        { status: 503, headers: { "retry-after": String(LIMITER_DOWN_RETRY_SECONDS), "cache-control": "no-store" } },
      );
    }
    if (d.ok) return respond();
    log({ event: "mcp.rate_limited", class: "unauthenticated", limit: "address", retryAfter: d.retryAfterSeconds });
    return tooMany(null, d.retryAfterSeconds, profile?.modernHeaders(req.headers));
  }

  /**
   * One request from a verified caller, counted per principal and per org in
   * its class. A refusal is the 429 to answer with. Fails open: these caps
   * guard throughput, not credentials, so a limiter that cannot answer is
   * logged and the request goes on.
   */
  async function limited(caller: Caller, cls: GatewayLimitClass, id: unknown, modern = false): Promise<Response | undefined> {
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
    return tooMany(id, d.retryAfterSeconds, modern);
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

  async function catalog(caller: Caller, token: string, only?: string): Promise<CatalogApp[]> {
    if (only !== undefined && !Slug.safeParse(only).success) return [];
    try {
      const apps = await deps.accounts.catalog(token, AbortSignal.timeout(t.accounts), only, caller.org);
      return only === undefined ? apps : apps.filter((a) => a.id === only);
    } catch (error) {
      // The issuer's HTTP status, never a product's error code or body.
      throw new DirectoryFailure(error instanceof TokenRequestError && error.code === "invalid_token");
    }
  }

  /** The app's tools this caller may use, filtered by the downstream token's scopes. Cached briefly. */
  async function appTools(caller: Caller, token: string, app: CatalogApp): Promise<Tool[]> {
    return (await appListing(caller, token, app)).tools;
  }

  async function readListing(session: DownstreamSession, scope: string, signal: AbortSignal, secrets: string[]): Promise<MeasuredListing> {
    const held = new Set(scope.split(/\s+/).filter(Boolean));
    const tools: Tool[] = [], ends: number[] = [];
    const names = new Set<string>(), cursors = new Set<string>();
    let bytes = 0, entries = 0, cursor: string | undefined;
    for (let page = 0; page < MAX_TOOL_PAGES; page++) {
      const result = await session.request("tools/list", cursor ? { cursor } : {}, undefined, signal) as { tools?: unknown; nextCursor?: unknown };
      if (!Array.isArray(result?.tools) || productReply(result, secrets).count) throw new DownstreamError("invalid listing");
      bytes += new TextEncoder().encode(JSON.stringify(result)).length;
      entries += result.tools.length;
      if (bytes > DIRECTORY_LIMITS.productBytes || entries > DIRECTORY_LIMITS.perProduct) throw new DownstreamError("listing too large");
      for (const tool of result.tools) {
        if (!permitted(tool, held)) continue;
        if (names.has(tool.name)) throw new DownstreamError("ambiguous listing");
        names.add(tool.name);
        tools.push(tool);
      }
      ends.push(tools.length);
      if (result.nextCursor === undefined) return { tools, ends, complete: true, bytes };
      if (typeof result.nextCursor !== "string" || !result.nextCursor || result.nextCursor.length > 4096 ||
          cursors.has(result.nextCursor)) throw new DownstreamError("invalid cursor");
      cursor = result.nextCursor;
      cursors.add(cursor);
    }
    throw new DownstreamError("incomplete listing");
  }

  async function appListing(caller: Caller, token: string, app: CatalogApp, signal = AbortSignal.timeout(t.list)): Promise<MeasuredListing> {
    // Different membership and delegation contexts can expose different listings.
    const key = JSON.stringify([policyPrincipal(caller), caller.org.membershipVersion, app.id, app.mcp, app.catalogBinding, [...app.scopes].sort()]);
    const hit = lists.get(key, now());
    if (hit) return hit;
    const opened = await downstreamSession(token, app, signal);
    let listing: MeasuredListing;
    try {
      listing = await readListing(opened.session, opened.scope, signal, [opened.secret, token]);
    } catch (err) {
      // A reused session the app forgot: refused before anything ran, so listed again on a fresh one (ADR 0049).
      if (!(opened.reused && err instanceof DownstreamError && (err.status === 404 || err.status === 401))) {
        await forgetSession(token, app);
        throw err;
      }
      const fresh = await downstreamSession(token, app, signal, true);
      listing = await readListing(fresh.session, fresh.scope, signal, [fresh.secret, token]);
    }
    if (listCacheMs > 0) lists.set(key, now() + listCacheMs, listing);
    return listing;
  }

  /**
   * An open session with `app` as this caller (ADR 0049): reused while its
   * downstream token is good and for at most `sessionCacheMs`, keyed by a hash
   * of the caller's own token, so it is never shared between callers, scopes
   * or token lifetimes. `fresh` drops any held session first. `reused` says
   * whether the session was already open, so a caller knows a refusal may be
   * the app forgetting it.
   */
  /**
   * Open a session with `app`. An app's JSON-RPC refusal during `initialize`
   * is forwarded to the caller and logged, so it is scrubbed of the tokens the
   * gateway holds for this call before it leaves here (ADR 0075), exactly as a
   * tool's own answer is.
   */
  async function openScrubbed(app: CatalogApp, secret: string, token: string, signal: AbortSignal, expires: number): Promise<DownstreamSession> {
    try {
      return await openSession(downstreamFetch, app.mcp, secret, signal, () => now() < expires);
    } catch (err) {
      if (!(err instanceof RpcError)) throw err;
      const { message, data } = productReply({ message: err.message, data: err.data }, [secret, token]).value;
      throw new RpcError(err.code, message, data);
    }
  }

  async function downstreamSession(token: string, app: CatalogApp, signal: AbortSignal, fresh = false): Promise<{ session: DownstreamSession; scope: string; reused: boolean; secret: string }> {
    const key = sessionCacheMs > 0 ? await sessionKey(token, app) : "";
    if (key) {
      const hit = sessions.get(key, now());
      if (hit && !fresh) return { session: hit.session, scope: hit.scope, reused: true, secret: hit.secret };
      sessions.delete(key);
    }
    const started = now();
    const downstream = await deps.accounts.exchange(token, app.id, signal, app);
    const expires = downstream.expires_in === undefined ? Infinity : started + downstream.expires_in * 1000;
    const session = await openScrubbed(app, downstream.access_token, token, signal, expires);
    if (key) {
      const keepUntil = Math.min(started + sessionCacheMs, expires - SESSION_EXPIRY_MARGIN_MS);
      if (keepUntil > now()) {
        sessions.set(key, keepUntil, { session, scope: downstream.scope, secret: downstream.access_token });
      }
    }
    return { session, scope: downstream.scope, reused: false, secret: downstream.access_token };
  }

  async function sessionKey(token: string, app: CatalogApp): Promise<string> {
    // Accounts can narrow an installation while the caller token is still valid.
    return JSON.stringify([await tokenDigest(token), app.id, app.mcp, app.catalogBinding, [...app.scopes].sort()]);
  }

  async function forgetSession(token: string, app: CatalogApp): Promise<void> {
    if (sessionCacheMs > 0) sessions.delete(await sessionKey(token, app));
  }

  /** Every federated tool the caller may use, and the apps that could not be listed. */
  async function federated(caller: Caller, token: string, only?: string): Promise<{ tools: IndexedTool[]; unavailable: string[] } | undefined> {
    const apps = await catalog(caller, token, only);
    const pages = await loadDirectory(apps, AbortSignal.timeout(2 * t.list), async (app, deadline) => {
      try {
        const signal = AbortSignal.any([deadline, AbortSignal.timeout(t.list)]);
        return await appListing(caller, token, app, signal);
      } catch (err) {
        log({ event: "mcp.app_unavailable", org: caller.org.id, app: app.id, op: "tools/list", reason: reason(err) });
        return undefined;
      }
    });
    if (!pages) return;
    const tools: IndexedTool[] = [], unavailable: string[] = [];
    for (const [i, app] of apps.entries()) {
      const page = pages[i];
      if (!page) { unavailable.push(app.name); continue; }
      for (const tool of page.tools) tools.push({ name: federatedToolName(app.id, tool.name), app: { id: app.id, name: app.name }, tool });
    }
    return { tools, unavailable };
  }

  /** Every federated tool, in a stable order, as `tools/list` shows it at `/<slug>/all`. */
  async function listAll(caller: Caller, token: string): Promise<Tool[] | undefined> {
    const directory = await federated(caller, token);
    if (!directory) return;
    const { tools } = directory;
    // A name a client cannot take would break the whole list in Claude or ChatGPT (ADR 0058): leave it out here;
    // admetos_search still finds it and admetos_call still runs it.
    const fit = tools.filter((t) => CLIENT_TOOL_NAME.test(t.name));
    if (fit.length < tools.length) log({ event: "mcp.tool_name_unlisted", org: caller.org.id, tools: tools.filter((t) => !CLIENT_TOOL_NAME.test(t.name)).map((t) => t.name).slice(0, 20) });
    return fit.map((t) => ({ ...t.tool, name: t.name }));
  }

  async function callTool(caller: Caller, token: string, params: Record<string, unknown>, modern = false): Promise<CallOutcome> {
    const name = typeof params.name === "string" ? params.name : "";
    const split = splitFederatedToolName(name);
    const unknown = { error: { code: -32602, message: `Unknown tool: ${name}` } };
    if (!split) return unknown;
    const app = (await catalog(caller, token, split.appId))[0];
    if (!app) return unknown;
    setSpanAttributes({ "admetos.app": app.id });
    // Only a tool the caller would see listed may be called.
    let tools: Tool[];
    try {
      tools = await appTools(caller, token, app);
    } catch (err) {
      log({ event: "mcp.app_unavailable", org: caller.org.id, app: app.id, op: "tools/list", reason: reason(err) });
      return unavailable(app, true);
    }
    const selected = tools.find((tool) => tool.name === split.tool);
    if (!selected || (modern && !profile!.supports(selected.inputSchema))) return unknown;
    const args = params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments) ? (params.arguments as Record<string, unknown>) : {};
    // A mandate the agent names (ADR 0040): passed on as a claim, which Govern checks against the grant.
    const meta = params._meta && typeof params._meta === "object" ? (params._meta as Record<string, unknown>) : {};
    let mandate: string | undefined;
    if (meta[MANDATE_META] !== undefined) {
      const parsed = MandateId.safeParse(meta[MANDATE_META]);
      if (!parsed.success) return { error: { code: -32602, message: `${MANDATE_META} must be a mandate id (mnd_…).` } };
      mandate = parsed.data;
    }
    // An idempotency key the caller names (ADR 0054): passed on to the app as it came, so an app can tell a repeat.
    const idem = meta[IDEMPOTENCY_META];
    if (idem !== undefined && (typeof idem !== "string" || !IDEMPOTENCY_KEY.test(idem))) {
      return { error: { code: -32602, message: `${IDEMPOTENCY_META} must be 1 to 200 of A-Z a-z 0-9 . _ : -` } };
    }
    // Untrusted input the caller says it already holds (ADR 0071): recorded as the gateway's own label before
    // the check, so policy sees it. It can only add a label; one dated in the future counts from now.
    if (meta[UNTRUSTED_INPUT_META] !== undefined) {
      const parsed = TaintLabel.safeParse(meta[UNTRUSTED_INPUT_META]);
      if (!parsed.success) return { error: { code: -32602, message: `${UNTRUSTED_INPUT_META} must be a taint label {since, app, tool}.` } };
      const since = Math.min(Date.parse(parsed.data.since), now());
      try {
        await taint.mark(taintKey(policyPrincipal(caller)), { ...parsed.data, since: new Date(since).toISOString() });
      } catch (err) {
        log({ event: "mcp.taint_unrecorded", org: caller.org.id, app: parsed.data.app, tool: parsed.data.tool, principal: caller.kind, reason: reason(err) });
        return { error: { code: POLICY_UNAVAILABLE, message: "Refused: the policy check could not be made. Nothing was run; try again shortly.", data: { reasons: [{ code: "policy.unavailable" }] } } };
      }
    }
    // Nothing is forwarded until the decision point allows it (ADR 0025).
    const served = new Set(tools.map((tool) => tool.name));
    const gate = await checkPolicy(caller, app, selected, args, (name) => served.has(name), mandate, undefined, idem);
    const outcome = "allowed" in gate
      ? await forward(token, caller, app, split.tool, args, gate.allowed, idem, (name) => served.has(name))
      : gate;
    // Only the public server can report a failed version check or an authorization
    // refusal. Preserve a downstream error as data even for a trusted application.
    if (modern && "allowed" in gate && outcome.error) return { error: profile!.applicationError(outcome.error) };
    return forToolSchema(selected, outcome);
  }

  /**
   * An app's answer on its way to the caller, scrubbed (ADR 0075): the
   * downstream token the gateway called it with and the caller's own token
   * (`known`, the only secrets the gateway holds), then credential shapes. A
   * declared credential may be returned only on success and only with
   * service credentials removed. A change is counted on the span and logged,
   * never with what it replaced.
   */
  function scrubbed(caller: Caller, app: CatalogApp, tool: string, outcome: CallOutcome, known: (string | undefined)[]): CallOutcome {
    const issued = returnsCredential(declaration(app, tool)) && outcome.result !== undefined &&
      (outcome.result as ToolResult | null)?.isError !== true;
    const r = productReply(outcome, known, issued);
    if (r.count) {
      setSpanAttributes({ "admetos.scrubbed": r.count });
      log({ event: "mcp.result_scrubbed", org: caller.org.id, app: app.id, tool, principal: caller.kind, count: r.count });
    }
    return r.value;
  }

  /**
   * The receipt header on a call the decision point let through (ADR 0025,
   * `RECEIPT_ID_HEADER`): a reference the app may record, never a credential.
   * A receipt id of any other shape is not sent.
   */
  function receiptHeaders(receipt: { id: string } | undefined): Record<string, string> | undefined {
    return receipt && ReceiptId.safeParse(receipt.id).success ? { [RECEIPT_ID_HEADER]: receipt.id } : undefined;
  }

  /**
   * Send one call to the app that owns it, as the caller. A call that left and
   * got no usable answer is indeterminate unless it was a read (ADR 0038): it
   * may have run, so the caller is told not to repeat it rather than that the
   * app is unavailable.
   */
  async function forward(
    token: string,
    caller: Caller,
    app: CatalogApp,
    tool: string,
    args: Record<string, unknown>,
    receipt?: { id: string },
    idempotencyKey?: string,
    served?: (tool: string) => boolean,
    /** A read the gateway makes for itself (undo's observe): never journaled, and its answer never reaches the caller, so it labels no one. */
    quiet = false,
    /** The gateway's own `_meta` on the call, beside the idempotency key: undo's conditional write (`IF_MATCH_META`). */
    meta: Record<string, unknown> = {},
  ): Promise<CallOutcome> {
    const signal = AbortSignal.timeout(t.call);
    const open = async (fresh: boolean) => downstreamSession(token, app, signal, fresh);
    let opened: Awaited<ReturnType<typeof open>>;
    try {
      opened = await open(false);
    } catch (err) {
      if (err instanceof RpcError) {
        if (quiet) return { error: { code: err.code, message: err.message } };
        const f = await appFailure(caller, app, tool, err, [token]);
        return f.withheld ?? f.outcome;
      }
      log({ event: "mcp.app_unavailable", org: caller.org.id, app: app.id, op: "tools/call", reason: reason(err) });
      return unavailable(app, true);
    }
    const callMeta = { ...meta, ...(idempotencyKey ? { [IDEMPOTENCY_META]: idempotencyKey } : {}) };
    const send = (session: DownstreamSession) => session.request("tools/call", { name: tool, arguments: args, ...(Object.keys(callMeta).length ? { _meta: callMeta } : {}) }, receiptHeaders(receipt), signal);
    try {
      let result: unknown;
      try {
        result = await send(opened.session);
      } catch (err) {
        // A reused session the app no longer knows, or whose token it no longer takes, was refused before
        // anything ran (a 404 or 401 is never `maybeDelivered`): open a fresh one and send it once more.
        if (!(opened.reused && err instanceof DownstreamError && !err.maybeDelivered && (err.status === 404 || err.status === 401))) throw err;
        try {
          opened = await open(true);
        } catch (reopen) {
          if (reopen instanceof RpcError) {
            if (quiet) return { error: { code: reopen.code, message: reopen.message } };
            const f = await appFailure(caller, app, tool, reopen, [token]);
            return f.withheld ?? f.outcome;
          }
          log({ event: "mcp.app_unavailable", org: caller.org.id, app: app.id, op: "tools/call", reason: reason(reopen) });
          return unavailable(app, true);
        }
        result = await send(opened.session);
      }
      if (quiet) return { result };
      const safe = scrubbed(caller, app, tool, { result }, [opened.secret, token]);
      result = await compensated(caller, app, tool, args, safe.result, served ?? (await servedTo(caller, token, app)), receipt?.id, result !== safe.result);
      const since = new Date(now()).toISOString();
      return (await labelled(caller, app, tool, since)) ?? marked(app, tool, { result }, since);
    } catch (err) {
      if (err instanceof RpcError && quiet) return { error: { code: err.code, message: err.message } };
      if (err instanceof RpcError) {
        const f = await appFailure(caller, app, tool, err, [opened.secret, token]);
        return f.withheld ?? f.outcome;
      }
      // A session that failed at the transport is not offered to the next call.
      await forgetSession(token, app);
      const maybeDelivered = !(err instanceof DownstreamError) || err.maybeDelivered;
      // An undeclared tool counts as destructive, as everywhere else in the gateway.
      const effect = declaration(app, tool)?.effect ?? "destructive";
      if (!maybeDelivered || effect === "read") {
        log({ event: "mcp.app_unavailable", org: caller.org.id, app: app.id, op: "tools/call", reason: reason(err) });
        return unavailable(app, !maybeDelivered);
      }
      const traceId = currentTrace()?.traceId ?? startTrace().traceId;
      const hash = await argumentsHash(args);
      log({ event: "mcp.call_indeterminate", org: caller.org.id, app: app.id, tool, effect, principal: caller.kind, argumentsHash: hash, traceId, hasOperationKey: !!idempotencyKey, reason: reason(err) });
      return { result: indeterminate(app, tool, effect, hash, traceId) };
    }
  }

  /**
   * After an app answers a call whose tool declares how it is taken back (ADR
   * 0032): the compensating call, built from this call's arguments and result
   * (its `structuredContent`), rides on the result under `COMPENSATION_META`,
   * so what takes the call back is fixed when the call is made, while the
   * result still exists. It is `"manual"` (a person must take it back) when
   * the tool says so, when a pointer names nothing, when the app does not
   * serve the inverse to this caller (the inverse runs as the caller and no
   * one else), or when it is too large to keep. Then the call is journaled and
   * the entry named under `JOURNAL_META`, for `admetos_undo`. The keys are the
   * gateway's alone; an app's own are removed.
   */
  async function compensated(
    caller: Caller,
    app: CatalogApp,
    tool: string,
    args: Record<string, unknown>,
    result: unknown,
    served: (tool: string) => boolean,
    receiptId?: string,
    redacted = false,
  ): Promise<unknown> {
    if (!result || typeof result !== "object" || Array.isArray(result)) return result;
    const r = result as { isError?: unknown; structuredContent?: unknown; _meta?: unknown };
    const meta = r._meta && typeof r._meta === "object" && !Array.isArray(r._meta) ? { ...(r._meta as Record<string, unknown>) } : {};
    delete meta[COMPENSATION_META];
    delete meta[JOURNAL_META];
    const d = declaration(app, tool);
    const template = d?.compensation;
    if (r.isError !== true && d && d.effect !== "read" && template !== undefined && template !== "none") {
      let compensation: JournalEntry["compensation"];
      // An inverse must never save or replay a credential or use a
      // placeholder in place of the original field.
      if (template === "manual" || returnsCredential(d) || redacted || productReply(args, []).count) compensation = { manual: "declared_manual" };
      else if (compensationFor(d, served) !== "inverse") compensation = { manual: "not_served" };
      else {
        const built = buildCompensatingCall(template, { arguments: args, result: r.structuredContent });
        if (!built.ok) {
          compensation = { manual: "unresolved", pointer: built.unresolved };
          // The pointer, never a value: the inverse's arguments stay with the caller.
          log({ event: "mcp.compensation_unresolved", org: caller.org.id, app: app.id, tool, inverse: template.tool, pointer: built.unresolved });
        } else compensation = { call: built.call };
      }
      // How the record is read back before the inverse runs (ADR 0032 decision 5): built now, while the result exists.
      let observe: JournalEntry["observe"];
      // No way to read the record back means no way to see whether someone changed it since: a person takes it back.
      if ("call" in compensation && !d.observe) compensation = { manual: "unchecked" };
      if ("call" in compensation && d.observe) {
        const call = { arguments: args, result: r.structuredContent };
        const reader = buildCompensatingCall(d.observe, call);
        const missing = reader.ok ? missingWrittenField(d.observe, call) : reader.unresolved;
        if (!reader.ok || missing) {
          compensation = { manual: "unresolved", pointer: missing };
          log({ event: "mcp.compensation_unresolved", org: caller.org.id, app: app.id, tool, observe: d.observe.tool, pointer: missing });
        } else {
          const fields = await Promise.all(writtenFields(d.observe, call).map(async (f) => ({ at: f.at, hash: await argumentsHash(f.value), required: f.required })));
          observe = { call: reader.call, fields, ...(d.observe.precondition ? { precondition: d.observe.precondition } : {}) };
        }
      }
      let readAction: PolicyRequest["action"] | undefined;
      if (observe && caller.kind === "agent") {
        const { tool, arguments: input } = observe.call;
        readAction = await toolAction(app.id, tool, declaration(app, tool), input);
      }
      if ("call" in compensation && new TextEncoder().encode(JSON.stringify({ call: compensation.call, observe, readAction })).length > MAX_JOURNAL_CALL_BYTES) {
        compensation = { manual: "too_large" };
        observe = undefined;
        readAction = undefined;
      }
      meta[COMPENSATION_META] = "call" in compensation ? compensation.call : "manual";
      const entry = await journaled(caller, app, tool, compensation, receiptId, observe, readAction);
      if (entry) meta[JOURNAL_META] = entry;
    }
    const rest = { ...(result as Record<string, unknown>) };
    delete rest._meta;
    return Object.keys(meta).length > 0 ? { ...rest, _meta: meta } : rest;
  }

  function journalAuthority(caller: Caller, app: CatalogApp): Promise<string> {
    const actor = policyPrincipal(caller);
    return argumentsHash({
      version: "admetos.mcp.journal-authority.v1", catalogBinding: app.catalogBinding,
      membershipVersion: caller.org.membershipVersion, actor: {
        ...actor, scopes: [...new Set(actor.scopes)].sort(), teams: [...new Set(actor.teams)].sort(),
      },
    });
  }

  /** Write one journal entry; its id, or undefined when there is no journal or it could not be written (the call stands). */
  async function journaled(caller: Caller, app: CatalogApp, tool: string, compensation: JournalEntry["compensation"], receiptId?: string, observe?: JournalEntry["observe"], readAction?: PolicyRequest["action"]): Promise<string | undefined> {
    if (!deps.journal) return undefined;
    const agentId = caller.kind === "agent" ? agentIdFromSubject(caller.sub) : null;
    const at = now();
    const entry: JournalEntry = {
      id: randomJournalId(),
      orgId: caller.org.id,
      installationBinding: app.installationBinding,
      authorityBinding: await journalAuthority(caller, app),
      ...(readAction ? { readAction } : {}),
      principal: { kind: caller.kind, sub: caller.sub, id: agentId ?? caller.sub },
      app: app.id,
      tool,
      traceId: currentTrace()?.traceId ?? startTrace().traceId,
      ...(receiptId ? { receiptId } : {}),
      at: new Date(at).toISOString(),
      expiresAt: new Date(at + JOURNAL_RETENTION_DAYS * 86_400_000).toISOString(),
      compensation,
      ...(observe ? { observe } : {}),
      status: "recorded",
    };
    try {
      if (!(await deps.journal.put(entry))) throw new Error("journal id taken");
      log({ event: "mcp.journaled", org: entry.orgId, app: app.id, tool, entry: entry.id, compensable: "call" in compensation, ...("manual" in compensation ? { manual: compensation.manual } : {}) });
      return entry.id;
    } catch (err) {
      // The call ran and its answer stands; only the way back is lost, and the log says which call.
      log({ event: "mcp.journal_unavailable", org: entry.orgId, app: app.id, tool, traceId: entry.traceId, reason: reason(err) });
      return undefined;
    }
  }

  /** Which tools the app serves this caller, for `compensationFor`. A list that cannot be read serves nothing. */
  async function servedTo(caller: Caller, token: string, app: CatalogApp): Promise<(tool: string) => boolean> {
    try {
      const names = new Set((await appTools(caller, token, app)).map((t) => t.name));
      return (name) => names.has(name);
    } catch {
      return () => false;
    }
  }

  /**
   * Before an app's answer reaches the caller: a tool not declared
   * `output: "trusted"` may hand it content from outside the org, so the
   * principal chain is labelled (ADR 0040). Undefined means deliver the
   * answer. If the label cannot be recorded, the answer is withheld: content
   * that could steer the caller never arrives unlabelled.
   */
  async function labelled(caller: Caller, app: CatalogApp, tool: string, since = new Date(now()).toISOString()): Promise<CallOutcome | undefined> {
    if (toolOutput(declaration(app, tool)) === "trusted") return undefined;
    const principal = policyPrincipal(caller);
    try {
      await taint.mark(taintKey(principal), { since, app: app.id, tool });
      return undefined;
    } catch (err) {
      log({ event: "mcp.taint_unrecorded", org: caller.org.id, app: app.id, tool, principal: caller.kind, reason: reason(err) });
      const withheld: ToolResult = { isError: true, content: [{ type: "text", text: `The call to ${app.name} ran, but its answer was withheld: it may carry content from outside the org and could not be labelled. Check the result in ${app.name}.` }] };
      RAN_WITHHELD.add(withheld);
      return { result: withheld };
    }
  }

  /**
   * Every place an app's own JSON-RPC error becomes an answer goes through here:
   * opening a session, reopening one, a forwarded call and a held call's run.
   * An app's error is the app's text, as untrusted as its results: the chain is
   * labelled (ADR 0040), the error scrubbed of the tokens this call holds (ADR
   * 0075) and marked with the label (ADR 0077). Only an `RpcError` comes here,
   * and only an app's reply makes one (`downstream.ts`): Accounts' exchange and
   * the gateway's own refusals never do. `withheld` is set when the label could
   * not be recorded; the caller then gets that instead of the error.
   */
  async function appFailure(caller: Caller, app: CatalogApp, tool: string, err: RpcError, secrets: (string | undefined)[]): Promise<{ outcome: CallOutcome; withheld?: CallOutcome }> {
    const since = new Date(now()).toISOString();
    const outcome = scrubbed(caller, app, tool, { error: { code: err.code, message: err.message, ...(err.data !== undefined ? { data: err.data } : {}) } }, secrets);
    const withheld = await labelled(caller, app, tool, since);
    return withheld ? { outcome, withheld } : { outcome: marked(app, tool, outcome, since) };
  }

  /**
   * The answer says what the chain was labelled with (`UNTRUSTED_OUTPUT_META`),
   * so a caller that keeps what it read can carry the label forward (ADR 0077).
   * One function for both kinds of app answer: a result carries it in
   * `result._meta`, an app's JSON-RPC error in `error.data._meta` (an error
   * whose `data` is not an object keeps it as `data.value`). Only the gateway
   * sets it: an app's own value is removed, and a trusted tool's answer
   * carries none. The gateway's own refusals never pass through here.
   */
  function marked(app: CatalogApp, tool: string, outcome: CallOutcome, since: string): CallOutcome {
    const label = toolOutput(declaration(app, tool)) === "trusted" ? undefined : { since, app: app.id, tool };
    if (outcome.result !== undefined) {
      const r = outcome.result;
      if (!r || typeof r !== "object" || Array.isArray(r)) return outcome;
      return { ...outcome, result: withLabel(r as Record<string, unknown>, label) };
    }
    if (!outcome.error) return outcome;
    const data = outcome.error.data;
    const box = data === undefined ? {} : data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : { value: data };
    const next = withLabel(box, label);
    const error = { ...outcome.error };
    delete error.data;
    return { ...outcome, error: Object.keys(next).length > 0 ? { ...error, data: next } : error };
  }

  /** `o` with `_meta[UNTRUSTED_OUTPUT_META]` set to `label`, or removed; an `_meta` left empty is dropped. */
  function withLabel(o: Record<string, unknown>, label: TaintLabel | undefined): Record<string, unknown> {
    const meta = o._meta && typeof o._meta === "object" && !Array.isArray(o._meta) ? { ...(o._meta as Record<string, unknown>) } : {};
    // Only the gateway issues a hold, records uncertainty or observes a catalog.
    // Keep product data, including its own error details, separate from these signals.
    delete meta[PENDING_APPROVAL_META];
    delete meta[MCP_APPROVAL_META];
    delete meta[INDETERMINATE_META];
    delete meta[MCP_CATALOG_META];
    delete meta[MCP_QUALIFIED_META];
    delete meta[UNTRUSTED_OUTPUT_META];
    if (label) meta[UNTRUSTED_OUTPUT_META] = label;
    const rest = { ...o };
    delete rest._meta;
    return Object.keys(meta).length > 0 ? { ...rest, _meta: meta } : rest;
  }

  function policyPrincipal(caller: Caller): PolicyRequest["principal"] {
    const agentId = caller.kind === "agent" ? agentIdFromSubject(caller.sub) : null;
    return {
      kind: caller.kind,
      id: agentId ?? caller.sub,
      org: { id: caller.org.id, slug: caller.org.slug },
      // The verifier lets only people (owner, admin, member) and agents through; `app` never arrives here.
      role: caller.org.role === "app" ? "member" : caller.org.role,
      scopes: caller.scope.split(/\s+/).filter(Boolean).sort(),
      delegation: caller.delegation ?? [],
      // A person's teams, from their verified token (ADR 0042), so a policy can name a team; never an agent's.
      ...(caller.kind === "person" && caller.org.teams?.length ? { teams: caller.org.teams } : {}),
    };
  }

  /**
   * Ask the decision point about one federated call. Undefined means go on;
   * anything else is the answer to give instead, and the call is not made.
   * The facts come from the verified token and the installed manifest only.
   */
  async function policyRequest(
    caller: Caller,
    app: CatalogApp,
    tool: string,
    args: Record<string, unknown>,
    extra: { approval?: string; mandate?: string; compensates?: PolicyContext["compensates"] } = {},
  ): Promise<PolicyRequest> {
    return policyForAction(caller, await toolAction(app.id, tool, declaration(app, tool), args), extra);
  }

  async function policyForAction(
    caller: Caller,
    action: PolicyRequest["action"],
    extra: { approval?: string; mandate?: string; compensates?: PolicyContext["compensates"] },
  ): Promise<PolicyRequest> {
    const traceId = currentTrace()?.traceId ?? startTrace().traceId;
    const principal = policyPrincipal(caller);
    // The label is the gateway's own record (ADR 0040); a store that cannot answer fails the check closed.
    const label = await taint.get(taintKey(principal));
    return {
      version: POLICY_VERSION,
      principal,
      action,
      context: {
        traceId,
        at: new Date(now()).toISOString(),
        ...(extra.approval ? { approval: extra.approval } : {}),
        ...(extra.mandate ? { mandate: extra.mandate } : {}),
        ...(label ? { taint: label } : {}),
        ...(extra.compensates ? { compensates: extra.compensates } : {}),
      },
    };
  }

  /** The decision point's answer, or undefined when none could be had. Never cached: for the re-check before a held call runs. */
  async function decideNow(request: PolicyRequest): Promise<PolicyDecision | undefined> {
    try {
      if (!deps.policy) throw new PolicyUnavailable("no decision point is configured");
      const signal = AbortSignal.timeout(t.policy);
      return await Promise.race([
        deps.policy.decide(request, signal),
        new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new PolicyUnavailable("timed out")), { once: true })),
      ]);
    } catch (err) {
      log({ event: "mcp.policy_unavailable", org: request.principal.org.id, app: request.action.app, tool: request.action.tool, failed: "closed", reason: err instanceof PolicyUnavailable ? err.message : reason(err) });
      return undefined;
    }
  }

  async function checkPolicy(
    caller: Caller,
    app: CatalogApp,
    selected: Tool,
    args: Record<string, unknown>,
    served: (tool: string) => boolean,
    mandate?: string,
    compensates?: PolicyContext["compensates"],
    idempotencyKey?: string,
  ): Promise<CallOutcome | { allowed: { id: string } }> {
    const tool = selected.name;
    const agentId = caller.kind === "agent" ? agentIdFromSubject(caller.sub) : null;
    const base = { org: caller.org.id, app: app.id, tool, principal: caller.kind, ...(agentId ? { agent: agentId } : {}) };
    let request: PolicyRequest;
    try {
      request = await policyRequest(caller, app, tool, args, { ...(mandate ? { mandate } : {}), ...(compensates ? { compensates } : {}) });
    } catch (err) {
      log({ event: "mcp.policy_unavailable", ...base, failed: "closed", reason: `taint label unreadable: ${reason(err)}` });
      const traceId = currentTrace()?.traceId ?? startTrace().traceId;
      return {
        error: { code: POLICY_UNAVAILABLE, message: "Refused: the policy check could not be made. Nothing was run; try again shortly.", data: { reasons: [{ code: "policy.unavailable" }], traceId } },
      };
    }
    const traceId = request.context.traceId;
    // Only agents' calls are metered: the report is about what agents do and what that asks of people.
    const metered: MeteredCall | undefined =
      agentId && deps.meters ? { org: caller.org.id, agent: agentId, app: app.id, tool, facts: callFacts(request.action, declaration(app, tool), args, served) } : undefined;
    let decision: PolicyDecision | undefined = decisions.get(request, app.catalogBinding);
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
        if (metered) deps.meters!.decided(metered, "unavailable");
        deps.decisions?.decided({ orgId: caller.org.id, principal: { kind: caller.kind, id: agentId ?? caller.sub }, action: request.action, decision: undefined, traceId });
        return {
          error: { code: POLICY_UNAVAILABLE, message: "Refused: the policy check could not be made. Nothing was run; try again shortly.", data: { reasons: [{ code: "policy.unavailable" }], traceId } },
        };
      }
      decisions.set(request, decision, app.catalogBinding);
    }
    log({ event: "mcp.policy_decision", ...base, decision: decision.decision, reasons: decision.reasons.map((r) => r.code), receipt: decision.receipt.id, cached });
    if (decision.decision === "allow") {
      if (metered) deps.meters!.decided(metered, "allow");
      return { allowed: decision.receipt };
    }
    const codes = decision.reasons.map((r) => r.code).join(", ");
    const logged = { orgId: caller.org.id, principal: { kind: caller.kind, id: agentId ?? caller.sub }, action: request.action, decision, traceId: decision.traceId };
    if (decision.decision === "deny") {
      if (metered) deps.meters!.decided(metered, "deny");
      deps.decisions?.decided(logged);
      return {
        error: {
          code: POLICY_DENIED,
          message: `Refused by policy (${codes}). Nothing was run.`,
          data: { decision: "deny", reasons: decision.reasons, receipt: decision.receipt, traceId: decision.traceId },
        },
      };
    }
    // Needs approval: hold the exact call behind a handle while Govern collects the approvals (ADR 0026).
    const held = await hold(caller, app, selected, args, request, decision, idempotencyKey);
    // People are asked only when the approval was opened; a call that could not be held asks nobody.
    if (metered) deps.meters!.decided(metered, "require_approval", "approval" in held && held.approval ? askedOfPeople(decision) : 0);
    deps.decisions?.decided({ ...logged, ...("approval" in held && held.approval ? { held: { handle: held.approval.id, expiresAt: held.approval.expiresAt } } : {}) });
    if ("refused" in held) return held.refused;
    const pending: PendingApproval = {
      status: "pending_approval",
      tool: federatedToolName(app.id, tool),
      reasons: decision.reasons,
      obligations: decision.obligations,
      argumentsHash: request.action.argumentsHash,
      receipt: decision.receipt,
      traceId: decision.traceId,
      ...(held.approval ? { approval: held.approval } : {}),
    };
    const text = held.approval
      ? `Held for approval (${codes}); nothing has run yet. Follow it with admetos_approval and id ${held.approval.id}: once approved, that call runs it exactly as asked, once.`
      : `Not run: this call needs approval first (${codes}), and ${held.why}. Nothing was changed.`;
    return { result: { isError: true, content: [{ type: "text", text }], structuredContent: pending, _meta: { [PENDING_APPROVAL_META]: true } } };
  }

  /**
   * Put a call that needs approval in the waitpoint and open its approval at
   * Govern. Without a waitpoint, or with arguments over the cap, nothing is
   * held and the caller learns why. If Govern cannot take the approval, the
   * held call is ended and the call is refused: nothing would ever approve it.
   */
  async function hold(
    caller: Caller,
    app: CatalogApp,
    selected: Tool,
    args: Record<string, unknown>,
    request: PolicyRequest,
    decision: PolicyDecision,
    idempotencyKey?: string,
  ): Promise<{ approval?: NonNullable<PendingApproval["approval"]>; why?: string } | { refused: CallOutcome }> {
    if (!deps.waitpoints || !deps.approvals) return { why: "approvals are not available on this connection" };
    const tool = selected.name;
    if (productReply({ args, idempotencyKey }, []).count) {
      return { why: "credential-like inputs cannot be held for approval. Use an authorized reference instead" };
    }
    const canonical = canonicalJson(args);
    if (new TextEncoder().encode(canonical).length > MAX_HELD_ARGUMENTS_BYTES) return { why: `its arguments are over ${MAX_HELD_ARGUMENTS_BYTES} bytes, too large to hold` };
    const handle = newHandle();
    const obligations = decision.obligations.filter((o): o is ApprovalObligation => o.type === "approval");
    const expiresAt = new Date(now() + heldTtlMs).toISOString();
    const agentId = caller.kind === "agent" ? agentIdFromSubject(caller.sub) : null;
    const call: HeldCall = {
      handle,
      orgId: caller.org.id,
      catalogBinding: app.catalogBinding,
      descriptorHash: await argumentsHash(selected),
      ...(caller.org.membershipVersion === undefined ? {} : { membershipVersion: caller.org.membershipVersion }),
      principal: { kind: caller.kind, sub: caller.sub, id: agentId ?? caller.sub },
      app: app.id,
      tool,
      arguments: canonical,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      argumentsHash: request.action.argumentsHash,
      request,
      obligations,
      receipt: decision.receipt,
      traceId: decision.traceId,
      createdAt: new Date(now()).toISOString(),
      expiresAt,
      status: "held",
    };
    const binding = await recordDigest(call);
    if (binding) call.recordBinding = binding;
    const base = { org: caller.org.id, app: app.id, tool, principal: caller.kind, handle, traceId: decision.traceId };
    const unavailableNow = (why: string): { refused: CallOutcome } => {
      log({ event: "mcp.hold_unavailable", ...base, reason: why });
      return {
        refused: {
          error: {
            code: POLICY_UNAVAILABLE,
            message: "Refused: this call needs approval and the approval could not be requested. Nothing was run; try again shortly.",
            data: { reasons: [{ code: "approval.unavailable" }], receipt: decision.receipt, traceId: decision.traceId },
          },
        },
      };
    };
    try {
      if (!(await deps.waitpoints.put(call))) return unavailableNow("handle taken");
    } catch (err) {
      return unavailableNow(`waitpoint: ${reason(err)}`);
    }
    try {
      const opened = await deps.approvals.open({ handle, request, obligations, receipt: decision.receipt, expiresAt }, AbortSignal.timeout(t.approvals));
      if (!sameDecision(call, opened)) throw new Error("approval does not match held call");
    } catch (err) {
      await deps.waitpoints.finish(handle, { status: "held" }, { status: "ended", reason: "unavailable" }).catch(() => undefined);
      return unavailableNow(`govern: ${reason(err)}`);
    }
    log({ event: "mcp.call_held", ...base, receipt: decision.receipt.id, approvals: obligations.map((o) => o.count), expiresAt });
    return { approval: { id: handle, url: `${origin}/${caller.org.slug}/approvals/${handle}`, expiresAt } };
  }

  // ---- following a held call ----------------------------------------------

  async function recordDigest(held: HeldCall): Promise<string | undefined> {
    const { action, context } = held.request;
    const { handle, idempotencyKey, argumentsHash, expiresAt, orgId, tool } = held;
    if (!idempotencyKey || !action.target || parseUrn(action.target)?.app !== held.app ||
        action.app !== held.app || action.tool !== tool || action.argumentsHash !== argumentsHash ||
        !action.declared || action.effect !== "write" || action.irreversible || context.compensates) return undefined;
    return recordHoldBinding({
      id: handle, expiresAt, idempotencyKey, orgId, tool, argumentsHash, subject: action.target,
      principal: { kind: held.principal.kind, id: held.principal.id },
    }).catch(() => undefined);
  }

  function sameCaller(held: HeldCall, caller: Caller, handle: string): boolean {
    const original = held.request.principal;
    const current = policyPrincipal(caller);
    const sameMembers = (a: string[] = [], b: string[] = []) => {
      const left = new Set(a), right = new Set(b);
      return left.size === right.size && [...left].every(item => right.has(item));
    };
    // Token renewal can change the token id and ordering. A different
    // delegation, grant or membership must not inherit a held operation.
    return held.handle === handle && held.orgId === current.org.id && held.principal.kind === current.kind &&
      held.membershipVersion === caller.org.membershipVersion &&
      held.principal.sub === caller.sub && held.principal.id === current.id &&
      original.kind === current.kind && original.id === current.id && original.org.id === current.org.id &&
      original.role === current.role && sameMembers(original.scopes, current.scopes) && sameMembers(original.teams, current.teams) &&
      original.delegation.length === current.delegation.length && original.delegation.every((hop, i) =>
        hop.kind === current.delegation[i]?.kind && hop.id === current.delegation[i]?.id);
  }

  function sameDecision(held: HeldCall, state: ApprovalState): boolean {
    return state.handle === held.handle && state.orgId === held.orgId &&
      state.argumentsHash === held.argumentsHash && Date.parse(state.expiresAt) === Date.parse(held.expiresAt) &&
      state.obligations.length > 0 && state.obligations.every(o => o.argumentsHash === held.argumentsHash) &&
      // Govern can escalate a team obligation to its admins (ADR 0044).
      // Verify the returned votes against the current obligation, then
      // independently check fresh policy before the call can run.
      (state.status !== "approved" ||
        (approvalSatisfied(state.obligations, state.votes, requesterIds(held.request.principal)) &&
         !approvalRefused(state.obligations, state.votes, requesterIds(held.request.principal))));
  }

  function approvalCounts(state: ApprovalState) {
    return {
      needed: state.obligations.map(o => ({ count: o.count, approvers: [...new Set(o.approvers)], ...(o.role ? { role: o.role } : {}) })),
      given: state.votes.filter(v => v.decision === "approve").length,
    };
  }

  /**
   * Where a held call stands, and the one place it runs. Only the principal
   * that asked may follow it. A held call runs only when Govern says its
   * approvals are given, the arguments still hash to what was approved, and a
   * fresh decision either allows it or asks only for approvals the recorded
   * votes already satisfy; then the stored arguments run, once.
   */
  async function followApproval(caller: Caller, token: string, args: Record<string, unknown>, inverse?: { entry: JournalEntry; etag?: string }): Promise<ToolResult> {
    const id = ApprovalHandle.safeParse(args.id);
    if (!id.success) return fail("id must be the approval id a held call returned (apr_...).");
    const handle = id.data;
    if (!deps.waitpoints || !deps.approvals) return fail("Approvals are not available on this connection.");
    let held: HeldCall | undefined;
    try {
      held = await deps.waitpoints.get(handle);
    } catch (err) {
      log({ event: "mcp.waitpoint_unavailable", org: caller.org.id, handle, reason: reason(err) });
      return fail("Held calls are unavailable right now. Nothing was run; try again shortly.");
    }
    // Someone else's handle reads exactly like one that does not exist.
    if (!held || !sameCaller(held, caller, handle)) return fail(`No held call is named ${handle}.`);
    // A saved result is as sensitive as the original app response. Check
    // live membership, grant and install lifetime even on a second resume.
    const [app] = await catalog(caller, token, held.app);
    if (!held.catalogBinding || app?.catalogBinding !== held.catalogBinding) {
      return fail(`No held call is named ${handle}.`);
    }
    const journalCall = held.request.context.compensates?.call;
    // A caller can follow either handle. Both must enter through the
    // journal, including the observation and any mandatory ETag check.
    if (journalCall && !inverse) return undo(caller, token, { call: journalCall }, handle);
    if (inverse) {
      const { entry } = inverse;
      if (!journalCall || entry.id !== journalCall || entry.status !== "held" || entry.approval !== handle ||
          entry.installationBinding !== app.installationBinding || entry.app !== held.app || entry.orgId !== held.orgId ||
          ((held.status === "held" || held.status === "running") && held.idempotencyKey !== entry.id) ||
          !("call" in entry.compensation) || entry.compensation.call.tool !== held.tool ||
          await argumentsHash(entry.compensation.call.arguments) !== held.argumentsHash ||
          (held.status === "held" && entry.observe?.precondition === "etag" && !inverse.etag)) {
        return fail("The journal does not confirm this approval.");
      }
    }
    const base = { org: held.orgId, app: held.app, tool: held.tool, principal: held.principal.kind, handle, traceId: held.traceId };
    setSpanAttributes({ "admetos.app": held.app });

    if (held.status === "running") {
      if (now() - (held.runningSince ?? 0) <= t.call + 5000) return heldView(held, "running");
      // The run never reported back. It may or may not have reached the app, so it is never tried again.
      // Only the run this follower saw: if it finished or was reclaimed meanwhile, that one reports.
      const pendingReport = prepareReport(held, { outcome: "failed", reason: "interrupted" });
      const gaveUp = await deps.waitpoints.finish(handle, { status: "running", runningSince: held.runningSince },
        { status: "failed", reason: "interrupted", pendingReport });
      held = gaveUp.call ?? held;
      if (gaveUp.finished) {
        await report(held, pendingReport);
        return heldView(held);
      }
    }
    if (held.status !== "held") {
      await retryReport(held);
      return heldView(held);
    }
    const agentHeld = held.principal.kind === "agent" ? held.principal.id : undefined;
    if (now() >= Date.parse(held.expiresAt)) {
      const r = await endHeld(held, "expired");
      // Metered by the follower that ended it, so a lapse counts once however many followers race.
      if (r.ended && agentHeld) deps.meters?.lapsed(held.orgId);
      return heldView(r.call);
    }

    let state: ApprovalState | null;
    try {
      state = await deps.approvals.state(held.orgId, handle, AbortSignal.timeout(t.approvals));
    } catch (err) {
      log({ event: "mcp.approvals_unavailable", ...base, reason: reason(err) });
      return heldView(held, "pending", "Govern could not be reached; nothing was run. Try again shortly.");
    }
    if (!state) return heldView(await end(held, "unknown"));
    if (!sameDecision(held, state)) return heldView(await end(held, "mismatch"));
    if (state.status === "pending") return heldView(held, "pending", undefined, state);
    if (state.status !== "approved") {
      const r = await endHeld(held, state.status === "denied" ? "denied" : state.status === "expired" ? "expired" : "ended");
      if (r.ended && agentHeld && state.status === "denied") deps.meters?.answered(held.orgId, answerSeconds(held, state, now()));
      if (r.ended && agentHeld && state.status === "expired") deps.meters?.lapsed(held.orgId);
      return heldView(r.call);
    }

    // Approved. Re-check against the installation as it is now and the stored arguments, never the cache.
    let stored: Record<string, unknown>;
    try {
      const raw = parseWireJson(held.arguments);
      if (!raw || typeof raw !== "object" || Array.isArray(raw) || canonicalJson(raw) !== held.arguments ||
          await argumentsHash(raw) !== held.argumentsHash || held.request.action.argumentsHash !== held.argumentsHash ||
          held.request.action.app !== held.app || held.request.action.tool !== held.tool ||
          (held.recordBinding && held.recordBinding !== await recordDigest(held))) throw new Error("inconsistent held call");
      stored = raw as Record<string, unknown>;
    } catch {
      return heldView(await end(held, "mismatch"));
    }
    let request: PolicyRequest;
    try {
      // An inverse held on an undo is re-checked as taking back the same call.
      const compensates = held.request.context.compensates;
      request = await policyRequest(caller, app, held.tool, stored, { approval: handle, ...(compensates ? { compensates } : {}) });
    } catch (err) {
      log({ event: "mcp.policy_unavailable", ...base, failed: "closed", reason: `taint label unreadable: ${reason(err)}` });
      return heldView(held, "approved", "The policy check could not be made; nothing was run. Try again shortly.", state);
    }
    const decision = await decideNow(request);
    if (!decision) return heldView(held, "approved", "The policy check could not be made; nothing was run. Try again shortly.", state);
    log({ event: "mcp.policy_decision", ...base, decision: decision.decision, reasons: decision.reasons.map((r) => r.code), receipt: decision.receipt.id, recheck: true });
    const receipt = decision.receipt;
    if (decision.decision === "deny") return heldView(await refuse(held, "policy_denied", receipt));
    if (decision.decision === "require_approval") {
      const now_ = decision.obligations.filter((o): o is ApprovalObligation => o.type === "approval");
      const excluded = requesterIds(request.principal);
      const covered = now_.every((o) => o.argumentsHash === held!.argumentsHash) &&
        approvalSatisfied(now_, state.votes, excluded) && !approvalRefused(now_, state.votes, excluded);
      if (!covered) return heldView(await refuse(held, "policy_changed", receipt));
    }

    // Re-read the selected descriptor in the same fresh session that will
    // receive the call. The installation grant cannot cover a dynamic change
    // to the product's input, effects or required scopes during a long hold.
    let session: DownstreamSession;
    let downstreamSecret: string;
    let listing: MeasuredListing;
    const opening = AbortSignal.timeout(t.list);
    const start = now();
    try {
      const downstream = await deps.accounts.exchange(token, app.id, opening, app);
      downstreamSecret = downstream.access_token;
      const expires = downstream.expires_in === undefined ? Infinity : start + downstream.expires_in * 1000;
      session = await openScrubbed(app, downstreamSecret, token, opening, expires);
      listing = await readListing(session, downstream.scope, opening, [downstreamSecret, token]);
      if (downstream.expires_in !== undefined && now() - start >= downstream.expires_in * 1000) {
        throw new DownstreamError("grant expired");
      }
    } catch (err) {
      log({ event: "mcp.app_unavailable", org: held.orgId, app: app.id, op: "tools/list", handle, reason: reason(err) });
      return heldView(held, "approved", `${app.name} is unavailable right now. Try again shortly.`, state);
    }
    const selected = listing.tools.find(t => t.name === held!.tool);
    if (!selected || !held.descriptorHash || await argumentsHash(selected) !== held.descriptorHash) {
      return heldView(await refuse(held, "policy_changed", receipt));
    }
    const served = new Set(listing.tools.map(tool => tool.name));

    // Exactly once: only the caller that moves it from held to running sends it.
    if (inverse && !(now() < Date.parse(inverse.entry.expiresAt))) return heldView(await refuse(held, "policy_changed", receipt));
    const claimed = await deps.waitpoints.claim(handle, now());
    if (!claimed) return heldView((await deps.waitpoints.get(handle)) ?? held);
    // Metered once, by the caller that claimed it: the approval was answered and the call now reaches what it reaches.
    if (agentHeld && deps.meters) {
      deps.meters.answered(held.orgId, answerSeconds(held, state, now()));
      deps.meters.ran({ org: held.orgId, agent: agentHeld, app: app.id, tool: held.tool, facts: callFacts(request.action, declaration(app, held.tool), stored, (name) => served.has(name)) });
    }
    let outcome: CallOutcome;
    let interrupted = false;
    // The answer could not be labelled (ADR 0040): the run is recorded, its result is not kept or shown.
    let withheld: CallOutcome | undefined;
    const signal = AbortSignal.timeout(t.call);
    try {
      // Keep the original operation key across a hold. The follower cannot substitute a new one.
      const meta = {
        ...(held.idempotencyKey ? { [IDEMPOTENCY_META]: held.idempotencyKey } : {}),
        ...(inverse?.etag ? { [IF_MATCH_META]: inverse.etag } : {}),
      };
      const params = { name: held.tool, arguments: stored, ...(Object.keys(meta).length ? { _meta: meta } : {}) };
      const result = await session.request("tools/call", params, receiptHeaders(receipt), signal);
      if (inverse?.etag && (result as ToolResult)?.isError === true &&
          (toolErrorDetails(result)?.error as { code?: unknown } | undefined)?.code === "precondition_failed") {
        // The conditional write was refused. Keep the same approved handle
        // and the same operation key. Only another explicit request may retry.
        await deps.waitpoints.release(handle, claimed.runningSince!);
        log({ event: "mcp.compensation_conflict", ...base, precondition: true });
        return changedView(inverse.entry, []);
      }
      const safe = scrubbed(caller, app, held.tool, { result }, [downstreamSecret, token]);
      outcome = { result: await compensated(caller, app, held.tool, stored, safe.result, (name) => served.has(name), receipt.id, result !== safe.result) };
      withheld = await labelled(caller, app, held.tool);
    } catch (err) {
      if (err instanceof DownstreamError && !err.maybeDelivered) {
        // The app turned the call away before acting on it: as if it never left, so the next poll may try again.
        await deps.waitpoints.release(handle, claimed.runningSince!);
        log({ event: "mcp.app_unavailable", org: held.orgId, app: app.id, op: "tools/call", handle, reason: reason(err) });
        return heldView(held, "approved", `${app.name} is unavailable right now; nothing was run. Try again shortly.`, state);
      }
      interrupted = !(err instanceof RpcError);
      if (err instanceof RpcError) {
        const f = await appFailure(caller, app, held.tool, err, [downstreamSecret, token]);
        withheld = f.withheld;
        outcome = f.outcome;
      } else outcome = { error: { code: -32603, message: "interrupted" } };
    }
    // Each app answer was scrubbed before compensation or persistence.
    // The app's result is labelled here; its own error already was, in `appFailure`. An interruption is the gateway's word and is not.
    if (!withheld && outcome.result !== undefined) outcome = marked(app, held.tool, outcome, new Date(now()).toISOString());
    const heldEffect = declaration(app, held.tool)?.effect ?? "destructive";
    const errorLabel = outcome.error ? labelIn(outcome.error.data) : undefined;
    const result =
      outcome.result ??
      (interrupted && heldEffect !== "read"
        ? indeterminate(app, held.tool, heldEffect, held.argumentsHash, held.traceId)
        : { isError: true, content: [{ type: "text", text: outcome.error?.message ?? "failed" }], ...(errorLabel ? { _meta: { [UNTRUSTED_OUTPUT_META]: errorLabel } } : {}) });
    const failed = Boolean(outcome.error) || (result as { isError?: unknown }).isError === true;
    const issueOnce = !failed && returnsCredential(declaration(app, held.tool));
    const kept = !withheld && !issueOnce && new TextEncoder().encode(JSON.stringify(result)).length <= MAX_HELD_RESULT_BYTES;
    const resultHash = await argumentsHash(result);
    const pendingReport = prepareReport(held, {
      outcome: failed ? "failed" : "executed", ...(interrupted ? { reason: "interrupted" } : {}), resultHash, receipt,
    });
    const done = await deps.waitpoints.finish(handle, { status: "running", runningSince: claimed.runningSince }, {
      status: failed ? "failed" : "ran",
      ...(interrupted ? { reason: "interrupted" } : {}),
      ...(kept ? { result } : {}),
      resultKept: kept,
      resultHash, pendingReport,
    });
    log({ event: "mcp.held_call_ran", ...base, outcome: failed ? "failed" : "executed", receipt: receipt.id });
    if (!done.finished) {
      // Another follower gave up on this run as interrupted first, and Govern heard that: one outcome per call.
      log({ event: "mcp.held_call_late", ...base, outcome: failed ? "failed" : "executed", recorded: done.call?.status ?? "missing", resultHash });
      if (issueOnce) return heldView(done.call ?? held, "interrupted");
      return (withheld?.result ?? result) as ToolResult;
    }
    await report(done.call ?? held, pendingReport);
    if (issueOnce && !withheld) return result as ToolResult;
    return heldView(done.call ?? held);
  }

  /** End a call that is still held. A follower that lost the race (it was claimed, ran or ended meanwhile) changes nothing. */
  async function endHeld(held: HeldCall, why: string, pendingReport?: PendingReport): Promise<{ call: HeldCall; ended: boolean }> {
    const r = await deps.waitpoints!.finish(held.handle, { status: "held" }, { status: "ended", reason: why, ...(pendingReport ? { pendingReport } : {}) });
    if (r.finished) log({ event: "mcp.held_call_ended", org: held.orgId, handle: held.handle, reason: why, traceId: held.traceId });
    return { call: r.call ?? held, ended: r.finished };
  }

  async function end(held: HeldCall, why: string): Promise<HeldCall> {
    return (await endHeld(held, why)).call;
  }

  /** Approved, then not run because the re-check would not allow it. Govern is told, unless another follower got there first. */
  async function refuse(held: HeldCall, why: string, receipt?: { id: string; at: string }): Promise<HeldCall> {
    const pendingReport = prepareReport(held, { outcome: "refused", reason: why, ...(receipt ? { receipt } : {}) });
    const r = await endHeld(held, why, pendingReport);
    if (r.ended) await report(r.call, pendingReport);
    return r.call;
  }

  function prepareReport(held: HeldCall, outcome: Omit<ApprovalOutcome, "traceId">): PendingReport {
    const traceId = currentTrace()?.traceId ?? held.traceId;
    return scheduleReport({ ...outcome, traceId }, now());
  }

  /** A terminal call cannot be run again. Only an unconfirmed report may
   * be claimed on an authorized follow, never on an HTTP status read. */
  async function retryReport(held: HeldCall): Promise<void> {
    if (!deps.approvals || !deps.waitpoints || !held.pendingReport || now() < held.pendingReport.retryAt) return;
    const next = await deps.waitpoints.claimReport(held.handle, now()).catch(() => {
      log({ event: "mcp.waitpoint_unavailable", org: held.orgId, handle: held.handle, op: "claim_report" });
      return undefined;
    });
    if (next) await report(held, next);
  }

  /** The waitpoint owns the report until confirmed. A lost acknowledgement
   * can repeat this identical message at Govern, never the product action. */
  async function report(held: HeldCall, { message, attempt }: PendingReport): Promise<void> {
    const base = { org: held.orgId, handle: held.handle, outcome: message.outcome, attempt };
    try {
      await deps.approvals!.report(held.orgId, held.handle, message, AbortSignal.timeout(t.approvals));
    } catch (err) {
      log({ event: "mcp.approvals_unavailable", ...base, op: "report", reason: reason(err) });
      return;
    }
    try {
      await deps.waitpoints!.acknowledgeReport(held.handle, attempt);
      if (attempt > 1) log({ event: "mcp.approval_report_recovered", ...base });
    } catch {
      log({ event: "mcp.waitpoint_unavailable", ...base, op: "acknowledge_report" });
    }
  }

  /** What a follower sees. A run returns the tool's own result when it was kept. */
  function heldView(held: HeldCall, status?: string, note?: string, state?: ApprovalState): ToolResult {
    if ((held.status === "ran" || held.status === "failed") && held.result !== undefined) {
      const reply = held.result as ToolResult;
      // Stored app replies can predate the reservation of this marker.
      if (!reply._meta || !(MCP_APPROVAL_META in reply._meta)) return reply;
      const { [MCP_APPROVAL_META]: _status, ...rest } = reply._meta;
      return { ...reply, _meta: rest };
    }
    // A stopped runner may already have reached the tool. Later followers
    // get the same uncertainty signal as a caller that lost the app reply.
    if (held.status === "failed" && held.reason === "interrupted" && held.request.action.effect !== "read") {
      return indeterminate({ id: held.app, name: held.app }, held.tool, held.request.action.effect, held.argumentsHash, held.traceId);
    }
    const shown = status ?? (held.status === "ran" ? "executed" : held.status === "failed" ? "failed" : held.status === "ended" ? (held.reason ?? "ended") : held.status);
    const data = {
      id: held.handle,
      status: shown,
      tool: federatedToolName(held.app, held.tool),
      argumentsHash: held.argumentsHash,
      expiresAt: held.expiresAt,
      traceId: held.traceId,
      ...(state ? { approvals: approvalCounts(state) } : {}),
      ...(held.resultHash ? { resultHash: held.resultHash, resultKept: held.resultKept ?? false } : {}),
      ...(note ? { note } : {}),
    };
    const isError = held.status === "ended" || held.status === "failed";
    return { ...(isError ? { isError: true } : {}), content: [{ type: "text", text: note ?? heldSentence(shown) }], structuredContent: data, _meta: { [MCP_APPROVAL_META]: 1 } };
  }

  // ---- taking a call back (ADR 0032) --------------------------------------

  /**
   * Take one journaled call back by running its inverse. The caller that made
   * the call may; so may a person who is an org owner or admin, or the
   * agent's owner, for an agent's call (the floor's `undoForAnother`, decided
   * at the decision point with `context.compensates`). The inverse runs as
   * whoever asks, through the decision point like any call: allowed, it runs
   * once (the entry is claimed); held for approval, the entry remembers the
   * approval and a later undo follows it; denied, nothing changes. A call a
   * person must take back is refused with the reason. Before the inverse
   * runs, the record is read back and compared with what the call left, in
   * the fields it wrote; a record edited since is refused as `changed_since`
   * and nothing runs (ADR 0032 decision 5). Asking again returns what
   * happened the first time.
   */
  async function undo(caller: Caller, token: string, args: Record<string, unknown>, approval?: string): Promise<ToolResult> {
    const id = typeof args.call === "string" && JOURNAL_ID.test(args.call) ? args.call : undefined;
    if (!id) return fail(`call must be the journal id a call's result named under ${JOURNAL_META} (jrn_...).`);
    if (!deps.journal) return fail("Undo is not available on this connection.");
    const journal = deps.journal;
    let entry: JournalEntry | undefined;
    try {
      entry = await journal.get(id);
    } catch (err) {
      log({ event: "mcp.journal_unavailable", org: caller.org.id, entry: id, op: "get", reason: reason(err) });
      return fail("The journal is unavailable right now. Nothing was run; try again shortly.");
    }
    // Someone else's call reads exactly like one that does not exist, unless a person asks about an agent's call:
    // then the decision point says whether they may take it back (owner, admin, the agent's owner).
    const missing = () => fail(`No journaled call is named ${id}.`);
    const by = principalOf(caller);
    const own = entry !== undefined && entry.principal.sub === caller.sub &&
      entry.principal.kind === by.kind && entry.principal.id === by.id;
    if (!entry || entry.id !== id || entry.orgId !== caller.org.id || !(now() < Date.parse(entry.expiresAt)) ||
        (!own && !(caller.kind === "person" && entry.principal.kind === "agent"))) return missing();
    if (approval && entry.approval !== approval) return fail(`No held call is named ${approval}.`);
    // Every branch, including manual advice, pending events and terminal
    // results, must still be in the installation that received the call.
    const [app] = await catalog(caller, token, entry.app);
    if (!app) return missing();
    if (!entry.installationBinding || app.installationBinding !== entry.installationBinding) {
      return fail("The original installation could not be confirmed. Check the app before taking this call back.");
    }
    if (!entry.authorityBinding || (own && entry.authorityBinding !== await journalAuthority(caller, app))) return missing();
    const of = { kind: entry.principal.kind, id: entry.principal.id };
    const compensates: NonNullable<PolicyContext["compensates"]> = { call: id, principal: of };
    if (!own) {
      // Ask Govern about the read in its compensation context before
      // inspecting product state, publishing or disclosing journal data.
      // No read exists for a manual entry. Only a workspace administrator
      // can receive that advice for an agent on this live installation.
      if ("manual" in entry.compensation) {
        if (caller.org.role !== "admin" && caller.org.role !== "owner") return missing();
      } else {
        const action = entry.readAction;
        if (!action || action.app !== app.id || action.effect !== "read" ||
            declaration(app, action.tool)?.effect !== "read") return missing();
        const request = await policyForAction(caller, action, { compensates }).catch(() => undefined);
        const access = request && await decideNow(request);
        if (!access) return fail("The current permission could not be checked.");
        if (access.decision !== "allow") return fail(`Refused by policy (${access.reasons.map(r => r.code).join(", ")}).`);
      }
    }
    await republish(entry);
    if ("manual" in entry.compensation) return undoView(entry, MANUAL_REASONS[entry.compensation.manual]);
    const inverse = entry.compensation.call;
    const base = { org: entry.orgId, app: entry.app, tool: entry.tool, inverse: inverse.tool, entry: id, principal: caller.kind, by: by.id, of: of.id };
    setSpanAttributes({ "admetos.app": entry.app });

    if (entry.status === "compensating") {
      const since = entry.compensatingSince ?? 0;
      if (now() - since <= t.call + 5000) return undoView(entry);
      // It never reported back and may have reached the app, so it is never run again.
      const gaveUp = await journal.finish(id, since, { status: "failed", reason: "interrupted", eventPending: true });
      entry = gaveUp.entry ?? entry;
      if (gaveUp.finished) await announce(entry);
    }
    if (entry.status === "compensated" || entry.status === "failed") {
      // The journal can close before Govern confirms the inverse outcome.
      // Either handle can bring the same principal back to the same report.
      if (entry.approval) {
        const held = await deps.waitpoints?.get(entry.approval).catch(() => undefined);
        if (held?.pendingReport && now() >= held.pendingReport.retryAt &&
            sameCaller(held, caller, entry.approval) && held.request.context.compensates?.call === id &&
            held.app === entry.app && held.tool === inverse.tool && held.catalogBinding && entry.installationBinding) {
          if (app.catalogBinding === held.catalogBinding) await retryReport(held);
        }
      }
      return undoView(entry);
    }
    const listing = await appTools(caller, token, app).catch((): Tool[] => []);
    const names = new Set(listing.map(tool => tool.name));
    const served = (tool: string) => names.has(tool);

    // Held for approval on an earlier undo: check the record, then follow that approval, which runs the inverse once when it is given.
    if (entry.status === "held" && entry.approval) {
      const prior = await deps.waitpoints?.get(entry.approval).catch(() => undefined);
      if (!prior || !sameCaller(prior, caller, entry.approval) || prior.catalogBinding !== app.catalogBinding ||
          prior.request.context.compensates?.call !== id) return fail("The approval is unavailable for this caller.");
      // A completed inverse can have changed the record itself. Reconcile
      // its journal without asking the app to prove the old state again.
      let etag: string | undefined;
      if (prior.status === "held") {
        if (!served(inverse.tool)) return undoView(entry, MANUAL_REASONS.not_served);
        const checked = await changedSince(caller, token, app, entry, served, base);
        if (checked.stop) return checked.stop;
        etag = checked.etag;
      }
      const followed = await followApproval(caller, token, { id: entry.approval }, { entry, etag });
      const held = await deps.waitpoints?.get(entry.approval).catch(() => undefined);
      if (!held || held.status === "held" || held.status === "running") return followed;
      const claimed = await journal.claim(id, now(), entry.approval);
      if (!claimed) return undoView((await journal.get(id)) ?? entry);
      const heldBy = held.principal.kind === "agent" ? held.principal.id : held.principal.sub;
      const done = await journal.finish(
        id,
        claimed.compensatingSince!,
        held.status === "ran"
          ? { status: "compensated", undoneBy: { kind: held.principal.kind, id: heldBy }, eventPending: true }
          : { status: "failed", reason: held.status === "failed" ? (held.reason ?? "failed") : `approval_${held.reason ?? "ended"}`, undoneBy: { kind: held.principal.kind, id: heldBy }, eventPending: true },
      );
      log({ event: "mcp.call_compensated", ...base, outcome: done.entry?.status, approval: entry.approval });
      if (done.finished && done.entry) await announce(done.entry);
      return undoView(done.entry ?? entry);
    }

    const selected = listing.find(tool => tool.name === inverse.tool);
    if (!selected) return undoView(entry, MANUAL_REASONS.not_served);
    const checked = await changedSince(caller, token, app, entry, served, base);
    if (checked.stop) return checked.stop;
    const gate = await checkPolicy(caller, app, selected, inverse.arguments, served, undefined, compensates, id);
    if (!("allowed" in gate)) {
      const pending = (gate.result as { structuredContent?: { approval?: { id?: unknown } } } | undefined)?.structuredContent?.approval?.id;
      if (typeof pending === "string") {
        const holding = (await journal.hold(id, pending).catch(() => undefined)) ?? (await journal.get(id).catch(() => undefined));
        const recorded = holding?.approval === pending && holding.status === "held";
        log({ event: "mcp.compensation_held", ...base, approval: pending, recorded });
        if (!recorded) {
          // Another request may have reserved this entry first. An orphan
          // cannot authorize an inverse, even when its voters already agreed.
          if (holding && holding.approval !== pending) {
            await deps.waitpoints?.finish(pending, { status: "held" }, { status: "ended", reason: "mismatch" }).catch(() => undefined);
          }
          return undoView(entry, "The journal could not confirm this approval. Check the current undo status.");
        }
        const result = gate.result as ToolResult;
        return { ...result, _meta: { ...result._meta, [JOURNAL_META]: id } };
      }
      if (gate.error) log({ event: "mcp.compensation_refused", ...base, code: gate.error.code });
      return gate.error ? fail(gate.error.message) : (gate.result as ToolResult);
    }
    const claimed = await journal.claim(id, now());
    if (!claimed) return undoView((await journal.get(id)) ?? entry);
    const since = claimed.compensatingSince!;
    // The journal id is the idempotency key, so an app that keeps keys can tell this inverse from any other.
    // Conditional on the version the check read, where the app honours one: the record cannot move between the check and the inverse (ADR 0032).
    const conditional = entry.observe?.precondition === "etag" && checked.etag ? { [IF_MATCH_META]: checked.etag } : {};
    const outcome = await forward(token, caller, app, inverse.tool, inverse.arguments, gate.allowed, id, served, false, conditional);
    const result = outcome.result as ToolResult | undefined;
    if (result && NOTHING_RAN.has(result)) {
      await journal.release(id, since);
      return result;
    }
    if (conditional[IF_MATCH_META] && (toolErrorDetails(result)?.error as { code?: unknown } | undefined)?.code === "precondition_failed") {
      // The app ran nothing: the record moved after the check. The entry goes back as it was, so undo can be asked again.
      await journal.release(id, since);
      log({ event: "mcp.compensation_conflict", ...base, precondition: true });
      return changedView(entry, []);
    }
    const end =
      outcome.error
        ? { status: "failed" as const, reason: `app_error:${outcome.error.code}` }
        : result?._meta?.[INDETERMINATE_META]
          ? { status: "failed" as const, reason: "indeterminate" }
          : result?.isError === true && !(result && RAN_WITHHELD.has(result))
            ? { status: "failed" as const, reason: "app_refused" }
            : { status: "compensated" as const };
    const done = await journal.finish(id, since, { ...end, compensationReceiptId: gate.allowed.id, undoneBy: by, eventPending: true });
    log({ event: "mcp.call_compensated", ...base, outcome: end.status, ...(end.reason ? { reason: end.reason } : {}), receipt: gate.allowed.id });
    if (done.finished && done.entry) await announce(done.entry);
    const view = undoView(done.entry ?? { ...entry, ...end });
    // The inverse's own answer, when it ran and can be shown.
    return result && end.status === "compensated" && !RAN_WITHHELD.has(result) ? { ...view, content: [...view.content, ...result.content] } : view;
  }

  /** The principal as the journal and the bus name it: an agent by its `agt_` id, a person by their user id. */
  function principalOf(caller: Caller): { kind: "person" | "agent"; id: string } {
    return { kind: caller.kind, id: (caller.kind === "agent" ? agentIdFromSubject(caller.sub) : null) ?? caller.sub };
  }

  /**
   * Read the record back and compare it with what the call left, in the
   * fields the call wrote (ADR 0032 decision 5). Undefined: unchanged, or the
   * tool declares no `observe`, so go on. Anything else is the answer, and
   * nothing runs. The read is the asker's, put to the decision point like
   * any read, and never shown to them, so it labels no one (ADR 0040). A
   * record the app no longer shows, or shows with an error, has changed.
   */
  async function changedSince(
    caller: Caller,
    token: string,
    app: CatalogApp,
    entry: JournalEntry,
    served: (tool: string) => boolean,
    base: Record<string, unknown>,
  ): Promise<{ stop?: ToolResult; etag?: string }> {
    const observe = entry.observe;
    // Entries journaled before the check existed: never taken back unchecked.
    if (!observe) return { stop: undoView(entry, MANUAL_REASONS.unchecked) };
    const tryAgain = (why: string) => ({ stop: undoView(entry, `${why} Nothing was run; try again shortly.`) });
    if (declaration(app, observe.call.tool)?.effect !== "read") {
      return { stop: fail("This installation cannot confirm a read-only check. Inspect the record at the product.") };
    }
    if (!served(observe.call.tool)) return { stop: undoView(entry, `The record cannot be checked before taking the call back: ${observe.call.tool} is not one the app lets you call. Nothing was run.`) };
    let request: PolicyRequest;
    try {
      request = await policyRequest(caller, app, observe.call.tool, observe.call.arguments);
    } catch {
      return tryAgain("The policy check could not be made.");
    }
    const decision = await decideNow(request);
    if (!decision) return tryAgain("The policy check could not be made.");
    if (decision.decision !== "allow") return { stop: undoView(entry, `Reading the record back first was not allowed (${decision.reasons.map((r) => r.code).join(", ")}). Nothing was run.`) };
    const outcome = await forward(token, caller, app, observe.call.tool, observe.call.arguments, decision.receipt, undefined, served, true);
    const read = outcome.result as ToolResult | undefined;
    if (read && UNAVAILABLE.has(read)) return tryAgain(`${app.name} could not be reached to check the record.`);
    let changed: string[];
    if (outcome.error || read?.isError === true) changed = ["/result"];
    else {
      const record = (read as { structuredContent?: unknown } | undefined)?.structuredContent;
      const hashes = new Map(observe.fields.map((f) => [f.at, f.hash]));
      const current = new Map<string, string>();
      for (const f of observe.fields) {
        const value = observedValue(f.at, record);
        if (value !== undefined) current.set(f.at, await argumentsHash(value));
      }
      changed = changedFields(observe.fields, record, (f) => current.get(f.at) === hashes.get(f.at));
    }
    if (!changed.length) {
      const tag = observe.precondition === "etag" ? strongEtag((read as { _meta?: Record<string, unknown> } | undefined)?._meta?.[ETAG_META]) : undefined;
      if (observe.precondition === "etag" && !tag) return tryAgain("The app did not confirm the record version.");
      return tag ? { etag: tag } : {};
    }
    log({ event: "mcp.compensation_conflict", ...base, observe: observe.call.tool, fields: changed });
    return { stop: changedView(entry, changed) };
  }

  /** `changed_since`: pointers only, since what changed is the app's to show, not the gateway's to repeat. Empty when the app refused the conditional inverse. */
  function changedView(entry: JournalEntry, fields: string[]): ToolResult {
    const view = undoView(entry, "The record changed after the call, so taking the call back could undo someone else's work. Nothing was run.");
    return { ...view, structuredContent: { ...(view.structuredContent as Record<string, unknown>), status: "changed_since", fields } };
  }

  /** Publish an entry's `call.compensated` once its inverse has run; a failure stays pending and the journal's alarm retries it (ADR 0032). */
  async function announce(entry: JournalEntry): Promise<void> {
    if (!deps.events) return;
    const event = compensatedEvent(entry, now(), currentTrace()?.traceId ?? entry.traceId);
    if (!event) return;
    try {
      await deps.events.publish(entry.orgId, event);
      await deps.journal!.published(entry.id);
      log({ event: "mcp.event_published", org: entry.orgId, type: event.type, entry: entry.id });
    } catch (err) {
      log({ event: "mcp.event_unpublished", org: entry.orgId, type: event.type, entry: entry.id, reason: reason(err) });
    }
  }

  async function republish(entry: JournalEntry): Promise<void> {
    if (entry.eventPending) await announce(entry);
  }

  function undoView(entry: JournalEntry, note?: string): ToolResult {
    const manual = "manual" in entry.compensation ? entry.compensation : undefined;
    const status = manual ? "cannot_be_taken_back" : entry.status;
    const data = {
      call: entry.id,
      status,
      tool: federatedToolName(entry.app, entry.tool),
      ...("call" in entry.compensation ? { inverse: federatedToolName(entry.app, entry.compensation.call.tool) } : {}),
      ...(manual ? { manual: manual.manual, ...(manual.pointer ? { pointer: manual.pointer } : {}) } : {}),
      ...(entry.approval ? { approval: entry.approval } : {}),
      ...(entry.reason ? { reason: entry.reason } : {}),
      ...(entry.undoneBy ? { by: entry.undoneBy } : {}),
      traceId: entry.traceId,
      at: entry.at,
      ...(note ? { note } : {}),
    };
    const isError = Boolean(manual) || entry.status === "failed" || Boolean(note);
    const text =
      note ??
      (entry.status === "compensated"
        ? "Taken back."
        : entry.status === "failed"
          ? `Not taken back (${entry.reason ?? "failed"}). It will not be tried again; check the record in ${entry.app}.`
          : entry.status === "compensating"
            ? "Being taken back now; ask again shortly."
            : entry.status === "held"
              ? `Taking it back waits for approval ${entry.approval}; call admetos_undo again once it is given.`
              : "Recorded; not taken back yet.");
    return { ...(isError ? { isError: true } : {}), content: [{ type: "text", text }], structuredContent: data };
  }

  // ---- the nine tools every connection gets --------------------------------

  const openUrl = (urn: string) => `${issuer}/l/${urn}`;

  async function search(caller: Caller, token: string, args: Record<string, unknown>): Promise<ToolResult> {
    const query = typeof args.query === "string" ? args.query.slice(0, 500) : "";
    const app = typeof args.app === "string" && args.app ? args.app : undefined;
    const limit = clampInt(args.limit, 1, 25, 8);
    if (!query.trim() && !app) {
      // Nothing asked: say what is installed, so the next search can be narrower.
      const apps = await catalog(caller, token);
      return ok({ apps: apps.map((a) => ({ id: a.id, name: a.name })), hint: "Search with a query, an app, or both." });
    }
    const directory = await federated(caller, token, app);
    if (!directory) return fail("The workspace listing exceeded its budget. Search one app at a time.");
    const { tools, unavailable: down } = directory;
    const ranked = query.trim() ? rank(tools, query).map((r) => r.tool) : [...tools].sort((a, b) => a.name.localeCompare(b.name));
    return ok({
      tools: ranked.slice(0, limit).map(summary),
      matches: ranked.length,
      ...(down.length ? { unavailable: down } : {}),
    });
  }

  async function describe(caller: Caller, token: string, args: Record<string, unknown>, selection?: CatalogSelection): Promise<ToolResult> {
    const name = typeof args.name === "string" ? args.name : "";
    const core = CORE_TOOLS.find((c) => c.name === name);
    if (core) return ok({ ...core, app: "admetos" });
    const split = splitFederatedToolName(name);
    const app = split && (await catalog(caller, token, split.appId))[0];
    if (!split || !app) return fail(`No tool is named ${name}. Find one with admetos_search.`);
    let listing: AppListing;
    try {
      listing = await appListing(caller, token, app);
    } catch (err) {
      log({ event: "mcp.app_unavailable", org: caller.org.id, app: app.id, op: "tools/list", reason: reason(err) });
      return unavailable(app).result;
    }
    const tool = listing.tools.find((x) => x.name === split.tool);
    if (!tool) return fail(`No tool is named ${name}. Find one with admetos_search.`);
    const result = ok({ ...tool, name, app: app.id });
    if (selection) {
      const observation = await observePage(listing, selection);
      if (!observation) return fail("Could not observe the selection on one tool page.");
      result._meta = { [MCP_CATALOG_META]: observation };
    }
    return result;
  }

  async function call(caller: Caller, token: string, args: Record<string, unknown>, rawMeta: unknown, modern: boolean): Promise<ToolResult> {
    // Only the three existing policy inputs may cross this boundary. Never
    // forward client session metadata or treat malformed arguments as {}.
    const invalid = () => fail("Invalid qualified call. Nothing was run.");
    if (typeof args.name !== "string" || Object.keys(args).some(k => !["name", "arguments", "mandate"].includes(k))) return invalid();
    if (args.arguments !== undefined && (!args.arguments || typeof args.arguments !== "object" || Array.isArray(args.arguments))) return invalid();
    if (rawMeta !== undefined && (!rawMeta || typeof rawMeta !== "object" || Array.isArray(rawMeta))) return invalid();
    const meta: Record<string, unknown> = {};
    for (const key of [MANDATE_META, IDEMPOTENCY_META, UNTRUSTED_INPUT_META]) {
      if (rawMeta && Object.hasOwn(rawMeta, key)) meta[key] = (rawMeta as Record<string, unknown>)[key];
    }
    let name = args.name;
    let inner = (args.arguments ?? {}) as Record<string, unknown>;
    if (name.startsWith(QUALIFIED_CALL_PREFIX)) {
      const parsed = QualifiedCallV1.safeParse(args);
      if (!parsed.success || Object.keys(meta).length) return invalid();
      name = parsed.data.name.slice(QUALIFIED_CALL_PREFIX.length);
      const { input, idempotencyKey, untrusted } = parsed.data.arguments;
      inner = input;
      if (idempotencyKey !== undefined) meta[IDEMPOTENCY_META] = idempotencyKey;
      if (untrusted !== undefined) meta[UNTRUSTED_INPUT_META] = untrusted;
    }
    if (args.mandate !== undefined) {
      if (meta[MANDATE_META] !== undefined && meta[MANDATE_META] !== args.mandate) return invalid();
      meta[MANDATE_META] = args.mandate;
    }
    if (name === "admetos_call") return fail("admetos_call cannot call itself.");
    if (CORE_NAMES.has(name)) return Object.keys(meta).length ? invalid() : core(caller, token, name, inner);
    const { result, error } = await callTool(caller, token, { name, arguments: inner, _meta: meta }, modern);
    // Through the meta tool an app's refusal is a tool result, which a model reads and can recover from.
    if (error) {
      const source = labelIn(error.data);
      const refusal = fail(error.code === -32602 && error.message.startsWith("Unknown tool")
        ? `No tool is named ${name}. Find one with admetos_search.` : error.message);
      // As on a resumed call, carry only the gateway's source label from
      // the RPC error. App-provided error data does not become tool metadata.
      return source ? { ...refusal, _meta: { [UNTRUSTED_OUTPUT_META]: source } } : refusal;
    }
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

  async function brief(caller: Caller, token: string, args: Record<string, unknown>): Promise<ToolResult> {
    const urn = ObjectUrn.safeParse(args.urn);
    if (!urn.success) return fail("urn must look like urn:admetos:<app>:<kind>:<id>.");
    const access = await graphAccess(caller, token);
    if ("refused" in access) return access.refused;
    const { graph } = access;
    if (!graph.node || !graph.neighbours) return fail("The workspace graph is not available on this connection.");
    try {
      const signal = AbortSignal.timeout(t.graph);
      const [node, around] = await Promise.all([
        graph.node(access.token, urn.data, signal),
        graph.neighbours(access.token, urn.data, { depth: BRIEF_DEPTH, limit: BRIEF_NODES }, signal),
      ]);
      if (!node) return fail(`Nothing is known about ${urn.data} in this workspace.`);
      if (node.urn !== urn.data) throw new Error("Unexpected brief target");
      return ok(assembleBrief(node, around, openUrl) as unknown as Record<string, unknown>);
    } catch (err) {
      log({ event: "mcp.graph_unavailable", org: caller.org.id, op: "brief", reason: reason(err) });
      return fail("The workspace graph is unavailable right now.");
    }
  }

  async function fitness(caller: Caller, token: string, args: Record<string, unknown>): Promise<ToolResult> {
    const urn = args.urn === undefined ? null : ObjectUrn.safeParse(args.urn);
    if (urn && !urn.success) return fail("urn must look like urn:admetos:<app>:<kind>:<id>.");
    const days = clampInt(args.days, 1, 365, 30);
    const limit = clampInt(args.limit, 1, FITNESS_LIST_MAX, FITNESS_LIST_DEFAULT);
    const access = await graphAccess(caller, token);
    if ("refused" in access) return access.refused;
    const { graph } = access;
    if (!graph.fitness) return fail("The workspace graph is not available on this connection.");
    try {
      const signal = AbortSignal.timeout(t.graph);
      if (urn) {
        const entry = (await graph.fitness(access.token, { urn: urn.data, days, limit }, signal)) as FitnessEntryView | null;
        if (!entry) return fail(`${urn.data} is not an agent this workspace has a record of.`);
        return ok({ ...entry, url: openUrl(entry.id) });
      }
      const list = (await graph.fitness(access.token, { days, limit }, signal)) as { agents: FitnessEntryView[]; truncated: boolean } | null;
      const agents = list?.agents ?? [];
      return ok({
        days,
        agents: agents.map((a) => fitnessRow(a, openUrl(a.id))),
        ...(list?.truncated ? { truncated: true } : {}),
      });
    } catch (err) {
      log({ event: "mcp.graph_unavailable", org: caller.org.id, op: "fitness", reason: reason(err) });
      return fail("The workspace graph is unavailable right now.");
    }
  }

  /**
   * A read of the workspace graph hands the caller cards, titles and link
   * hints that products wrote, often from text that came from outside the org
   * (a mail's subject, a contact's name, a call's notes). It labels the chain
   * like an untrusted tool's answer (ADR 0040) and says so on the answer (ADR
   * 0077), so what the caller does next with that text is checked as such. If
   * the label cannot be recorded the answer is withheld. The gateway's own
   * refusals (an error result) carry no label.
   */
  async function graphRead(caller: Caller, tool: string, read: Promise<ToolResult>): Promise<ToolResult> {
    const since = new Date(now()).toISOString();
    const result = await read;
    if (result.isError) return result;
    const label: TaintLabel = { since, app: GRAPH_TAINT_APP, tool };
    try {
      await taint.mark(taintKey(policyPrincipal(caller)), label);
    } catch (err) {
      log({ event: "mcp.taint_unrecorded", org: caller.org.id, app: GRAPH_TAINT_APP, tool, principal: caller.kind, reason: reason(err) });
      return { isError: true, content: [{ type: "text", text: "The workspace graph answered, but its answer was withheld: it may carry content from outside the org and could not be labelled. Try again shortly." }] };
    }
    return withLabel(result as unknown as Record<string, unknown>, label) as unknown as ToolResult;
  }

  function core(caller: Caller, token: string, name: string, args: Record<string, unknown>, meta?: unknown, modern = false): Promise<ToolResult> {
    switch (name) {
      case "admetos_search":
        return search(caller, token, args);
      case "admetos_describe":
        return describe(caller, token, args);
      case "admetos_call":
        return call(caller, token, args, meta, modern);
      case "admetos_object":
        return graphRead(caller, name, object(caller, token, args));
      case "admetos_brief":
        return graphRead(caller, name, brief(caller, token, args));
      case "admetos_fitness":
        return graphRead(caller, name, fitness(caller, token, args));
      case "admetos_approval":
        return followApproval(caller, token, args);
      case "admetos_undo":
        return undo(caller, token, args);
      default:
        return graphRead(caller, name, related(caller, token, args));
    }
  }

  async function handleRpc(caller: Caller, token: string, msg: RpcMessage, mode: Mode, method?: McpToolsMethod): Promise<Response> {
    const id = perRequestId(msg.id) ?? null;
    const reply = (body: CallOutcome) => {
      if (!method) return Response.json({ jsonrpc: "2.0", id, ...body });
      const headers = { "cache-control": "no-store" };
      if (body.error) {
        const error = { ...body.error, code: profile!.policyCode(body.error.code) };
        return Response.json({ jsonrpc: "2.0", id, error }, { headers });
      }
      try {
        const result = profile!.complete(method, SERVER_INFO, body.result);
        return Response.json({ jsonrpc: "2.0", id, result }, { headers });
      } catch {
        // A malformed downstream response can follow a write. No negotiation
        // signal, automatic retry, or fallback to a different protocol.
        return new Response(null, { status: 502, headers });
      }
    };
    if (method === "server/discover") return reply({ result: {
      capabilities: { tools: {}, extensions: { [MCP_CATALOG_META]: { catalogVersion: 1 }, [MCP_QUALIFIED_META]: { callVersion: 1 } } },
      instructions: INSTRUCTIONS,
    } });
    const params = msg.params && typeof msg.params === "object" ? (msg.params as Record<string, unknown>) : {};
    switch (msg.method) {
      case "initialize": {
        const asked = params.protocolVersion;
        const protocolVersion = (PROTOCOL_VERSIONS as readonly unknown[]).includes(asked) ? asked : PROTOCOL_VERSIONS[0];
        return reply({ result: { protocolVersion, capabilities: {
          tools: { listChanged: false }, experimental: { [MCP_CATALOG_META]: { catalogVersion: 1 }, [MCP_QUALIFIED_META]: { callVersion: 1 } },
        }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS } });
      }
      case "ping":
        return reply({ result: {} });
      case "tools/list": {
        if (mode === "core") return reply({ result: { tools: CORE_TOOLS } });
        const offset = params.cursor === undefined ? 0 : decodeOffset(params.cursor);
        if (offset === null) return reply({ error: { code: -32602, message: "Invalid cursor" } });
        const tools = await listAll(caller, token);
        if (!tools) return reply({ error: { code: -32603, message: "The workspace listing exceeded its budget. Search one app at a time." } });
        const all = [...CORE_TOOLS, ...(method ? tools.filter(t => profile!.supports(t.inputSchema)) : tools)];
        const page = all.slice(offset, offset + TOOLS_PAGE_SIZE);
        const nextCursor = offset + TOOLS_PAGE_SIZE < all.length ? encodeOffset(offset + TOOLS_PAGE_SIZE) : undefined;
        return reply({ result: { tools: page, ...(nextCursor ? { nextCursor } : {}) } });
      }
      case "tools/call": {
        if (id === null || msg.jsonrpc !== "2.0" || "result" in msg || "error" in msg) {
          return reply({ error: { code: -32600, message: "Invalid tool request" } });
        }
        if (!msg.params || typeof msg.params !== "object" || Array.isArray(msg.params) ||
            [params.arguments, params._meta].some(value => value !== undefined && (!value || typeof value !== "object" || Array.isArray(value)))) {
          return reply({ error: { code: -32602, message: "Expected object parameters, arguments and metadata" } });
        }
        const name = typeof params.name === "string" ? params.name : "";
        if (CORE_NAMES.has(name)) {
          const args = params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments) ? (params.arguments as Record<string, unknown>) : {};
          // A direct, negotiated description only. Never pass selections to downstream calls or accept them from app results.
          if (name === "admetos_describe" && params._meta && typeof params._meta === "object" && MCP_CATALOG_META in params._meta) {
            const candidate = CatalogSelection.safeParse(params._meta[MCP_CATALOG_META]);
            if (!candidate.success || args.name !== federatedToolName(candidate.data.appId, candidate.data.names[0]!)) {
              return reply({ error: { code: -32602, message: "Invalid catalog selection." } });
            }
            return reply({ result: await describe(caller, token, args, candidate.data) });
          }
          return reply({ result: await core(caller, token, name, args, params._meta, !!method) });
        }
        return reply(await callTool(caller, token, params, !!method));
      }
      default:
        return reply({ error: { code: -32601, message: `Method not found: ${String(msg.method)}` } });
    }
  }

  /**
   * The bearer as a caller and the gateway token that stands for it. An MCP
   * access key is traded at Accounts first (ADR 0059), so from here on only
   * the short-lived gateway token is used and the key goes nowhere else.
   */
  async function authenticate(bearer: string): Promise<{ caller: Caller; token: string }> {
    let token = bearer;
    if (isMcpAccessKey(bearer)) {
      if (!deps.accounts.accessKeyToken) throw new Error("access keys are not accepted");
      token = (await deps.accounts.accessKeyToken(bearer, AbortSignal.timeout(t.accounts))).access_token;
    }
    return { caller: await deps.verify(token), token };
  }

  async function handleMcp(req: Request, slug: string, mode: Mode): Promise<Response> {
    const modern = profile?.modernHeaders(req.headers);
    const path = mode === "all" ? `${slug}/${ALL_SEGMENT}` : slug;
    if (req.method !== "POST") return unauthenticated(req, () => new Response(null, { status: 405, headers: { allow: "POST" } }));
    const presented = /^Bearer (\S+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
    if (!presented) return unauthenticated(req, () => challenge(path, 401));
    let caller: Caller;
    let bearer: string;
    try {
      ({ caller, token: bearer } = await authenticate(presented));
    } catch {
      return unauthenticated(req, () => challenge(path, 401, "invalid_token", "the token is not valid here"));
    }
    setSpanAttributes({ "admetos.org": caller.org.id });
    // From here every request is counted against the token's own principal and org.
    if (caller.org.slug !== slug) {
      return (await limited(caller, "list", null, modern)) ?? challenge(path, 403, "invalid_token", "this address belongs to another organization");
    }

    let msg: unknown;
    try {
      const bounded = await readUtf8(req, 4 * 1024 * 1024, req.signal);
      msg = parseWireJson(bounded.replace(/^\uFEFF/, ""));
    } catch (error) {
      const large = error instanceof AdmetosError && error.code === "payload_too_large";
      return (await limited(caller, "list", null, modern)) ?? Response.json({
        jsonrpc: "2.0", id: modern ? undefined : null, error: { code: -32700, message: large ? "Message too large" : "Parse error" },
      }, { status: large ? 413 : 400 });
    }
    if (Array.isArray(msg) || !msg || typeof msg !== "object" || (modern && !("id" in msg) &&
        (!("method" in msg) || typeof msg.method !== "string" || !("jsonrpc" in msg) || msg.jsonrpc !== "2.0" || "result" in msg || "error" in msg))) {
      return (await limited(caller, "list", null, modern)) ?? Response.json({ jsonrpc: "2.0", id: modern ? undefined : null, error: { code: -32600, message: "Send one JSON-RPC message" } }, { status: 400 });
    }
    if (carriesBearer(msg, [presented, bearer])) {
      // Do not reflect the message id or pass any part to policy or an app.
      return (await limited(caller, "call", null, modern)) ?? Response.json({
        jsonrpc: "2.0", id: modern ? undefined : null, error: { code: -32600, message: "Keep authentication in the authorization header" },
      }, { status: 400, headers: { "cache-control": "no-store" } });
    }
    const m = msg as RpcMessage;
    const refused = await limited(caller, m.method === "tools/call" ? "call" : "list", m.id, modern);
    if (refused) return refused;
    const review = m.id !== undefined ? profile?.inspect(m, req.headers) : undefined;
    if (review?.kind === "reject") {
      const id = perRequestId(m.id);
      return Response.json({ jsonrpc: "2.0", id, error: review.error },
        { status: review.status, headers: { "cache-control": "no-store" } });
    }
    async function dispatch(method?: McpToolsMethod) {
      try {
        return await handleRpc(caller, bearer, m, mode, method);
      } catch (error) {
        // Only the catalog can establish this refusal. In particular a 5xx
        // after dispatch must preserve uncertainty, including during undo.
        if (!(error instanceof DirectoryFailure)) throw error;
        if (error.revoked) return challenge(path, 401, "invalid_token", "the token is not valid here");
        log({ event: "mcp.catalog_unavailable", org: caller.org.id });
        const code = method ? profile!.policyCode(POLICY_UNAVAILABLE) : POLICY_UNAVAILABLE;
        return Response.json({
          jsonrpc: "2.0", id: perRequestId(m.id) ?? null, error: {
            code, message: "The current permission could not be checked. This request was refused.",
            data: { reasons: [{ code: "policy.unavailable" }] },
          },
        }, { headers: { "cache-control": "no-store" } });
      }
    }
    if (review) return dispatch(review.method);
    if (modern && m.id === undefined) return new Response(null, { status: 202 });
    // A version the gateway does not speak is a 400 that is not a modern error, which is what tells a client of a
    // later, handshake-free revision to fall back to initialize (ADR 0058). No header: the version initialize chose.
    const version = req.headers.get("mcp-protocol-version");
    if (version !== null && !(PROTOCOL_VERSIONS as readonly string[]).includes(version)) {
      return Response.json(
        { jsonrpc: "2.0", id: null, error: { code: -32600, message: `Unsupported MCP-Protocol-Version ${version.slice(0, 32)}; this server speaks ${PROTOCOL_VERSIONS.join(", ")} and starts with initialize.` } },
        { status: 400, headers: { "cache-control": "no-store" } },
      );
    }
    // Notifications and responses get no answer.
    if (m.id === undefined || m.id === null || typeof m.method !== "string") return new Response(null, { status: 202 });
    return dispatch();
  }

  /** `<slug>` or `<slug>/all`; anything else is not an address. */
  function address(segments: string[]): { slug: string; mode: Mode } | undefined {
    if (!Slug.safeParse(segments[0]).success) return undefined;
    if (segments.length === 1) return { slug: segments[0]!, mode: "core" };
    if (segments.length === 2 && segments[1] === ALL_SEGMENT) return { slug: segments[0]!, mode: "all" };
    return undefined;
  }

  /**
   * Observe one snapshot without running or settling it (ADR 0026).
   * Deliberately project only waitpoint metadata. Even the old address must
   * never read a product reply as a status or put its text in a 404.
   */
  async function observation(held: HeldCall): Promise<ApprovalObservation> {
    const base = {
      observationVersion: 1 as const, id: held.handle, tool: federatedToolName(held.app, held.tool),
      argumentsHash: held.argumentsHash, expiresAt: held.expiresAt, traceId: held.traceId,
    };
    if (held.status === "running") return { ...base, status: "running" };
    if (held.status === "ran" || held.status === "failed") {
      if (held.status === "failed" && held.reason === "interrupted") return { ...base, status: "interrupted" };
      if (!held.resultHash) return { ...base, status: "unavailable" };
      return { ...base, status: held.status === "ran" ? "executed" : "failed",
        resultHash: held.resultHash, resultKept: held.resultKept === true };
    }
    if (held.status === "ended") {
      switch (held.reason) {
        case "denied": case "expired": case "policy_denied": case "policy_changed":
        case "app_unavailable": case "mismatch": case "unknown": case "unavailable":
          return { ...base, status: held.reason };
        default: return { ...base, status: "ended" };
      }
    }
    if (held.status !== "held") return { ...base, status: "unavailable" };
    const deadline = Date.parse(held.expiresAt);
    if (now() >= deadline) return { ...base, status: "expired" };
    const state = await deps.approvals!.state(held.orgId, held.handle, AbortSignal.timeout(t.approvals)).catch(() => null);
    if (!state || !sameDecision(held, state)) return { ...base, status: "unavailable" };
    if (now() >= deadline) return { ...base, status: "expired" };
    if (state.status === "expired" || state.status === "denied") return { ...base, status: state.status };
    if (state.status !== "approved" && state.status !== "pending") return { ...base, status: "ended" };
    return { ...base, status: state.status, approvals: approvalCounts(state) };
  }

  /** One caller check for both public projections. No claim or timeout settlement. */
  async function readApproval(caller: Caller, token: string, handle: string, record: boolean): Promise<Response> {
    const headers = { "cache-control": "no-store" };
    const missing = () => Response.json({ error: "not_found" }, { headers, status: 404 });
    const unavailable = () => Response.json({ error: "unavailable" }, { headers, status: 503 });
    if (!deps.waitpoints || !deps.approvals || !ApprovalHandle.safeParse(handle).success) return missing();
    const held = await deps.waitpoints.get(handle).catch(() => null);
    if (held === null) return unavailable();
    if (!held || !sameCaller(held, caller, handle)) return missing();
    const directory = await catalog(caller, token, held.app).catch((error: unknown) => {
      if (error instanceof DirectoryFailure && error.revoked) return false as const;
      return null;
    });
    if (directory === false) return challenge(caller.org.slug, 401, "invalid_token", "the token is not valid here");
    if (!directory) return unavailable();
    if (!held.catalogBinding || directory[0]?.catalogBinding !== held.catalogBinding) return missing();
    setSpanAttributes({ "admetos.app": held.app });
    if (!record) {
      const view = ApprovalObservation.safeParse(await observation(held));
      return view.success ? Response.json(view.data, { headers }) : unavailable();
    }

    const { recordBinding: binding, expiresAt } = held;
    if (!binding || ((held.status === "held" || held.status === "running") && binding !== await recordDigest(held))) return missing();
    const view = await observation(held);
    let status: RecordHold["status"];
    switch (view.status) {
      case "executed": case "failed": case "interrupted": status = "finished"; break;
      case "pending": case "approved": case "running": case "expired": case "denied": status = view.status; break;
      case "unavailable": status = held.status === "ended" ? "closed" : "unavailable"; break;
      default: status = "closed";
    }
    return Response.json(RecordHold.parse({ holdVersion: 1, id: handle, expiresAt, binding, status }), { headers });
  }

  /** GET /<slug>/approvals/<handle>[/status] and the bound /record projection. */
  async function handleApproval(req: Request, slug: string, handle: string, record = false): Promise<Response> {
    if (req.method !== "GET") return unauthenticated(req, () => new Response(null, { status: 405, headers: { allow: "GET" } }));
    const presented = /^Bearer (\S+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
    if (!presented) return unauthenticated(req, () => challenge(slug, 401));
    let caller: Caller, token: string;
    try {
      ({ caller, token } = await authenticate(presented));
    } catch {
      return unauthenticated(req, () => challenge(slug, 401, "invalid_token", "the token is not valid here"));
    }
    setSpanAttributes({ "admetos.org": caller.org.id });
    const refused = await limited(caller, "list", null);
    if (refused) return refused;
    if (caller.org.slug !== slug) return challenge(slug, 403, "invalid_token", "this address belongs to another organization");
    return readApproval(caller, token, handle, record);
  }

  async function route(req: Request): Promise<Response> {
    sessions.sweep(now());
    const url = new URL(req.url);
    const segments = url.pathname.split("/").filter(Boolean);
    if (segments[1] === "approvals" && Slug.safeParse(segments[0]).success) {
      if (segments.length === 3 || (segments.length === 4 && segments[3] === "status")) return handleApproval(req, segments[0]!, segments[2]!);
      if (segments.length === 4 && segments[3] === "record") return handleApproval(req, segments[0]!, segments[2]!, true);
    }
    const prm = /^\/\.well-known\/oauth-protected-resource\/(.+)$/.exec(url.pathname);
    if (prm && req.method === "GET") {
      const at = address(prm[1]!.split("/"));
      return unauthenticated(req, () => (at ? protectedResourceMetadata(at.mode === "all" ? `${at.slug}/${ALL_SEGMENT}` : at.slug) : notFound()));
    }
    const at = address(url.pathname.split("/").filter(Boolean));
    if (at) return handleMcp(req, at.slug, at.mode);
    return unauthenticated(req, notFound);
  }

  /**
   * Browser clients (ADR 0058): an http or https `Origin` is answered with CORS for it, never with credentials,
   * since a call is authorized by its bearer token and no cookie is read. Any other `Origin` is refused, as
   * Streamable HTTP asks of every server. A request with no `Origin` (a server-side client) is untouched.
   */
  async function withCors(req: Request): Promise<Response> {
    const from = req.headers.get("origin");
    if (from !== null && !acceptableOrigin(from)) {
      return unauthenticated(req, () => Response.json({ jsonrpc: "2.0", error: { code: -32600, message: "This Origin may not call the gateway" } }, { status: 403, headers: { "cache-control": "no-store" } }));
    }
    const res =
      req.method === "OPTIONS"
        ? await unauthenticated(req, () => new Response(null, { status: 204, headers: { allow: "GET, POST, OPTIONS", "access-control-max-age": "600" } }))
        : await route(req).catch(() => {
          // No exception detail crosses the HTTP boundary. The handler may
          // already have dispatched an effect, so never imply a safe retry.
          log({ event: "mcp.request_failed" });
          return new Response(null, { status: 502 });
        });
    if (!res.headers.has("cache-control")) res.headers.set("cache-control", "no-store");
    if (from === null) return res;
    const out = new Response(res.body, res);
    out.headers.set("access-control-allow-origin", from);
    out.headers.append("vary", "Origin");
    out.headers.set("access-control-expose-headers", MCP_CORS_EXPOSED_HEADERS.join(", "));
    if (req.method === "OPTIONS") {
      out.headers.set("access-control-allow-methods", "GET, POST, OPTIONS");
      out.headers.set("access-control-allow-headers", [...MCP_CORS_REQUEST_HEADERS, ...(profile?.headers ?? [])].join(", "));
    }
    return out;
  }

  return {
    // The same security headers as every platform Worker (@admetos/sdk/headers).
    async fetch(req: Request): Promise<Response> {
      return withSecurityHeaders(await withCors(req));
    },
  };
}

type Mode = "core" | "all";
type CallOutcome = { result?: unknown; error?: { code: number; message: string; data?: unknown } };

/** The label `marked` put in an app error's `data._meta`, if any. */
function labelIn(data: unknown): unknown {
  if (!data || typeof data !== "object" || Array.isArray(data)) return undefined;
  const meta = (data as { _meta?: unknown })._meta;
  return meta && typeof meta === "object" && !Array.isArray(meta) ? (meta as Record<string, unknown>)[UNTRUSTED_OUTPUT_META] : undefined;
}
type ToolResult = { content: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean; _meta?: Record<string, unknown> };

/** The second path segment of the address that lists every federated tool. */
export const ALL_SEGMENT = "all";
/** Federated tools per `tools/list` page at `/<slug>/all`. */
export const TOOLS_PAGE_SIZE = 100;

const INSTRUCTIONS =
  "Admetos connects every product installed in this workspace. To act in one, find a tool with admetos_search (describe the intent in plain words), check its arguments with admetos_describe, then run it with admetos_call. Records in any product are named by URN (urn:admetos:<app>:<kind>:<id>): admetos_object shows one and the link to open it, admetos_related shows what it links to and what links to it, and admetos_brief gives all the workspace knows about it in one answer. admetos_fitness shows an agent's track record, or the workspace's agents ranked by it. A call that needs approval is held and returns an id: follow it with admetos_approval, which runs it once it is approved. A call whose result names a journal id (com.admetos/journal) can be taken back with admetos_undo.";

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
        mandate: { type: "string", description: "A mandate you were granted that covers this call (mnd_…), if any." },
      },
      required: ["name"],
      additionalProperties: false,
    },
    // It can run any tool, a destructive one included, so it says so: a client that confirms destructive calls confirms it.
    annotations: { title: "Run a tool", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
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
  {
    name: "admetos_brief",
    title: "Brief me on a record",
    description:
      "Everything this workspace knows about a record, in one compact answer: its card, the same record in other products, what it links to and what links to it two steps out, its recent events and the open claims about it. Use it before working on a record.",
    inputSchema: { type: "object", properties: { urn: URN_PROPERTY }, required: ["urn"], additionalProperties: false },
    annotations: { title: "Brief me on a record", ...READ_ONLY },
  },
  {
    name: "admetos_fitness",
    title: "Agent track record",
    description:
      "How an agent's work has turned out in this workspace: its claims and how they were graded (met, missed, refuted, unevaluable), verification gates passed and failed, spend, and a fitness score with how much evidence stands behind it. Pass urn for one agent by any of its records; without it, lists the agents ranked by fitness.",
    inputSchema: {
      type: "object",
      properties: {
        urn: { type: "string", description: "Any record of the agent, urn:admetos:<app>:<kind>:<id>. Omit to rank every agent." },
        days: { type: "integer", minimum: 1, maximum: 365, description: "The window, in days back from now. Default 30." },
        limit: { type: "integer", minimum: 1, maximum: FITNESS_LIST_MAX, description: "Most agents to list. Default 10." },
      },
      additionalProperties: false,
    },
    annotations: { title: "Agent track record", ...READ_ONLY },
  },
  {
    name: "admetos_approval",
    title: "Follow a held call",
    description:
      "Follow a call that was held for approval, by the id its pending result gave. Says whether it is still waiting and for whom, was denied or lapsed, or ran. Once it is approved, this runs it exactly as it was asked, once, and returns that tool's own result; asking again returns the same result.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "The held call's id, apr_..." } },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: { title: "Follow a held call", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: "admetos_undo",
    title: "Take a call back",
    description:
      "Take back a call, by the journal id its result named under com.admetos/journal (jrn_...): one you made, or, for an org owner or admin or the agent's owner, an agent's. Reads the record first and refuses if it changed after the call; otherwise runs the call that reverses it, as you, through the same policy and approval as any call, once. Asking again says what happened. A call a person must take back is refused with the reason.",
    inputSchema: {
      type: "object",
      properties: { call: { type: "string", description: "The call's journal id, jrn_..." } },
      required: ["call"],
      additionalProperties: false,
    },
    annotations: { title: "Take a call back", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  },
] as const satisfies readonly Tool[];

/** Why a journaled call cannot be taken back here, as the caller reads it. */
const MANUAL_REASONS: Record<ManualReason, string> = {
  declared_manual: "The app says a person must take this call back. Nothing was run.",
  not_served: "The tool that takes this call back is not one the app lets you call, so a person must take it back. Nothing was run.",
  unresolved: "The call's result did not name what is needed to take it back or to check the record first, so a person must. Nothing was run.",
  too_large: "The call that would take this back was too large to keep, so a person must take it back. Nothing was run.",
  unchecked: "The app does not say how to read the record back, so nobody can check it was not changed since; a person must take it back. Nothing was run.",
};

/** Results that say nothing reached the app, and results of a run whose answer was withheld (ADR 0040). Identity only. */
const NOTHING_RAN = new WeakSet<object>();
/** Results that say the app could not be reached, as opposed to an answer from it. */
const UNAVAILABLE = new WeakSet<object>();
const RAN_WITHHELD = new WeakSet<object>();

/** The app a graph read's taint label names: the platform's own graph, not any one product's tool. */
export const GRAPH_TAINT_APP = "admetos";
const CORE_NAMES = new Set<string>(CORE_TOOLS.map((c) => c.name));

/** What the installed manifest declares about one tool, if anything. */
function declaration(app: CatalogApp, tool: string): ToolPolicyDeclaration | undefined {
  return app.tools?.find((d) => d.name === tool);
}

/** Decisions a held call asks of people: the approvals its obligations need, where a person may give them. */
function askedOfPeople(decision: PolicyDecision): number {
  return decision.obligations.reduce((n, o) => n + (o.type === "approval" && o.approvers.includes("person") ? o.count : 0), 0);
}

/** Seconds from holding a call to its approval being decided (Govern's time, else the last vote, else now). */
function answerSeconds(held: HeldCall, state: ApprovalState, nowMs: number): number {
  const decided = Date.parse(state.decidedAt ?? state.votes.at(-1)?.at ?? "") || nowMs;
  return Math.max(0, (decided - Date.parse(held.createdAt)) / 1000);
}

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

function unavailable(app: CatalogApp, nothingRan = false): { result: ToolResult } {
  const result: ToolResult = { isError: true, content: [{ type: "text", text: `${app.name} is unavailable right now.${nothingRan ? " Nothing was run." : ""}` }] };
  if (nothingRan) NOTHING_RAN.add(result);
  UNAVAILABLE.add(result);
  return { result };
}

/** A call that left and got no usable answer: it may have run, so it must not simply be repeated (ADR 0038). */
function indeterminate(app: Pick<CatalogApp, "id" | "name">, tool: string, effect: Exclude<PolicyEffect, "read">, hash: string, traceId: string): ToolResult {
  const data: IndeterminateCall = { status: "indeterminate", tool: federatedToolName(app.id, tool), effect, argumentsHash: hash, traceId };
  return {
    isError: true,
    content: [{ type: "text", text: `${app.name} did not answer ${tool}, and it may have run. Do not call it again until a read shows whether it took effect.` }],
    structuredContent: data,
    _meta: { [INDETERMINATE_META]: true },
  };
}

// Keep a strict success schema valid for clients that validate every structured
// result. Project only at the final reply, after policy, journaling and taint.
// An older app or an opaque error never acquires a new payload by inference.
function forToolSchema(tool: Tool, outcome: CallOutcome): CallOutcome {
  if ((tool._meta as Record<string, unknown> | undefined)?.[MCP_TOOL_ERROR_META] !== 1 || !tool.outputSchema) return outcome;
  const result = outcome.result as ToolResult | undefined;
  if (result?.isError !== true || !result.structuredContent || result._meta?.[MCP_TOOL_ERROR_META] !== undefined) return outcome;
  const { structuredContent, ...rest } = result;
  return { ...outcome, result: { ...rest, _meta: { ...rest._meta, [MCP_TOOL_ERROR_META]: structuredContent } } };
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
  if (err instanceof DownstreamError) return err.message;
  if (err instanceof RpcError) return "downstream RPC refusal";
  if (err instanceof Error) {
    if (err.name === "TimeoutError" || err.name === "AbortError") return "timed out";
    if (err.message === "rate limiter timed out" || /^answered [1-5][0-9]{2}$/.test(err.message)) return err.message;
  }
  return "service unavailable";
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
  return perRequestId(id) ?? null;
}

function perRequestId(id: unknown): string | number | undefined {
  return (typeof id === "string" && id.length <= 256) || (typeof id === "number" && Number.isSafeInteger(id)) ? id : undefined;
}

const HELD_SENTENCES: Record<string, string> = {
  pending: "Waiting for approval. Nothing has run.",
  approved: "Approved and not run yet.",
  running: "Running now. Ask again shortly for the result.",
  executed: "Ran once, as approved.",
  failed: "Ran once, as approved, and failed.",
  interrupted: "Was started and never reported back, so it is not run again. Check the app before asking again.",
  denied: "Not run: the approval was refused. Nothing was changed.",
  expired: "Not run: the approval lapsed. Nothing was changed.",
  policy_denied: "Not run: approved, but the policy no longer allows it. Nothing was changed.",
  policy_changed: "Not run: approved, but the policy now asks for approvals that were not given. Nothing was changed.",
  app_unavailable: "Not run: the app is no longer installed. Nothing was changed.",
  mismatch: "Not run: the arguments no longer match what was approved. Nothing was changed.",
  unavailable: "Not run: the approval could not be requested. Nothing was changed.",
  unknown: "Not run: Govern has no record of this approval. Nothing was changed.",
};

function heldSentence(status: string): string {
  return HELD_SENTENCES[status] ?? "Not run. Nothing was changed.";
}

const HANDLE_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";

/** `apr_` and 26 characters of a 32-letter alphabet: 130 random bits. */
function randomJournalId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(26));
  return `jrn_${[...bytes].map((b) => HANDLE_ALPHABET[b & 31]).join("")}`;
}

function randomHandle(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(26));
  return `apr_${[...bytes].map((b) => HANDLE_ALPHABET[b & 31]).join("")}`;
}

function notFound(): Response {
  return Response.json({ error: "not_found" }, { status: 404 });
}

/** The hex SHA-256 of a caller's token: the session cache's key, so the token itself is never kept as one (ADR 0049). */
async function tokenDigest(token: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}
