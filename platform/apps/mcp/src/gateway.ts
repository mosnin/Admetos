import { ProofStoreUnavailable, verifyPresentation, type Presentation, type ProofStore } from "./proofs.js";
import { approvedComparison, inspectHeldView, matchesHeldChange, type CheckedFollow } from "./approval-check.js";
import { changeApprovalWitness, withChangeApproval } from "./change-approval.js";
import { approvalEvidence, approvalProgress, coversCurrentApproval } from "./approval-evidence.js";
import { modelOnly, offersView, searchResource, type SearchView } from "./search-view.js";
import { guideReply } from "./guidance.js";
import { gatewayDiscovery, gatewayInstructions, guideCapabilities, SERVER_INFO } from "./handshake.js";
import { metadataPolicy } from "./metadata-policy.js";
import type { ProductRoutes } from "./routes.js";
import { IDEMPOTENCY_KEY, NATIVE_OPERATION_KEY, OPERATION_DAYS, operationId, type Operations } from "./operations.js";
import { decodeJwt, jwtVerify, type JWTVerifyGetKey } from "jose";
import {
  mcpMount, mcpGatewayAudience, hasMcpProductClaims, mcpGrantKind, mcpGrantTicketNonce, AccessTokenClaims,
  mcpPermit, mcpCallDigest, mcpListRequest, mcpChangeListRequest,
  McpFixedReadInputs, type McpFixedReadProof, mcpFixedReadProof,
  isMcpRead, admitsTool, admitsReadTicket, currentMcpProduct, validReviewGrant, type McpBrowseApp,
  MCP_COMMAND_STATUS,
  MCP_CHANGE_TTL_MS, MCP_CHANGE_VERSION, MCP_CHANGE_RESPONSE_META, mcpChangeResponseId, MCP_DEFINITION_META, McpChangeCheck, McpChangePreview, McpChangeRequest, mcpChangeDeadline,
  McpCommandEvidence,
  mcpOperationFromReference,
  mcpOperationReference,
  mcpStatusPermit,
  mcpGraphPermit, MCP_GRAPH_CURSOR_MAX, type McpGraphRead, type McpGraphPermit,
  compareMcpCommands,
  type McpCommandComparison,
  mcpDigest,
  mcpScopesMatch,
  MCP_TOOL_SCOPES_META,
  MCP_SEARCH_WINDOWS_META, MCP_SEARCH_DETAIL_LIMIT, MCP_SEARCH_RANK_WINDOWS, mergeMcpLeaders,
  MCP_TOOL_INVENTORY_META, McpInventoryRequest, inventoryPosition, inventorySummary,
  isMcpInventoryPage, type McpInventoryPage, type McpInventoryEntry,
  MCP_TICKET_PLAN_MIN, MCP_TICKET_PLAN_LIMIT, MCP_TICKET_PLAN_VERSION,
  McpTicketPlanDecision, McpTicketPlanNames, planMcpReadChecks,
  MCP_BUDGET_CHECK_VERSION, McpReadBudget, declaredMcpBudgetReads, projectMcpReadBudget, mcpReadBudgetFits,
  MCP_READ_CHECK_VERSION, MCP_PREPARED_READ_VERSION, MCP_READ_CHECK_LIMIT, McpReadNames, McpReadGuard, mcpReadTargets,
  MCP_RECEIPT_META, MCP_READ_GROUP_LIMIT, MCP_READ_GROUP_VERSION, MCP_READ_GROUP_SUMMARY_META, McpReadGroupRequest, mcpReadGroupDigest, mcpReadGroupLabel,
  type McpReadGroup, type McpReadGroupOutcome,
  ACCEPT_CREDENTIAL_META,
  RETURNS_CREDENTIAL_META,
  MCP_APPROVAL_RESPONSE_META, MCP_HELD_MATCH, MCP_APPROVAL_MATCH, McpApprovalFollow, currentMcpApproval,
  mcpApprovalInspectionId, mcpApprovalDeliveryId, mcpApprovalBinding,
  mcpApprovalFor, mcpApprovedChangePermit, mcpPolicyDecisionMatches, type McpChangeApproval, type McpExchangePermit,
  mcpInputSelection, mcpInputsFor, mcpInputFields, mcpInputFieldLookup, mcpLimitedChangePermit, type McpEffectiveInputs, type McpInputFields,
  nativeMcpName,
  resolveMcpName,
  MCP_CORS_EXPOSED_HEADERS,
  MCP_CORS_REQUEST_HEADERS,
  MCP_PROTOCOL_VERSIONS,
  MCP_CATALOG_PAGE_SIZE,
  MCP_DISCOVERY_WIDTH,
  MCP_STATELESS_VERSION,
  isMcpAccessKey,
  acceptableOrigin,
  ApprovalHandle,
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
  PolicyEffect,
  MAX_HELD_ARGUMENTS_BYTES,
  MAX_HELD_RESULT_BYTES,
  canonicalJson,
  type ApprovalObligation,
  type ApprovalState,
  MCP_AUDIENCE,
  MCP_AGENT_READ_AUDIENCE, mcpReadRow,
  MCP_ACCESS_KEY_CLIENT,
  MCP_DPOP_ALGORITHMS,
  MCP_CLIENT_SCOPES,
  MemberRole,
  ObjectUrn,
  knownSecrets,
  returnsCredential,
  scrubToolOutput,
  scrubJson,
  scrubText,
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
import { TokenRequestError, issuerKeys, verifyAgentToken, verifyAgentReadToken } from "@admetos/sdk/auth";
import { withSecurityHeaders } from "@admetos/sdk/headers";
import { memoryGatewayLimiter } from "./rate-counter.js";
import {
  changeCondition, changePrincipal, changeReview, changeTool, conditionCurrent, controlConflict,
  eligibleChange, hasChangeControls, previewField, suppliesKey, type ChangeReview,
} from "./change.js";
import { groupCharge, groupDelivery, groupMemberResult, groupTool, ordinaryGroupTool } from "./read-group.js";
import { tierFor, type RateDecision, type RateLimiter } from "@admetos/sdk/ratelimit";
import { guardedFetch, workersConnect, type PinnedFetch, type Resolver } from "@admetos/sdk/ssrf";
import { toolRequirements, searchDetails } from "./tool-details.js";
import { accessible, credentialListingKey, credentialMetadata, type MetadataCache, DISCOVERY_BUDGET, earlyListingHints, listingCache, loadListing, ONLY_READS, parallelMap, present, weight, withDeadline, type ListingCounts, type Tool } from "./catalog.js";
import { protocol, statelessParams, modernResult, type RpcMessage } from "@admetos/sdk/mcp-wire";
import { MAX_REQUEST_BYTES, argumentNamesMatch, readJson, record, TooLarge, TooDeep } from "@admetos/sdk/mcp-wire";
import { DownstreamError, RpcError, openSession, type DownstreamSession } from "./downstream.js";
import { decodePosition, nativePage, type ListPosition } from "./native-page.js";
import { searchPage, summary, words, type Anchor, type Hit, type IndexedTool } from "./search.js";
import { DEFAULT_GATEWAY_LIMITS, addressBucket, type GatewayLimitClass, type GatewayLimits } from "./limits.js";
import { PolicyMismatch, PolicyUnavailable, argumentsHash, decisionCache, toolAction, type PolicyDecisionPoint } from "./policy.js";
import type { ApprovalAuthority } from "./govern.js";
import type { HeldCall, Waitpoints } from "./waitpoint.js";
import { compensatedEvent, type CallEvents } from "./bus.js";
import { JOURNAL_ID, JOURNAL_RETENTION_DAYS, MAX_JOURNAL_CALL_BYTES, type Journal, type JournalEntry, type ManualReason } from "./journal.js";
import { callFacts, type AutonomyMeters, type MeteredCall } from "./autonomy.js";
import type { DecisionLog } from "./decisions.js";
import { eventFields } from "./telemetry.js";
import { currentTrace, setSpanAttributes, startTrace } from "@admetos/sdk/trace";
import { memoryTaintLabels, taintKey, type TaintLabels } from "./taint.js";
import { BRIEF_DEPTH, BRIEF_NODES, assembleBrief, type GraphNeighbourhood, type GraphNodeView } from "./brief.js";
import { FITNESS_LIST_DEFAULT, FITNESS_LIST_MAX, fitnessRow, type FitnessEntryView } from "./fitness.js";

/** The shape of an idempotency key a caller may pass on (the wallet's `IdempotencyKey`, which an effect key fits). */

/**
 * The org gateway (ADR 0012, specs/mcp-gateway.md): one Streamable HTTP MCP
 * address per org, `<origin>/<org slug>`, protected by Accounts, federating
 * the tools of the org's installed apps under `<app>_<tool>`.
 *
 * Stateless JSON-RPC: server/discover, tools/list, tools/call and legacy initialize/ping. Each request
 * is authorized from its bearer token alone. The caller's token goes to
 * Accounts (its issuer) and nowhere else; each app gets a token exchanged for
 * its own audience, and the event bus a read-only graph token.
 *
 * Two modes, one token. At `/<slug>` a client sees twelve tools that work with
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

/** Who called, from a verified gateway token. */
export interface Caller {
  kind: "person" | "agent";
  sub: string;
  org: OrgClaim;
  scope: string;
  /** Who the token says acts for whom: the MCP client a person signed in through, and any `act` hops. */
  delegation?: DelegationHop[];
  /** Verified identity of the connection, never the key or bearer itself. */
  connection?: { client: string; keyId?: string };
}

/** An installed app the caller may reach (Accounts' `GET /mcp/apps`). */
export interface CatalogApp {
  id: string;
  name: string;
  mcp: string;
  protocolVersion?: typeof MCP_STATELESS_VERSION;
  scopes: string[];
  /** What the installed manifest declares each tool does (ADR 0025). A tool not listed is undeclared. */
  tools?: ToolPolicyDeclaration[];
  /** With any custom boundary, tools is the exact set that may be served. */
  restricted?: true;
  requireChangeReview?: true;
  changeApproval?: McpChangeApproval;
  inputLimits?: McpEffectiveInputs;
  [ONLY_READS]?: readonly string[];
  [CACHE_KEY]?: string;
  [LIST_PARTITION]?: string;
}

/** Accounts, as the gateway uses it. Every call presents the caller's token to its issuer only. */
export type ProductToken = { access_token: string; scope: string; expires_in?: number };
type GroupGrant = { app: CatalogApp; permit: McpExchangePermit; signal: AbortSignal; issued: ProductToken };
type DiscoveryIssuer = (app: CatalogApp) => Promise<ProductToken>;
type DirectoryPage = { apps: CatalogApp[]; next?: string; listing?: DiscoveryIssuer; budget?: McpReadBudget };
type PlanSnapshot = { apps: CatalogApp[]; plan: McpTicketPlanDecision; listing?: DiscoveryIssuer };

/** From the verified gateway principal. Only the bearer selects an Accounts workspace. */
export type CatalogWorkspace = Pick<OrgClaim, "id" | "slug">;

export interface Accounts {
  /** Exact agent runs require delegated issuer transport and checked directory envelopes. */
  privateAgentReads?: true;
  /** Undefined only for an unsupported route before any I/O. */
  resolveReads?(callerToken: string, signal: AbortSignal, workspace: CatalogWorkspace,
    targets: ReadonlyMap<string, ReadonlySet<string>>, checkBudget?: true):
      Promise<{ apps: CatalogApp[]; listing: DiscoveryIssuer; budget?: McpReadBudget } | undefined>;
  /** Resolve a fitting pair of disjoint private windows. Undefined before I/O only. */
  resolveTicketPlan?(callerToken: string, signal: AbortSignal, workspace: CatalogWorkspace,
    targets: ReadonlyMap<string, ReadonlySet<string>>): Promise<(PlanSnapshot & { listing: DiscoveryIssuer }) | undefined>;
  /** Private, one exact ordered slot per call. Undefined before I/O only. */
  exchangeGroup?(callerToken: string, signal: AbortSignal, workspace: CatalogWorkspace,
    targets: readonly { app: CatalogApp; permit: McpExchangePermit }[], requireAllTickets?: true): Promise<(ProductToken | null)[] | undefined>;
  exchangeDiscovery?(callerToken: string, apps: CatalogApp[], signal: AbortSignal): Promise<Map<string, ProductToken>>;
  catalog(callerToken: string, signal: AbortSignal, only: string | undefined, workspace: CatalogWorkspace): Promise<CatalogApp[]>;
  catalogTicketPlan?(callerToken: string, signal: AbortSignal, workspace: CatalogWorkspace,
    reads: readonly string[]): Promise<{ apps: CatalogApp[]; plan: McpTicketPlanDecision }>;
  catalogBudget?(callerToken: string, signal: AbortSignal, workspace: CatalogWorkspace,
    reads: readonly string[]): Promise<{ apps: CatalogApp[]; budget: McpReadBudget }>;
  catalogSet?(callerToken: string, signal: AbortSignal, ids: readonly string[], workspace: CatalogWorkspace): Promise<CatalogApp[]>;
  catalogPage?(callerToken: string, signal: AbortSignal, after: string | undefined, effect: PolicyEffect | undefined, workspace: CatalogWorkspace): Promise<{ apps: CatalogApp[]; next?: string }>;
  browsePage?(callerToken: string, signal: AbortSignal, after: string | undefined, workspace: CatalogWorkspace): Promise<{ apps: McpBrowseApp[]; next?: string }>;
  exchange(callerToken: string, appId: string, signal: AbortSignal, permit?: McpExchangePermit, product?: CatalogApp): Promise<ProductToken>;
  /** A read-only token for the caller's org's shared graph at the event bus. Refused when the caller lacks `events:read`. */
  graphToken(callerToken: string, signal: AbortSignal, permit: McpGraphPermit): Promise<{ access_token: string }>;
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
  /** Public origin, e.g. https://mcp.admetos.org. */
  origin: string;
  issuer: string;
  /** Verify a gateway token; throw if it is not one. */
  verify(token: string, presentation?: Presentation): Promise<Caller>;
  /** A shared, single-use replay store. Omit to refuse proof-bound credentials. */
  proofs?: ProofStore | undefined;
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
  /** Deployment-approved exact service and public destinations. */
  routes?: ProductRoutes;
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
  /** Production: live policy on every action and a required rate limiter. */
  enterprise?: boolean;
  /** A request without Origin is still authenticated as usual. Enterprise
   * defaults to no browser access until exact HTTPS origins are enabled. */
  browserOrigins?: ReadonlySet<string>;
  /** Optional static viewer for clients that render MCP Apps. */
  searchView?: SearchView;
  /** Require guarded wrappers for personal tickets on both workspace addresses. */
  ticketTools?: "standard" | "guarded";
  /** The enterprise write gate. A missing store never admits a mutation. */
  operations?: Operations;
  /** Deadlines in ms. */
  timeouts?: { accounts?: number; list?: number; call?: number; graph?: number; policy?: number; approvals?: number };
  /** How long a tool list is reused, per org, caller, app and scopes. Tool results are never cached. */
  listCacheMs?: number;
  /** Only an explicitly configured, stateless enterprise route can
   * coalesce metadata across independent exchanges of one access key. */
  metadataCache?: MetadataCache;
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
/** Sessions held per isolate; the oldest goes first. */
const MAX_SESSIONS = 1000;

/** The JSON-RPC error code of a refusal for rate (implementation-defined server error range). */
export const RATE_LIMITED = -32029;
/** The JSON-RPC error code of a call the policy decision point denied. */
export const POLICY_DENIED = -32030;
/** The JSON-RPC error code of a call refused because no policy decision could be had. */
export const POLICY_UNAVAILABLE = -32031;
/** Seconds a client is asked to wait when the limiter cannot answer for an unauthenticated request. */
const LIMITER_DOWN_RETRY_SECONDS = 5;

// Verified facts live only as long as this request's caller. A caller
// constructed by a compatibility adapter cannot opt itself into sharing.
const redeemedKeys = new WeakMap<Caller, Record<string, unknown>>();
// Populated exclusively by signed key presentations. Keep the approval
// outside policy, client metadata, trace fields and catalog serialization.
// OAuth hosts receive a salt for the proof. Only Accounts has the
// approved hash table for those calls. Keep both out of public identity.
const fixedInputs = new WeakMap<Caller, McpFixedReadInputs | { nonce: string; consent: true }>();
function consentTickets(caller: Caller) {
  const input = fixedInputs.get(caller);
  return !!input && "consent" in input;
}
// Unforgeable by an MCP caller. Keep signed run state out of logs, policy
// objects, session bindings and the public representation of a principal.
const agentRuns = new WeakMap<Caller, { apps: ReadonlyMap<string, number>; oncePerTool: boolean }>();
const consentGrants = new WeakMap<Caller, string>();
const proofKeys = new WeakMap<Caller, string>();
const proved = new WeakSet<Caller>();

function readInstructions(caller: Caller) {
  if (consentTickets(caller)) return { consent: true as const, oncePerTool: true };
  const key = redeemedKeys.get(caller);
  return key?.admetos_metered_read === true
    ? { key: true as const, oncePerTool: key.admetos_key_once === true }
    : agentRuns.get(caller);
}

/** Verify a gateway token: a person's (role owner, admin or member) or an agent's, with `MCP_AUDIENCE`. */
export function gatewayTokenVerifier(opts: { issuer: string; jwks?: JWTVerifyGetKey }): GatewayDeps["verify"] {
  const jwks = opts.jwks ?? issuerKeys(opts.issuer);
  return async (token, presentation) => {
    let unverified: Record<string, unknown>;
    try {
      unverified = decodeJwt(token) as Record<string, unknown>;
    } catch {
      throw new Error("not a JWT");
    }
    if (hasMcpProductClaims(unverified)) throw Error("Product credential at public gateway");
    if ("mcpGrant" in unverified && (typeof unverified.mcpGrant !== "string" || !mcpGrantKind(unverified.mcpGrant) ||
        unverified.aud === MCP_AGENT_READ_AUDIENCE || "admetos_agent_reads" in unverified ||
        "agent" in unverified || "app" in unverified || "key" in unverified || "act" in unverified ||
        unverified.client_id === MCP_ACCESS_KEY_CLIENT)) throw Error("Unexpected OAuth grant");
    if (unverified.aud === MCP_AGENT_READ_AUDIENCE || "admetos_agent_reads" in unverified) {
      if (presentation) throw Error("Invalid run presentation");
      const c = await verifyAgentReadToken(token, { issuer: opts.issuer, jwks });
      const caller: Caller = { kind: "agent", sub: c.sub, org: c.org, scope: c.scope,
        connection: { client: c.client_id }, delegation: [] };
      const grant = c.admetos_agent_reads;
      agentRuns.set(caller, {
        apps: new Map(grant.apps.map(a => [a.app, a.slots.length])),
        oncePerTool: grant.oncePerTool === true,
      });
      if (grant.inputs) fixedInputs.set(caller, grant.inputs);
      consentGrants.set(caller, "agent:" + c.jti + ":" + grant.digest);
      return caller;
    }
    if (!mcpGatewayAudience(unverified.aud, opts.issuer)) throw new Error("Invalid gateway audience");
    // An unsupported or unrecognized confirmation can never fall
    // through to the Bearer verifier, even when proofs are disabled.
    if (("cnf" in unverified) !== !!presentation) throw new Error("Wrong token presentation");
    if (isAgentToken(unverified as { sub?: unknown; org?: { role?: unknown } })) {
      if ("admetos_read_inputs" in unverified || "admetos_key_once" in unverified ||
          "admetos_metered_read" in unverified) throw Error("Unexpected key approval");
      if (presentation) throw new Error("Expected a public OAuth client");
      const c = await verifyAgentToken(token, { issuer: opts.issuer, audience: MCP_AUDIENCE, jwks });
      return { kind: "agent", sub: c.sub, org: c.org, scope: c.scope, connection: { client: c.client_id }, delegation: [] };
    }
    // Preserve the confirmation through proof verification. The SDK's
    // general Bearer-only verifier intentionally rejects any cnf claim.
    const { payload } = await jwtVerify(token, jwks, {
      issuer: opts.issuer, audience: MCP_AUDIENCE, algorithms: ["ES256"], typ: "at+jwt",
    });
    if ("admetos_mcp" in payload) throw new Error("Delegated token at public gateway");
    const c = AccessTokenClaims.parse(payload);
    // Positively a person: an app's machine token never speaks through the gateway.
    if (!MemberRole.safeParse(c.org.role).success) throw new Error("not a person's or an agent's token");
    const connection = { client: c.client_id, ...(typeof payload.key === "string" ? { keyId: payload.key } : {}) };
    const caller: Caller = { kind: "person", sub: c.sub, org: c.org, scope: c.scope, connection, delegation: [{ kind: "client", id: c.client_id }, ...actHops(c.act)] };
    if (presentation) {
      if (connection.client === MCP_ACCESS_KEY_CLIENT || "app" in payload || "key" in payload) {
        throw new Error("Expected a public OAuth client");
      }
      await verifyPresentation(payload, token, presentation);
      if (!record(payload.cnf) || typeof payload.cnf.jkt !== "string") throw Error("Expected the verified DPoP key");
      proofKeys.set(caller, payload.cnf.jkt);
      proved.add(caller);
    }
    if (connection.client === MCP_ACCESS_KEY_CLIENT && connection.keyId) redeemedKeys.set(caller, payload);
    if ("admetos_metered_read" in payload &&
        (!redeemedKeys.has(caller) || c.act || "app" in payload || payload.admetos_metered_read !== true)) {
      throw Error("Unexpected read grant marker");
    }
    if ("admetos_read_inputs" in payload) {
      if (!redeemedKeys.has(caller) || c.act || "app" in payload) throw Error("Unexpected input approval");
      fixedInputs.set(caller, McpFixedReadInputs.parse(payload.admetos_read_inputs));
    }
    if ("admetos_key_once" in payload &&
        (payload.admetos_key_once !== true || payload.admetos_metered_read !== true || !fixedInputs.has(caller))) {
      throw Error("Unexpected per-tool grant");
    }
    if (typeof payload.mcpGrant === "string") {
      consentGrants.set(caller, payload.mcpGrant);
      const nonce = mcpGrantTicketNonce(payload.mcpGrant);
      if (nonce) fixedInputs.set(caller, { nonce, consent: true });
    }
    return caller;
  };
}

/** Private to an individual authorized catalog read, never serialized. */
const CACHE_KEY = Symbol("cacheKey");
const LIST_PARTITION = Symbol("listingPartition");
const listPartition = (digest: string, app: string) => digest + "/" + app;
const FANOUT = MCP_DISCOVERY_WIDTH;

/** Collect only misses that reach the exchange in this wave. App metadata
 * hits, in-flight followers and live discovery sessions need no new token.
 * No global queue, no timer or cross-subject sharing. Calls never use it. */
function discoveryWave(accounts: Accounts, token: string, signal: AbortSignal): DiscoveryIssuer | undefined {
  if (!accounts.exchangeDiscovery) return;
  let pending: { apps: CatalogApp[]; answer: Promise<Map<string, ProductToken>> } | undefined;
  return async app => {
    if (!pending) {
      const apps: CatalogApp[] = [];
      const answer = Promise.resolve().then(() => {
        pending = undefined;
        return accounts.exchangeDiscovery!(token, apps, signal);
      });
      pending = { apps, answer };
    }
    pending.apps.push(app);
    const issued = (await pending.answer).get(app.id);
    if (!issued) throw new Error("Discovery grant unavailable");
    return issued;
  };
}

// Local accounting only. The ranked path shares a single wall-clock
// budget across the directory, extra rate checks and all product waves.
function discoveryRun(ms: number, mode?: "inventory") {
  const counts: ListingCounts = { hits: 0, joined: 0, loads: 0, busy: 0 };
  return {
    end: Date.now() + ms, deadline: AbortSignal.timeout(ms), counts, mode, clearHint: undefined as (() => void) | undefined,
    windows: 0, waves: 0, apps: 0, tools: 0, unavailable: 0,
  };
}

export function createGateway(deps: GatewayDeps) {
  if (deps.enterprise && deps.routes && !deps.routes.checkDefinition) throw Error("Missing MCP definition review");
  const mount = mcpMount(deps.origin);
  const origin = mount.base;
  const view = deps.searchView ?? "supported";
  const wholeGroup = !!(deps.enterprise && deps.accounts.exchangeGroup && deps.accounts.catalogBudget && deps.routes?.readService);
  function canIssueTogether(targets: ReturnType<typeof mcpReadTargets>) {
    if (!wholeGroup) return false;
    for (const id of targets.keys()) if (!deps.routes?.readService?.(id)) return false;
    return true;
  }
  const wideChecks = !!(wholeGroup && deps.accounts.catalogTicketPlan && deps.accounts.catalogSet &&
    (!deps.limiter || deps.limiter.takeUnits));
  const availableTools = (tools: readonly Tool[]) => tools.map(t => {
    if (!wholeGroup && t.name === groupTool.name) return ordinaryGroupTool;
    if (wideChecks && t.name === groupTool.name) return { ...t,
      description: groupTool.description + " For fitting readCheck 4, keep the exact reviewed plan and set requireAllTickets in every group." };
    if (!wideChecks && t.name === "admetos_search" && record(t.inputSchema) && record(t.inputSchema.properties)) {
      const { ticketReads: _, ...properties } = t.inputSchema.properties;
      return { ...t, inputSchema: { ...t.inputSchema, properties } };
    }
    return t;
  });
  const guardedMenu = deps.ticketTools === "guarded";
  if (guardedMenu && (!deps.enterprise || !deps.accounts.catalogSet || !deps.accounts.catalogBudget)) {
    throw new Error("Guarded ticket tools require live enterprise read checks");
  }
  const coreTools = availableTools(CORE_TOOLS);
  const runTools = availableTools(readMenuTools(false));
  const ticketTools = guardedMenu ? availableTools(readMenuTools(true)) : undefined;
  const displayMenu = (tools: Tool[]) => view === "off" ? tools : tools.map(t => modelOnly(t, t.name === "admetos_search"));
  const displayTools = displayMenu(coreTools);
  const ticketDisplay = ticketTools && displayMenu(ticketTools);

  // Only the issuer's verified personal ticket claims select this mode.
  // Headers, a requested URL, tool arguments and scopes cannot select it.
  function guardedPerson(caller: Caller) {
    return guardedMenu && caller.kind === "person" &&
      (redeemedKeys.get(caller)?.admetos_metered_read === true || consentTickets(caller));
  }
  function readOnlyMenu(caller: Caller) {
    return agentRuns.has(caller) || guardedPerson(caller);
  }
  function instructionsFor(caller: Caller) {
    const limit = readInstructions(caller);
    return limit && guardedPerson(caller) ? { ...limit, guarded: true as const } : limit;
  }
  const now = deps.now ?? Date.now;
  const rawLog = deps.log ?? ((entry) => console.log(JSON.stringify(entry)));
  // Enterprise operators get a fixed vocabulary. Detailed evidence stays
  // in the authorized decision, operation and journal stores.
  const log = (entry: Record<string, unknown>) => rawLog(deps.enterprise ? eventFields(entry) : scrubJson(entry).value);
  const t = { accounts: 5000, list: 8000, call: 30000, graph: 5000, policy: 1500, approvals: 3000, ...deps.timeouts };
  const newHandle = deps.newHandle ?? randomHandle;
  const heldTtlMs = (deps.heldCallTtlSeconds ?? HELD_CALL_TTL_SECONDS) * 1000;
  const metadata = metadataPolicy(deps.metadataCache, deps.enterprise, deps.routes);
  const reuse = metadata.partition !== "off";
  const perCredential = deps.enterprise && deps.routes && metadata.partition === "credential";
  const listCacheMs = reuse ? Math.min(30_000, deps.listCacheMs ?? 30_000) : 0;
  const lists = listingCache(now, listCacheMs);
  const trackPartitions = !!(listCacheMs > 0 && deps.enterprise && deps.routes?.readService &&
    deps.accounts.resolveReads && deps.accounts.catalogBudget);
  const sessionCacheMs = reuse && !metadata.scoped ? deps.sessionCacheMs ?? SESSION_CACHE_MS : 0;
  // `secret`: the downstream token the session speaks with, kept beside it so an answer that echoes it is scrubbed (ADR 0075).
  const sessions = new Map<string, { expires: number; session: DownstreamSession; scope: string; secret: string }>();
  const limiter = deps.limiter ?? memoryGatewayLimiter(now);
  const decisions = decisionCache({ now });
  const taint = deps.taint ?? memoryTaintLabels({ now });
  const limits = deps.limits ?? DEFAULT_GATEWAY_LIMITS;
  // The one way the gateway reaches an app: checked, resolved and refused-if-private on every call, never redirected.
  const downstreamFetch = guardedFetch(deps.resolve, deps.connect ?? workersConnect(deps.fetch));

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
   * its class. A refusal is the 429 to answer with. The enterprise profile
   * refuses during an outage. Development may continue with a warning.
   */
  async function limited(caller: Caller, cls: GatewayLimitClass, id: unknown, units = 1): Promise<Response | undefined> {
    const tier = tierFor(limits, cls, caller.org.id);
    // Keys are whole on their own (the memory adapter has no scopes): a principal's key names its org.
    const principalKey = `mcp:${cls}:org:${caller.org.id}:principal:${caller.sub}`;
    let d: RateDecision;
    try {
      const scope = `org:${caller.org.id}`;
      const buckets = [
        { key: principalKey, max: tier.principal, windowSeconds: limits.windowSeconds },
        { key: `mcp:${cls}:org:${caller.org.id}`, max: tier.org, windowSeconds: limits.windowSeconds },
      ];
      if (units > Math.min(tier.principal, tier.org)) {
        log({ event: "mcp.rate_limited", class: cls, limit: "capacity", org: caller.org.id, principal: caller.kind });
        return Response.json({ jsonrpc: "2.0", id: rpcId(id), error: { code: RATE_LIMITED,
          message: "This group exceeds the configured quota. Waiting cannot make this group fit." } },
        { status: 429, headers: { "cache-control": "no-store" } });
      }
      if (units === 1) d = await limiter.take(scope, buckets);
      else {
        if (!limiter.takeUnits) throw new Error("Atomic charges unavailable");
        d = await limiter.takeUnits(scope, buckets, units);
      }
    } catch (err) {
      log({ event: "mcp.ratelimit_unavailable", class: cls, org: caller.org.id, failed: deps.enterprise ? "closed" : "open", reason: reason(err) });
      if (deps.enterprise) return Response.json(
        { jsonrpc: "2.0", id: rpcId(id), error: { code: -32603, message: "Rate service unavailable. Nothing was run." } },
        { status: 503, headers: { "retry-after": String(LIMITER_DOWN_RETRY_SECONDS), "cache-control": "no-store" } },
      );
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

  const metadataUrl = (path: string) => `${mount.origin}${mount.metadata}/${path}`;
  const issuer = deps.issuer.replace(/\/+$/, "");

  function challenge(path: string, status: 401 | 403, error?: string, description?: string, proof = false): Response {
    const parts = [
      ...(error ? [`error="${error}"`] : []),
      ...(description ? [`error_description="${description}"`] : []),
      `resource_metadata="${metadataUrl(path)}"`,
      `scope="${MCP_CLIENT_SCOPES.join(" ")}"`,
    ];
    return Response.json(
      { error: error ?? "unauthorized", ...(description ? { error_description: description } : {}) },
      { status, headers: { "www-authenticate": proof
        ? `DPoP algs="${MCP_DPOP_ALGORITHMS.join(" ")}", ${parts.join(", ")}`
        : `Bearer ${parts.join(", ")}`, "cache-control": "no-store" } },
    );
  }

  function protectedResourceMetadata(path: string): Response {
    return Response.json(
      {
        resource: `${origin}/${path}`,
        authorization_servers: [deps.issuer],
        scopes_supported: MCP_CLIENT_SCOPES,
        bearer_methods_supported: ["header"],
        ...(deps.proofs ? { dpop_signing_alg_values_supported: MCP_DPOP_ALGORITHMS } : {}),
        resource_name: "Admetos",
      },
      { headers: { "cache-control": "public, max-age=3600" } },
    );
  }

  // A signed token can still be within its lifetime after Accounts revokes
  // its principal. Keep this distinct from a temporary directory outage.
  class CatalogFailure extends Error {
    constructor(readonly status: 401 | 403 | 503) {
      super("Workspace catalog unavailable");
    }
  }
  // Bind approvals to a stable connection, including delegated actor hops.
  // A token refresh changes no binding. A different key or client does.
  function destinationDigest(app: CatalogApp) {
    return tokenDigest(app.protocolVersion ? canonicalJson([app.mcp, app.protocolVersion]) : app.mcp);
  }

  function principalForChange(caller: Caller) {
    return changePrincipal(caller, consentGrants.get(caller), proofKeys.get(caller));
  }

  function connectionId(caller: Caller, review?: ChangeReview) {
    // Earlier gateways compare only the ordinary key and delegation.
    // They must fail closed on a reviewed hold during rolling upgrades.
    if (review) return tokenDigest(canonicalJson([review.approval ? "admetos.guarded-hold/v1" : "admetos.held-change/v1",
      deps.issuer, origin, principalForChange(caller), review]));
    return tokenDigest(canonicalJson([caller.connection ?? null, caller.delegation ?? []]));
  }

  // A condition on the exact observed contract. This value confers no
  // authority and is never trusted as proof of an approval or identity.
  // Keep refresh-specific fields, bearer values and business inputs out.
  function readGuard(caller: Caller, app: CatalogApp, declared: ToolPolicyDeclaration, tool: Tool) {
    const { id, slug, role, membershipVersion } = caller.org;
    return mcpDigest(["admetos.read-match/v1", deps.issuer, origin,
      { id, slug, role, membershipVersion, kind: caller.kind, sub: caller.sub, connection: caller.connection,
        delegation: caller.delegation ?? [], grant: consentGrants.get(caller) },
      { app: app.id, mcp: app.mcp, protocolVersion: app.protocolVersion }, declared, tool]);
  }

  async function catalog(caller: Caller, token: string, only: string) {
    return (await directory(caller, token, only)).apps;
  }

  function catalogFailure(err: unknown): never {
    if (err instanceof TokenRequestError && err.code === "invalid_token") throw new CatalogFailure(401);
    if (err instanceof TokenRequestError && err.code === "http_403") throw new CatalogFailure(403);
    throw new CatalogFailure(503);
  }

  async function browseDirectory(caller: Caller, token: string, after?: string) {
    // Check the selected declarations before a names-only response.
    if (readOnlyMenu(caller)) return directory(caller, token, undefined, after);
    const routes = deps.routes;
    if (!deps.enterprise || !routes || !deps.accounts.browsePage) return directory(caller, token, undefined, after, "browse");
    try {
      const signal = AbortSignal.timeout(t.accounts);
      const { apps, next } = await withDeadline(deps.accounts.browsePage(token, signal, after, caller.org), signal);
      return { apps: apps.filter(app => {
        if (app.protocolVersion === MCP_STATELESS_VERSION && routes.accepts(app.id, app.mcp)) return true;
        log({ event: "mcp.destination_disabled", app: app.id });
        return false;
      }), next };
    } catch (err) { catalogFailure(err); }
  }

  function expectedBudgetMode(caller: Caller) {
    const entry = readInstructions(caller);
    return entry?.oncePerTool ? "per_tool" : entry && "key" in entry ? "shared" : "no_ticket_limit";
  }

  function catalogPartition(caller: Caller, token: string) {
    const verified = perCredential ? redeemedKeys.get(caller) : undefined;
    const identity = verified && credentialMetadata(verified);
    return { identity, partition: identity ?? (reuse ? tokenDigest(token) : crypto.randomUUID()) };
  }

  const beginEarlyListing = earlyListingHints();
  async function preissue(ids: readonly string[], names: readonly string[], partition: Promise<string> | string,
    signal: AbortSignal, run: ReturnType<typeof discoveryRun>) {
    const digest = await partition;
    signal.throwIfAborted();
    let live = false;
    for (const id of ids) {
      if (metadata.requiresFresh(id) || deps.routes?.hasProvider?.(id)) live = true;
      else if (lists.mayReuse(listPartition(digest, id))) return false;
    }
    // Never delay another authority request. An overlapping check can
    // load the product itself if it finishes the directory lookup first.
    // Live products must never count on another request for a listing.
    if (live) return true;
    run.clearHint = beginEarlyListing(digest, names, run.end);
    return !!run.clearHint;
  }

  type ReadTargets = ReturnType<typeof mcpReadTargets>;
  async function directory(caller: Caller, token: string, only?: string | ReadTargets, after?: string,
    view?: "browse" | PolicyEffect, run?: ReturnType<typeof discoveryRun>, resolve = false,
    budgetNames?: readonly string[], snapshot?: PlanSnapshot): Promise<DirectoryPage> {
    if (typeof only === "string" && !Slug.safeParse(only).success) return { apps: [] };
    const read = async (signal: AbortSignal, partition: Promise<string> | string): Promise<DirectoryPage> => {
      if (snapshot) {
        if (typeof only !== "object" || view !== "read" || budgetNames || resolve || after) throw Error("Unexpected plan window");
        return { apps: snapshot.apps.filter(app => only.has(app.id)), listing: snapshot.listing };
      }
      if (typeof only === "object") {
        if (!deps.accounts.catalogSet) throw new Error("Unsupported directory selection");
        const ids = [...only.keys()].sort();
        // A budget always requires its own live authority decision.
        // Pre-issue selected listing tokens only when every target is
        // cold or must return to its provider for a fresh schema.
        const cold = resolve || (budgetNames && trackPartitions && run && await preissue(ids, budgetNames, partition, signal, run));
        const combined = cold && deps.enterprise && view === "read" && deps.routes?.readService
          ? await deps.accounts.resolveReads?.(token, signal, caller.org, only, budgetNames ? true : undefined) : undefined;
        if (budgetNames) {
          if (!deps.enterprise || !deps.accounts.catalogBudget || view !== "read") throw Error("Missing budget support");
          const { apps, budget: raw } = combined ?? await deps.accounts.catalogBudget(token, signal, caller.org, budgetNames);
          if (apps.length > ids.length || apps.some(app => !only.has(app.id) || !currentMcpProduct(app))) {
            throw Error("Unexpected budget selection");
          }
          const budget = McpReadBudget.parse(raw);
          const mode = expectedBudgetMode(caller);
          const declared = declaredMcpBudgetReads(combined ? [...budgetNames].sort() : budgetNames, apps);
          if (budget.mode !== mode || canonicalJson(projectMcpReadBudget(budget, declared)) !== canonicalJson(budget)) {
            throw Error("Unconfirmed ticket selection");
          }
          return { apps, budget, listing: combined?.listing };
        }
        if (combined?.budget) throw Error("Unexpected budget");
        const apps = combined ? combined.apps : await deps.accounts.catalogSet(token, signal, ids, caller.org);
        if (apps.length > ids.length || apps.some(app => !only.has(app.id))) throw new Error("Unexpected directory selection");
        return { apps, next: undefined, listing: combined?.listing };
      }
      if (only === undefined && deps.accounts.catalogPage) {
        const filter = deps.enterprise && deps.routes && view !== "browse" ? view : undefined;
        return deps.accounts.catalogPage(token, signal, after, filter, caller.org);
      }
      // In-memory adapters and legacy development directories use the same
      // bounded window as the enterprise Accounts API.
      const entries = await deps.accounts.catalog(token, signal, only, caller.org);
      if (only !== undefined) return { apps: entries, next: undefined };
      const visible = entries.filter(app => !after || app.id > after).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      return { apps: visible.slice(0, MCP_CATALOG_PAGE_SIZE), next: visible.length > MCP_CATALOG_PAGE_SIZE ? visible[MCP_CATALOG_PAGE_SIZE - 1]!.id : undefined };
    };
    try {
      const remaining = run ? run.end - Date.now() : t.accounts;
      if (run && (remaining <= 0 || run.deadline.aborted)) throw new Error("Discovery deadline");
      const signal = run && remaining <= t.accounts ? run.deadline : AbortSignal.timeout(t.accounts);
      // Inventory never consults, joins or updates an earlier listing.
      // Skip the credential and grant digests used only by that cache.
      const independent = run?.mode === "inventory";
      const { identity, partition } = view === "browse" ? { identity: undefined, partition: "" }
        : independent ? { identity: undefined, partition: crypto.randomUUID() } : catalogPartition(caller, token);
      const [{ apps: entries, next, listing, budget }, digest] = await Promise.all([
        withDeadline(read(signal, partition), signal), partition,
      ]);
      if (run) {
        // The issuer decoder already validates production responses.
        // Keep the same bound for injected adapters and sparse projections.
        let last = after ?? "";
        if (entries.length > MCP_CATALOG_PAGE_SIZE) throw new Error("Unbounded directory");
        for (const app of entries) {
          if (app.id <= last) throw new Error("Unordered directory");
          last = app.id;
        }
        if (next !== undefined && (!Slug.safeParse(next).success || next <= (after ?? "") || next < last)) {
          throw new Error("Invalid directory continuation");
        }
      }
      const ids = new Set<string>();
      const apps: CatalogApp[] = [];
      for (const app of entries) {
        if (typeof only === "string" && only !== app.id) continue;
        if (!Slug.safeParse(app.id).success || app.id === "admetos" || ids.has(app.id)) throw new Error("invalid app id");
        ids.add(app.id);
        if (deps.routes && !deps.routes.accepts(app.id, app.mcp)) {
          log({ event: "mcp.destination_disabled", app: app.id });
          continue;
        }
        // An operator route permits one destination. It never upgrades
        // legacy tool authority. Every deployed enterprise Worker has a
        // route table. Compatibility fixtures without routes can rehearse
        // the older protocol, without enabling an actual deployment.
        if ((deps.enterprise && deps.routes && !currentMcpProduct(app)) || !validReviewGrant(app) ||
            (app.requireChangeReview && (!deps.enterprise || !app.restricted))) {
          log({ event: "mcp.registration_incomplete", app: app.id });
          continue;
        }
        if (deps.enterprise && !app.tools?.length) continue;
        if (guardedPerson(caller) && !selectedProductReads(caller, app)) {
          throw Error("Unexpected personal read directory");
        }
        if (agentRuns.has(caller) && !runProduct(caller, app)) {
          throw Error("Unexpected agent read directory");
        }
        // Derive the exchange subset solely from current declarations.
        // Retain the entire original grant for binding and verification.
        let selection: string[] | undefined;
        if (typeof only === "object") {
          if (!currentMcpProduct(app)) continue;
          const names = only.get(app.id)!;
          selection = app.tools!.filter(t => names.has(t.name) && isMcpRead(t)).map(t => t.name).sort();
          if (!selection.length) continue;
        }
        // A full issuer grant is already filtered to one subject. Reject
        // an inconsistent envelope before cache lookup or exchange.
        // Reconstructing a smaller one would change its signed binding.
        if (app.tools?.some(tool => !admitsTool(tool, app.scopes, caller.kind, caller.org.role) ||
            (tool.readTicket && (!isMcpRead(tool) || !currentMcpProduct(app) ||
              !admitsReadTicket(tool.readTicket, redeemedKeys.get(caller)?.admetos_metered_read === true ||
                agentRuns.get(caller)?.oncePerTool === true || consentTickets(caller), fixedInputs.has(caller)))))) {
          log({ event: "mcp.inconsistent_grant", app: app.id });
          continue;
        }
        // The browse projection returns only id and name. No listing,
        // session or cache partition can consume these entries.
        if (view === "browse") { apps.push(app); continue; }
        const restricted = needsPermit(app);
        // On an exact allowlist, the live list can remove declared tools
        // but cannot add a matching effect. Preserve legacy undeclared tools.
        if (view && restricted && !app.tools?.some(t => t.effect === view)) continue;
        // A fresh directory read is mandatory even on a metadata hit.
        // Full-token partitions are disjoint from the digest-only keys.
        // A scoped policy isolates retained descriptions by the full
        // grant even under exact JWT partitioning. A live product never
        // joins, stores or looks up a retained listing.
        const fresh = independent || metadata.requiresFresh(app.id);
        const key = fresh ? "live:" + digest + ":" + app.id
          : identity || metadata.scoped ? await credentialListingKey(digest, app)
          : JSON.stringify([digest, app.id, app.mcp, app.protocolVersion, [...app.scopes].sort(), !!app.requireChangeReview,
            app.changeApproval, ...(app.inputLimits ? [await mcpDigest(app.inputLimits)] : [])]);
        apps.push({ ...app, ...(restricted ? { restricted: true as const } : {}),
          ...(trackPartitions && !fresh && { [LIST_PARTITION]: listPartition(digest, app.id) }),
          ...(selection ? { [ONLY_READS]: selection } : {}), [CACHE_KEY]: key });
      }
      return { apps, next, listing, budget };
    } catch (err) { catalogFailure(err); }
  }

  function listingKey(app: CatalogApp) {
    const selection = app[ONLY_READS];
    return selection ? JSON.stringify(["reads", app[CACHE_KEY], selection]) : app[CACHE_KEY]!;
  }

  // Exact descriptions and the protected read wrapper use the same
  // minimum listing as a read check. Compatibility issuers without a
  // selected directory still use their existing ordinary listing.
  function readListing(app: CatalogApp, name: string) {
    return deps.enterprise && deps.accounts.catalogSet && currentMcpProduct(app) && isMcpRead(declaration(app, name))
      ? { ...app, [ONLY_READS]: [name] } : app;
  }

  /** Coalesce only within a verified discovery partition. Reapply Accounts' current
   * allowlist to every result, including hits and concurrent waiters. */
  async function appTools(token: string, app: CatalogApp, options: {
    signal?: AbortSignal; wave?: DiscoveryIssuer; counts?: ListingCounts; confirm?: boolean; changeName?: string;
    independent?: boolean;
  } = {}): Promise<Tool[]> {
    const { signal = AbortSignal.timeout(t.list), wave, counts, confirm = false } = options;
    signal.throwIfAborted();
    // A conditional invocation checks a new listing and cannot join
    // ordinary discovery. Overlapping identical confirmations may join.
    const { changeName } = options;
    // A ticketed grant can depend on a live product-side link. Losing
    // that link need not change the issuer's grant. Do not reuse a prior
    // listing, even one still in flight, or lend this one to a later check.
    // Keep the same byte, request and deadline limits as ordinary discovery.
    // In a scoped deployment even concurrent calls on an omitted
    // product get separate observations of product-side visibility.
    const live = options.independent || metadata.requiresFresh(app.id) || app.tools?.some(tool => tool.readTicket !== undefined);
    const key = live ? "live:" + crypto.randomUUID()
      : changeName ? JSON.stringify(["change", listingKey(app), changeName])
      : confirm ? "confirm:" + listingKey(app) : listingKey(app);
    const selection = app[ONLY_READS];
    const retain = !live && !changeName && !confirm && (!selection || !deps.routes?.hasProvider?.(app.id));
    // A prior complete static listing can satisfy a subset. Never start
    // a broader exchange on a miss or read a subset as a full catalog.
    const full = retain && selection ? lists.lookup(app[CACHE_KEY]!, counts) : undefined;
    const tools = full ?? await withDeadline(lists.load(key, charge => withDeadline((async () => {
      const verify = deps.routes?.checkDefinition?.(app.id, app.mcp);
      const opened = await downstreamSession(token, app, signal, false, undefined, wave, changeName);
      try {
        return await loadListing(opened.session, app, opened, token, signal, charge, verify, changeName);
      } catch (err) {
        forgetSession(app);
        if (!(opened.reused && err instanceof DownstreamError && (err.status === 404 || err.status === 401))) throw err;
        const fresh = await downstreamSession(token, app, signal, true, undefined, undefined, changeName);
        return loadListing(fresh.session, app, fresh, token, signal, charge, verify, changeName);
      }
    })(), signal), counts, retain, app[LIST_PARTITION]), signal);
    if (!app.restricted) return tools;
    const visible = new Map(app.tools?.map(tool => [tool.name, tool]));
    return tools.filter(tool => {
      if (selection && !selection.includes(tool.name)) return false;
      const approved = visible.get(tool.name);
      return !!approved && mcpScopesMatch(approved, record(tool._meta) ? tool._meta[MCP_TOOL_SCOPES_META] : undefined);
    });
  }

  /**
   * Open a session with `app`. An app's JSON-RPC refusal during `initialize`
   * is forwarded to the caller and logged, so it is scrubbed of the tokens the
   * gateway holds for this call before it leaves here (ADR 0075), exactly as a
   * tool's own answer is.
   */
  async function openScrubbed(app: CatalogApp, secret: string, token: string, signal: AbortSignal): Promise<DownstreamSession> {
    try {
      const send = deps.routes?.connect(app.id, app.mcp, downstreamFetch) ?? downstreamFetch;
      return await openSession(send, app.mcp, secret, signal, app.protocolVersion);
    } catch (err) {
      if (!(err instanceof RpcError)) throw err;
      const known = knownSecrets([secret, token]);
      const message = scrubText(err.message, known).value;
      throw new RpcError(err.code, message, err.data === undefined ? undefined : scrubToolOutput(err.data, known).value);
    }
  }

  function needsPermit(app: CatalogApp) {
    return deps.enterprise || app.restricted || app.tools?.some(t => t.access);
  }

  async function downstreamSession(token: string, app: CatalogApp, signal: AbortSignal, fresh = false, call?: { params: { name: string }; receipt?: string; fixedInput?: McpFixedReadProof; definition?: string }, wave?: DiscoveryIssuer, changeName?: string): Promise<{ session: DownstreamSession; scope: string; reused: boolean; secret: string }> {
    // Only discovery may reuse a permit. The response to a call is never
    // a discovery session, and a permit for one action is never lent to another.
    const bound = needsPermit(app);
    // A stateless product has no handshake to amortize. Retain no
    // delegated secrets for it, including on the stable metadata path.
    const key = !app.protocolVersion && sessionCacheMs > 0 && !(bound && call) ? app[CACHE_KEY]! : "";
    if (key) {
      const hit = sessions.get(key);
      if (hit && !fresh && hit.expires > now()) return { session: hit.session, scope: hit.scope, reused: true, secret: hit.secret };
      sessions.delete(key);
    }
    const downstream = wave && bound && !call && !fresh
      ? await wave(app)
      : await deps.accounts.exchange(token, app.id, signal, !bound ? undefined
        : call ? mcpInputsFor(app.inputLimits, call.params.name).length
          ? await mcpLimitedChangePermit(app, call) : await mcpPermit(app, call)
        : changeName ? await mcpChangeListRequest(app, changeName)
        : await mcpListRequest(app, app[ONLY_READS]), app);
    const session = await openScrubbed(app, downstream.access_token, token, signal);
    if (key) {
      const lifetime = typeof downstream.expires_in === "number" && downstream.expires_in > 0 ? downstream.expires_in * 1000 - SESSION_EXPIRY_MARGIN_MS : sessionCacheMs;
      const keep = Math.min(sessionCacheMs, SESSION_CACHE_MS, lifetime);
      if (keep > 0) {
        if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value!);
        sessions.set(key, { expires: now() + keep, session, scope: downstream.scope, secret: downstream.access_token });
      }
    }
    return { session, scope: downstream.scope, reused: false, secret: downstream.access_token };
  }

  function forgetSession(app: CatalogApp): void {
    const key = app[CACHE_KEY]!;
    sessions.delete(key);
    lists.forget(listingKey(app));
  }

  /** Six workers share one absolute deadline. Each result retains its
   * catalog position, including partial outages and out-of-order replies. */
  async function federated(caller: Caller, token: string, only?: string | ReadTargets, after?: string,
    view?: ReturnType<typeof nativePage> | PolicyEffect, run?: ReturnType<typeof discoveryRun>, confirm = false,
    budgetNames?: readonly string[], snapshot?: PlanSnapshot) {
    const page = typeof view === "object" ? view : undefined;
    const effect = typeof view === "string" ? view : undefined;
    // Only pre-issue listing credentials when a fresh check is required.
    // A warm metadata lookup should never cause speculative signing.
    const directoryPage = await directory(caller, token, only, after, effect, run, !snapshot && (confirm || listCacheMs === 0), budgetNames, snapshot);
    const anchor = page?.anchor;
    const apps = anchor ? directoryPage.apps.filter(a => a.id >= anchor) : directoryPage.apps;
    let next = directoryPage.next;
    const totals = run ?? discoveryRun(t.list);
    const { end, deadline, counts } = totals;
    const tools: IndexedTool[] = [];
    const unavailable: string[] = [];
    let remaining = DISCOVERY_BUDGET;
    totals.windows++;
    totals.apps += apps.length;
    // Admit complete apps in catalog order, independent of network order.
    // Never retain an unbounded array of already evicted app listings.
    waves: for (let start = 0; start < apps.length;) {
      const left = end - Date.now();
      if (start > 0 && remaining < 1024) {
        next = apps[start - 1]!.id;
        break;
      }
      if (deadline.aborted || left <= 0) {
        unavailable.push(...apps.slice(start).map((a) => a.name));
        break;
      }
      totals.waves++;
      const width = page?.width(apps, start, FANOUT) ?? FANOUT;
      const batch = apps.slice(start, start + width);
      const waves = 1 + Math.ceil((apps.length - start - batch.length) / FANOUT);
      // Reserve time for later products if the first group is slow.
      const slice = Math.min(left, Math.max(500, Math.floor(left / waves)));
      const signal = waves === 1 ? deadline : AbortSignal.timeout(slice);
      const wave = directoryPage.listing ??
        (deps.enterprise && batch.length > 1 ? discoveryWave(deps.accounts, token, signal) : undefined);
      const rows = await parallelMap(batch, FANOUT, async (app) => {
        try {
          const listing = await appTools(token, app, { signal, wave, counts, confirm, independent: run?.mode === "inventory" });
          if (typeof only !== "object") return listing;
          const requested = only.get(app.id)!;
          return listing.filter(tool => requested.has(tool.name));
        } catch (err) {
          log({ event: "mcp.app_unavailable", org: caller.org.id, app: app.id, op: "tools/list", reason: reason(err) });
          return null;
        }
      });
      for (let i = 0; i < batch.length; i++) {
        const app = batch[i]!;
        const row = rows[i];
        const cost = row?.reduce((sum, tool) => sum + weight(tool), 0) ?? 0;
        if (cost > remaining && start + i > 0) {
          // Resume before this app, so the memory budget cannot starve
          // every product after it in the directory.
          next = apps[start + i - 1]!.id;
          break waves;
        }
        if (!row || cost > remaining) {
          unavailable.push(app.name);
          continue;
        }
        remaining -= cost;
        totals.tools += row.length;
        if (page) {
          const index = start + i;
          if (page.add(app, row, apps[index - 1]?.id ?? after, index + 1 < apps.length)) break waves;
          continue;
        }
        const declarations = new Map(app.tools?.map((t) => [t.name, t]));
        const fields = mcpInputFieldLookup(app.inputLimits);
        const ref = { id: app.id, name: app.name, requireChangeReview: app.requireChangeReview, changeApproval: app.changeApproval };
        for (const tool of row) {
          const declaration = declarations.get(tool.name);
          // Always check the individual tool as well, including on a
          // cache hit. The fallback applies only to legacy open listings.
          if (effect && (declaration?.effect ?? "destructive") !== effect) continue;
          tools.push({ name: federatedToolName(app.id, tool.name), app: ref, tool, declaration,
            restrictedInputs: fields?.(declaration) });
        }
      }
      start += batch.length;
    }
    const cursor = page?.next(next);
    totals.unavailable += unavailable.length;
    setSpanAttributes({
      "admetos.catalog.apps": totals.apps, "admetos.catalog.tools": totals.tools,
      "admetos.catalog.unavailable": totals.unavailable, "admetos.catalog.more": !!next || !!cursor,
      "admetos.catalog.hits": counts.hits, "admetos.catalog.joined": counts.joined,
      "admetos.catalog.loads": counts.loads, "admetos.catalog.busy": counts.busy,
      "admetos.catalog.bytes": counts.received ?? 0, "admetos.catalog.pressure": counts.pressure ?? 0,
      "admetos.catalog.waves": totals.waves, "admetos.catalog.windows": totals.windows,
    });
    return { tools, unavailable, next, cursor, budget: directoryPage.budget, exact: typeof only === "object" ? apps : undefined };
  }

  async function listAll(caller: Caller, token: string, position: ListPosition, display: boolean) {
    // With grouped, reusable lists, consume leading cache hits before
    // starting another six-product exchange. A key redeemed to a different
    // token on every page can reuse only its verified credential partition.
    const reuseBatch = listCacheMs > 0 && deps.accounts.exchangeDiscovery && (perCredential || !redeemedKeys.has(caller));
    const page = nativePage(position, agentRuns.has(caller) ? runTools : display ? displayTools : coreTools, TOOLS_PAGE_SIZE, !!deps.enterprise,
      reuseBatch ? app => !metadata.requiresFresh(app.id) && lists.fresh(app[CACHE_KEY]!) : undefined, display);
    const { unavailable, cursor } = await federated(caller, token, undefined, position.after, page);
    if (page.omitted) log({ event: "mcp.tool_name_unlisted", org: caller.org.id, count: page.omitted });
    return {
      tools: page.tools,
      ...(cursor ? { nextCursor: cursor } : {}),
      ...(unavailable.length ? { _meta: { "com.admetos/unavailable": unavailable } } : {}),
    };
  }

  async function callTool(caller: Caller, token: string, params: Record<string, unknown>, intent: "read" | "any" = "any",
      ifReadMatches?: string, change?: McpChangeRequest): Promise<CallOutcome> {
    const name = typeof params.name === "string" ? params.name : "";
    const split = deps.enterprise ? resolveMcpName(name) : splitFederatedToolName(name);
    const unknown = { error: { code: -32602, message: `Unknown tool: ${name}` } };
    if (!split) return unknown;
    if (guardedPerson(caller) && (intent !== "read" || change || typeof ifReadMatches !== "string")) return unknown;
    const resolved = ifReadMatches !== undefined && intent === "read" && deps.accounts.resolveReads
      ? await directory(caller, token, new Map([[split.appId, new Set([split.tool])]]), undefined, "read", undefined, true)
      : undefined;
    const app = (resolved?.apps ?? await catalog(caller, token, split.appId)).find((a) => a.id === split.appId);
    if (!app || !accessible(app, split.tool)) return unknown;
    const approved = declaration(app, split.tool);
    if (agentRuns.has(caller) && (intent !== "read" || change || !runProduct(caller, app) ||
        !approved || !mcpReadRow(app.id, approved, "agent"))) return unknown;
    if (app.requireChangeReview && !isMcpRead(approved) && !change) {
      return { error: { code: -32602, message: "This connection requires a matching previewChange on admetos_describe and submission through admetos_change. Nothing was run." } };
    }
    if (change && (!eligibleChange(caller, app, approved) || fixedInputs.has(caller))) return unknown;
    if (change && approved && !withinLimits(app, approved, params.arguments)) {
      return { error: { code: -32602, message: "This connection restricts change inputs. Stop and review the selected values in Accounts." } };
    }
    // Only installed, current, explicitly scoped reads can pass this route.
    // Accounts later rechecks the live authority before signing the call.
    if (intent === "read" && (!deps.enterprise || app.protocolVersion !== MCP_STATELESS_VERSION ||
        !approved?.access?.scopes.length || !admitsTool(approved, app.scopes, caller.kind, caller.org.role) || !isMcpRead(approved))) {
      return { error: { code: -32602, message: "This connection does not offer that product read. Nothing was run." } };
    }
    if (!deps.enterprise) setSpanAttributes({ "admetos.app": app.id });
    // Only a tool the caller would see listed may be called.
    let tools: Tool[];
    try {
      tools = await appTools(token, intent === "read" ? readListing(app, split.tool) : app,
        { confirm: ifReadMatches !== undefined, wave: resolved?.listing, changeName: change && split.tool });
    } catch (err) {
      log({ event: "mcp.app_unavailable", org: caller.org.id, app: app.id, op: "tools/list", reason: reason(err) });
      return unavailable(app, true);
    }
    const listed = tools.find((tool) => tool.name === split.tool);
    if (!listed) return unknown;
    if (ifReadMatches !== undefined && (intent !== "read" || !approved ||
        ifReadMatches !== await readGuard(caller, app, approved, listed))) {
      return { error: { code: -32602, message: "The read no longer matches this check. Inspect it again before proceeding. Nothing was run." } };
    }
    if (params.arguments !== undefined && !record(params.arguments)) return { error: { code: -32602, message: "Expected object arguments" } };
    const args = record(params.arguments) ? { ...params.arguments } : {};
    const write = approved?.effect !== "read";
    // A mandate the agent names (ADR 0040): passed on as a claim, which Govern checks against the grant.
    const meta = params._meta && typeof params._meta === "object" ? (params._meta as Record<string, unknown>) : {};
    if (agentRuns.has(caller) && (write || meta[MANDATE_META] !== undefined || meta[IDEMPOTENCY_META] !== undefined ||
        meta[IF_MATCH_META] !== undefined || args[NATIVE_OPERATION_KEY] !== undefined || args.idempotencyKey !== undefined)) {
      return { error: { code: -32602, message: "This agent run admits only product reads without change controls." } };
    }
    if (returnsCredential(approved) && !acceptsCredentials(meta)) {
      return { error: { code: -32602, message: "This client does not accept credentials. Nothing was run." } };
    }
    let mandate: string | undefined;
    if (meta[MANDATE_META] !== undefined) {
      const parsed = MandateId.safeParse(meta[MANDATE_META]);
      if (!parsed.success) return { error: { code: -32602, message: `${MANDATE_META} must be a mandate id (mnd_…).` } };
      if (deps.enterprise && approved && mcpApprovalFor(app.changeApproval, approved)) {
        return { error: { code: -32602, message: "This change requires independent approval. Remove the mandate and review a new intent." } };
      }
      mandate = parsed.data;
    }
    // An idempotency key the caller names (ADR 0054): passed on to the app as it came, so an app can tell a repeat.
    const keys = [meta[IDEMPOTENCY_META]];
    if (deps.enterprise && write) {
      keys.push(args[NATIVE_OPERATION_KEY], args.idempotencyKey);
      delete args[NATIVE_OPERATION_KEY];
    }
    const supplied = new Set(keys.filter(v => v !== undefined));
    if (supplied.size > 1) return { error: { code: -32602, message: "Use the same idempotency key throughout this call." } };
    const idem = supplied.values().next().value;
    if (deps.enterprise && write && idem === undefined) return { error: { code: -32602, message: "Writes require a stable idempotencyKey. Nothing was run." } };
    if (idem !== undefined && (typeof idem !== "string" || !IDEMPOTENCY_KEY.test(idem))) {
      return { error: { code: -32602, message: `${IDEMPOTENCY_META} must be 1 to 200 of A-Z a-z 0-9 . _ : -` } };
    }
    // A gateway client can own the idempotency key without asking the model
    // to invent a second key. Supply the native key before policy and hashing.
    if (deps.enterprise && write && typeof idem === "string" && args.idempotencyKey === undefined &&
        suppliesKey(listed)) {
      args.idempotencyKey = idem;
    }
    if (deps.enterprise && !argumentNamesMatch(listed.inputSchema, args)) {
      return { error: { code: -32602, message: "Check required and unknown arguments with admetos_describe. Nothing was run." } };
    }
    if (fixedInputs.has(caller) && (write || idem !== undefined || mandate !== undefined ||
        !await approvedInput(caller, app, split.tool, args))) {
      return { error: { code: -32602, message: agentRuns.has(caller) ? "This agent run requires the reviewed arguments. Nothing was run."
        : "This key requires the reviewed read arguments. Nothing was run." } };
    }
    let review: ChangeReview | undefined;
    if (change) {
      review = approved && await changeReview(deps.issuer, origin, principalForChange(caller), app, approved, listed, tools, change.idempotencyKey);
      if (!review || (await changeCondition(review, change, mcpChangeDeadline(change.ifChangeMatches))).ifChangeMatches !== change.ifChangeMatches ||
          !await unsubmitted(caller, app, split.tool, change.idempotencyKey) || !conditionCurrent(change.ifChangeMatches, now())) {
        return { error: { code: -32602, message: "The change review, time window or operation state could not be confirmed. Stop and check the original intent." } };
      }
    }
    if (review && change?.requireApprovalCheck) {
      review.approval = { binding: await mcpApprovalBinding(change), salt: crypto.randomUUID() };
    }
    // Reusing untrusted fields is a new observation. A timestamp supplied
    // by the client cannot age this action out of the workspace window.
    if (review && change?.untrustedInput) {
      const { app, tool } = change.untrustedInput;
      review.source = { app, tool };
    }
    const problem = review?.source ? await markInput(caller, { ...review.source, since: new Date(now()).toISOString() })
      : await markInput(caller, meta[UNTRUSTED_INPUT_META]);
    if (problem) return problem;
    // Nothing is forwarded until the decision point allows it (ADR 0025).
    const served = new Set(tools.map((tool) => tool.name));
    const gate = await checkPolicy(caller, app, split.tool, args, (name) => served.has(name), mandate, undefined, idem, intent, review);
    if ("allowed" in gate) return forward(token, caller, app, split.tool, args, gate.allowed, idem, (name) => served.has(name), false,
      review ? { [MCP_DEFINITION_META]: review.definition } : {});
    return gate;
  }

  async function markInput(caller: Caller, value: unknown): Promise<CallOutcome | undefined> {
    // Untrusted input the caller says it already holds (ADR 0071): recorded as the gateway's own label before
    // the check, so policy sees it. It can only add a label; one dated in the future counts from now.
    if (value !== undefined) {
      const parsed = TaintLabel.safeParse(value);
      if (!parsed.success) return { error: { code: -32602, message: `${UNTRUSTED_INPUT_META} must be a taint label {since, app, tool}.` } };
      const since = Math.min(Date.parse(parsed.data.since), now());
      try {
        await taint.mark(taintKey(policyPrincipal(caller)), { ...parsed.data, since: new Date(since).toISOString() });
      } catch (err) {
        log({ event: "mcp.taint_unrecorded", org: caller.org.id, app: parsed.data.app, tool: parsed.data.tool, principal: caller.kind, reason: reason(err) });
        return { error: { code: POLICY_UNAVAILABLE, message: "Refused: the policy check could not be made. Nothing was run; try again shortly.", data: { reasons: [{ code: "policy.unavailable" }] } } };
      }
    }
    return undefined;
  }

  function operationFor(caller: Caller, app: CatalogApp, tool: string, key: string) {
    return operationId(caller.org.id, policyPrincipal(caller), app.id, tool, key);
  }

  /** Reserve only after policy and token exchange, immediately before a
   * mutation. Two different approvals for the same intent still share one
   * reservation. A lost response cannot re-open it. */
  async function admit(caller: Caller, app: CatalogApp, tool: string, args: Record<string, unknown>, key: string | undefined, ifMatch: unknown) {
    if (!deps.enterprise || declaration(app, tool)?.effect === "read") return {};
    if (!key || !deps.operations) return { refused: fail("The operation cannot be recorded. Nothing was sent.") };
    try {
      const [id, digest] = await Promise.all([operationFor(caller, app, tool, key), mcpDigest({ args, ifMatch })]);
      const outcome = await deps.operations.reserve(id, digest);
      setSpanAttributes({ "admetos.mcp.reservation": outcome });
      if (outcome === "start") return { id, digest };
      log({ event: "mcp.operation_duplicate", app: app.id, tool, outcome });
      if (outcome === "conflict") return { refused: fail("This operation key covers different arguments. Inspect the original operation.") };
      if (outcome === "complete") return { refused: fail("This action already completed. Read its current state in the product.") };
      return { refused: fail("This action was submitted. Its outcome is unresolved. Reconcile in the product before taking further action.") };
    } catch {
      setSpanAttributes({ "admetos.mcp.reservation": "unavailable" });
      log({ event: "mcp.operation_unavailable", app: app.id, tool });
      return { refused: fail("The operation registry is unavailable. This request was not dispatched.") };
    }
  }

  async function acknowledge(admission: { id?: string; digest?: string }, raw: unknown) {
    if (!admission.id || !admission.digest || !record(raw) || raw.isError === true) return;
    try {
      await deps.operations!.complete(admission.id, admission.digest);
    } catch {
      // Keep the original answer and the submitted reservation. Never
      // replace a successful product result with an invitation to retry.
      log({ event: "mcp.operation_unacknowledged", operation: admission.id });
    }
  }

  /**
   * An app's answer on its way to the caller, scrubbed (ADR 0075): the
   * downstream token the gateway called it with and the caller's own token
   * (`known`, the only secrets the gateway holds), then credential shapes. A
   * credential issuer may return its minted value, never either bearer.
   * A scrub that changed anything is counted on the span and logged,
   * never with what it replaced.
   */
  function scrubbed(caller: Caller, app: CatalogApp, tool: string, outcome: CallOutcome, known: (string | undefined)[]): CallOutcome {
    const minted = outcome.result !== undefined && returnsCredential(declaration(app, tool));
    const r = scrubToolOutput(outcome, knownSecrets(known), minted);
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

  async function approvedInput(caller: Caller, app: CatalogApp, tool: string, args: Record<string, unknown>) {
    const review = fixedInputs.get(caller);
    if (!review || app.protocolVersion !== MCP_STATELESS_VERSION || !isMcpRead(declaration(app, tool))) return;
    const proof = await mcpFixedReadProof(review.nonce, app.id, tool, args);
    if (proof && ("consent" in review || review.hashes.includes(proof.digest))) return proof;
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
    onBytes?: (bytes: number) => void,
    group?: GroupGrant,
  ): Promise<CallOutcome> {
    const signal = group?.signal ?? AbortSignal.timeout(t.call);
    const callMeta = { ...meta, ...(idempotencyKey ? { [IDEMPOTENCY_META]: idempotencyKey } : {}) };
    const payload = { name: tool, arguments: args, ...(Object.keys(callMeta).length ? { _meta: callMeta } : {}) };
    const params = app.protocolVersion ? statelessParams(payload) : payload;
    const headers = receiptHeaders(receipt);
    // Recompute after policy. A changed request cannot reuse a proof from
    // admission. Accounts checks the exact slot and the product checks bytes.
    const constrained = fixedInputs.has(caller);
    if (agentRuns.has(caller) && (!headers || !runProduct(caller, app) || quiet || Object.keys(callMeta).length ||
        !isMcpRead(declaration(app, tool)))) {
      return { error: { code: -32602, message: "The agent read could not be confirmed. Nothing was run." } };
    }
    const fixedInput = constrained ? await approvedInput(caller, app, tool, args) : undefined;
    if (constrained && (!fixedInput || !headers || !needsPermit(app) || Object.keys(callMeta).length)) {
      return { error: { code: -32602, message: "The exact input approval could not be confirmed. Nothing was run." } };
    }
    const open = async (fresh: boolean) => {
      if (!group) return downstreamSession(token, app, signal, fresh, {
        params, receipt: headers?.[RECEIPT_ID_HEADER], ...(fixedInput ? { fixedInput } : {}),
        ...(typeof meta[MCP_DEFINITION_META] === "string" ? { definition: meta[MCP_DEFINITION_META] } : {}),
      });
      const { permit, issued } = group;
      // Verify the exact body, fixed-input slot and receipt again at
      // dispatch. These short-lived grants never enter a session cache.
      if (fresh || group.app !== app || !headers || !currentMcpProduct(app) || !isMcpRead(declaration(app, tool)) ||
          permit.purpose !== "call" || permit.effect !== "read" || permit.tool !== tool ||
          canonicalJson(permit.fixedInput ?? null) !== canonicalJson(fixedInput ?? null) ||
          permit.request !== await mcpCallDigest(params, headers[RECEIPT_ID_HEADER])) throw Error("Invalid read grant");
      signal.throwIfAborted();
      return { session: await openScrubbed(app, issued.access_token, token, signal),
        scope: issued.scope, reused: false, secret: issued.access_token };
    };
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
    const admission = await admit(caller, app, tool, args, idempotencyKey, meta[IF_MATCH_META]);
    if (admission.refused) return { result: admission.refused };
    const send = (session: DownstreamSession) => session.request("tools/call", params, headers, signal, onBytes);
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
      await acknowledge(admission, result);
      if (quiet) return { result };
      // Scrub before constructing any persistent inverse from the result.
      result = scrubbed(caller, app, tool, { result }, [opened.secret, token]).result;
      result = await compensated(caller, app, tool, args, result, served ?? (await servedTo(token, app)), receipt?.id);
      const since = new Date(now()).toISOString();
      return (await labelled(caller, app, tool, since)) ?? marked(app, tool, { result }, since);
    } catch (err) {
      if (err instanceof RpcError && quiet) return { error: { code: err.code, message: err.message } };
      if (err instanceof RpcError) {
        const f = await appFailure(caller, app, tool, err, [opened.secret, token]);
        return f.withheld ?? f.outcome;
      }
      // A session that failed at the transport is not offered to the next call.
      forgetSession(app);
      const maybeDelivered = !(err instanceof DownstreamError) || err.maybeDelivered;
      // An undeclared tool counts as destructive, as everywhere else in the gateway.
      const effect = declaration(app, tool)?.effect ?? "destructive";
      if (!maybeDelivered || effect === "read") {
        log({ event: "mcp.app_unavailable", org: caller.org.id, app: app.id, op: "tools/call", reason: reason(err) });
        return unavailable(app, !maybeDelivered);
      }
      const traceId = currentTrace()?.traceId ?? startTrace().traceId;
      const hash = await argumentsHash(args);
      log({ event: "mcp.call_indeterminate", org: caller.org.id, app: app.id, tool, effect, principal: caller.kind, argumentsHash: hash, traceId, hasIdempotencyKey: !!idempotencyKey, reason: reason(err) });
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
  ): Promise<unknown> {
    if (!result || typeof result !== "object" || Array.isArray(result)) return result;
    const r = result as { isError?: unknown; structuredContent?: unknown; _meta?: unknown };
    const meta = productMetadata(r._meta, true);
    const d = declaration(app, tool);
    if (deps.enterprise && receiptId && ReceiptId.safeParse(receiptId).success) meta[MCP_RECEIPT_META] = receiptId;
    if (d?.credential) meta[RETURNS_CREDENTIAL_META] = true;
    const template = d?.credential ? undefined : d?.compensation;
    if (r.isError !== true && d && d.effect !== "read" && template !== undefined && template !== "none") {
      let compensation: JournalEntry["compensation"];
      if (template === "manual") compensation = { manual: "declared_manual" };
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
      if ("call" in compensation && new TextEncoder().encode(JSON.stringify({ call: compensation.call, observe })).length > MAX_JOURNAL_CALL_BYTES) {
        compensation = { manual: "too_large" };
        observe = undefined;
      }
      meta[COMPENSATION_META] = "call" in compensation ? compensation.call : "manual";
      const entry = await journaled(caller, app, tool, compensation, receiptId, observe);
      if (entry) meta[JOURNAL_META] = entry;
    }
    const rest = { ...(result as Record<string, unknown>) };
    delete rest._meta;
    return Object.keys(meta).length > 0 ? { ...rest, _meta: meta } : rest;
  }

  /** Write one journal entry; its id, or undefined when there is no journal or it could not be written (the call stands). */
  async function journaled(caller: Caller, app: CatalogApp, tool: string, compensation: JournalEntry["compensation"], receiptId?: string, observe?: JournalEntry["observe"]): Promise<string | undefined> {
    if (!deps.journal) return undefined;
    const agentId = caller.kind === "agent" ? agentIdFromSubject(caller.sub) : null;
    const at = now();
    const entry: JournalEntry = {
      id: randomJournalId(),
      orgId: caller.org.id,
      principal: { kind: caller.kind, sub: caller.sub, id: agentId ?? caller.sub },
      destination: await destinationDigest(app),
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
  async function servedTo(token: string, app: CatalogApp): Promise<(tool: string) => boolean> {
    try {
      const names = new Set((await appTools(token, app)).map((t) => t.name));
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
    const next = withLabel({ ...box, _meta: productMetadata(box._meta) }, label);
    const error = { ...outcome.error };
    delete error.data;
    return { ...outcome, error: Object.keys(next).length > 0 ? { ...error, data: next } : error };
  }

  /** Preserve product namespaced data on results and errors, never
   * transport, client UI or gateway control fields. Only results can carry
   * the record version used for a conditional reversal. */
  function productMetadata(value: unknown, allowEtag = false) {
    const meta = record(value) ? { ...value } : {};
    for (const key of Object.keys(meta)) {
      if (allowEtag && key === ETAG_META) continue;
      if (/^(?:com\.admetos|io\.modelcontextprotocol|openai|ui)(?:\/|$)/i.test(key)) delete meta[key];
    }
    return meta;
  }

  /** `o` with `_meta[UNTRUSTED_OUTPUT_META]` set to `label`, or removed; an `_meta` left empty is dropped. */
  function withLabel(o: Record<string, unknown>, label: TaintLabel | undefined): Record<string, unknown> {
    const meta = o._meta && typeof o._meta === "object" && !Array.isArray(o._meta) ? { ...(o._meta as Record<string, unknown>) } : {};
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
    // A decision echoes a trace, not the entire action. Give each live
    // enterprise question its own correlation value, even for siblings
    // in a group and even when the host supplied a traceparent.
    const traceId = deps.enterprise ? startTrace().traceId : currentTrace()?.traceId ?? startTrace().traceId;
    const principal = policyPrincipal(caller);
    principal.scopes = principal.scopes.filter((s) => app.scopes.includes(s));
    // The label is the gateway's own record (ADR 0040); a store that cannot answer fails the check closed.
    const label = await taint.get(taintKey(principal));
    return {
      version: POLICY_VERSION,
      principal,
      action: await toolAction(app.id, tool, declaration(app, tool), args),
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

  /** Both fresh admissions and approval rechecks require a decision
   * consistent with the facts the gateway can verify independently. */
  async function livePolicy(request: PolicyRequest) {
    if (!deps.policy) throw new PolicyUnavailable("no decision point is configured");
    const signal = AbortSignal.timeout(t.policy);
    try {
      const answer = await Promise.race([
        deps.policy.decide(request, signal),
        new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new PolicyUnavailable("timed out")), { once: true })),
      ]);
      if (deps.enterprise && !mcpPolicyDecisionMatches(request, answer)) {
        throw new PolicyMismatch("inconsistent decision or approval requirements");
      }
      return answer;
    } catch (error) {
      if (error instanceof PolicyMismatch) log({ event: "mcp.policy_mismatch", failed: "closed" });
      throw error;
    }
  }

  /** The decision point's answer, or undefined when none could be had. Never cached: for the re-check before a held call runs. */
  async function decideNow(request: PolicyRequest): Promise<PolicyDecision | undefined> {
    try {
      return await livePolicy(request);
    } catch (err) {
      setSpanAttributes({ "admetos.mcp.policy": "unavailable" });
      log({ event: "mcp.policy_unavailable", org: request.principal.org.id, app: request.action.app, tool: request.action.tool, failed: "closed", reason: err instanceof PolicyUnavailable ? err.message : reason(err) });
      return undefined;
    }
  }

  async function checkPolicy(
    caller: Caller,
    app: CatalogApp,
    tool: string,
    args: Record<string, unknown>,
    served: (tool: string) => boolean,
    mandate?: string,
    compensates?: PolicyContext["compensates"],
    idempotencyKey?: string,
    intent: "read" | "any" = "any",
    review?: ChangeReview,
  ): Promise<CallOutcome | { allowed: { id: string } }> {
    const agentId = caller.kind === "agent" ? agentIdFromSubject(caller.sub) : null;
    const base = { org: caller.org.id, app: app.id, tool, principal: caller.kind, ...(agentId ? { agent: agentId } : {}) };
    let request: PolicyRequest;
    try {
      request = await policyRequest(caller, app, tool, args, { ...(mandate ? { mandate } : {}), ...(compensates ? { compensates } : {}) });
    } catch (err) {
      setSpanAttributes({ "admetos.mcp.policy": "unavailable" });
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
    let decision: PolicyDecision | undefined = deps.enterprise ? undefined : decisions.get(request);
    const cached = Boolean(decision);
    if (!decision) {
      try {
        decision = await livePolicy(request);
      } catch (err) {
        setSpanAttributes({ "admetos.mcp.policy": "unavailable" });
        log({ event: "mcp.policy_unavailable", ...base, failed: "closed", reason: err instanceof PolicyUnavailable ? err.message : reason(err) });
        if (metered) deps.meters!.decided(metered, "unavailable");
        deps.decisions?.decided({ orgId: caller.org.id, principal: { kind: caller.kind, id: agentId ?? caller.sub }, action: request.action, decision: undefined, traceId });
        return {
          error: { code: POLICY_UNAVAILABLE, message: "Refused: the policy check could not be made. Nothing was run; try again shortly.", data: { reasons: [{ code: "policy.unavailable" }], traceId } },
        };
      }
      if (!deps.enterprise) decisions.set(request, decision);
    }
    const remote = decision.decision;
    const minimum = mcpApprovalFor(app.changeApproval, request.action);
    decision = withChangeApproval(decision, minimum, request.action.argumentsHash);
    if (!decision) {
      setSpanAttributes({ "admetos.mcp.policy": "unavailable" });
      log({ event: "mcp.policy_unavailable", ...base, failed: "closed", reason: "unrepresentable approval requirements" });
      if (metered) deps.meters!.decided(metered, "unavailable");
      deps.decisions?.decided({ orgId: caller.org.id, principal: { kind: caller.kind, id: agentId ?? caller.sub }, action: request.action, decision: undefined, traceId });
      return { error: { code: POLICY_UNAVAILABLE, message: "The full approval requirements could not be established. Nothing was run." } };
    }
    setSpanAttributes({ "admetos.mcp.policy": decision.decision });
    log({ event: "mcp.policy_decision", ...base, decision: decision.decision, reasons: decision.reasons.map((r) => r.code), receipt: decision.receipt.id, cached,
      ...(minimum && { remote, minimum }) });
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
    if (intent === "read") {
      // A read-only host must never start an approval workflow or enqueue
      // work. Keep the policy decision in the authorized audit trail.
      if (metered) deps.meters!.decided(metered, "require_approval", 0);
      deps.decisions?.decided(logged);
      return { error: { code: POLICY_DENIED, message: "This read needs approval. No approval was opened and nothing was run." } };
    }
    // Needs approval: hold the exact call behind a handle while Govern collects the approvals (ADR 0026).
    const held = await hold(caller, app, tool, args, request, decision, idempotencyKey, review);
    // People are asked only when the approval was opened; a call that could not be held asks nobody.
    if (metered) deps.meters!.decided(metered, "require_approval", "approval" in held && held.approval ? askedOfPeople(decision) : 0);
    deps.decisions?.decided({ ...logged, ...("approval" in held && held.approval ? { held: { handle: held.approval.id, expiresAt: held.approval.expiresAt } } : {}) });
    if ("refused" in held) return held.refused;
    const pending: PendingApproval = {
      status: "pending_approval",
      ...(review?.approval && held.approval && { requiresApprovalCheck: true as const }),
      tool: federatedToolName(app.id, tool),
      reasons: decision.reasons,
      obligations: decision.obligations,
      argumentsHash: request.action.argumentsHash,
      receipt: decision.receipt,
      traceId: decision.traceId,
      ...(held.approval ? { approval: held.approval } : {}),
    };
    const text = held.approval
      ? review?.approval
        ? `Held for approval (${codes}). Nothing has run. Only the original host can resume this request after checking approval.`
        : `Held for approval (${codes}). Nothing has run. Follow it with admetos_approval and id ${held.approval.id}. Use mode status to check it. Use mode execute only to run the approved action.`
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
    tool: string,
    args: Record<string, unknown>,
    request: PolicyRequest,
    decision: PolicyDecision,
    idempotencyKey?: string,
    review?: ChangeReview,
  ): Promise<{ approval?: NonNullable<PendingApproval["approval"]>; why?: string } | { refused: CallOutcome }> {
    if (!deps.waitpoints || !deps.approvals) return { why: "approvals are not available on this connection" };
    const canonical = canonicalJson(args);
    if (new TextEncoder().encode(canonical).length > MAX_HELD_ARGUMENTS_BYTES) return { why: `its arguments are over ${MAX_HELD_ARGUMENTS_BYTES} bytes, too large to hold` };
    const handle = newHandle();
    const obligations = decision.obligations.filter((o): o is ApprovalObligation => o.type === "approval");
    if (!obligations.length || obligations.some(o => o.argumentsHash !== request.action.argumentsHash)) {
      return { refused: { error: { code: POLICY_UNAVAILABLE, message: "The approval requirements do not match this action. Nothing was run." } } };
    }
    const expiresAt = new Date(now() + heldTtlMs).toISOString();
    const agentId = caller.kind === "agent" ? agentIdFromSubject(caller.sub) : null;
    const call: HeldCall = {
      handle,
      orgId: caller.org.id,
      principal: { kind: caller.kind, sub: caller.sub, id: agentId ?? caller.sub },
      authority: {
        connection: await connectionId(caller, review),
        ...(review ? { review } : {}),
        destination: await destinationDigest(app),
        declaration: await tokenDigest(canonicalJson(declaration(app, tool) ?? null)),
        scopes: [...app.scopes],
      },
      ...(idempotencyKey ? { idempotencyKey } : {}),
      app: app.id,
      tool,
      arguments: canonical,
      argumentsHash: request.action.argumentsHash,
      request,
      obligations,
      receipt: decision.receipt,
      traceId: decision.traceId,
      createdAt: new Date(now()).toISOString(),
      expiresAt,
      status: "held",
    };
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
      const result = await deps.approvals.open({ handle, request, obligations, receipt: decision.receipt, expiresAt }, AbortSignal.timeout(t.approvals));
      const opened = approvalEvidence(call, result, now());
      if (!opened || (opened.status !== "pending" && opened.status !== "approved")) throw Error("Unconfirmed approval");
    } catch (err) {
      await deps.waitpoints.finish(handle, { status: "held" }, { status: "ended", reason: "unavailable" }).catch(() => undefined);
      return unavailableNow(`govern: ${reason(err)}`);
    }
    log({ event: "mcp.call_held", ...base, receipt: decision.receipt.id, approvals: obligations.map((o) => o.count), expiresAt });
    return { approval: { id: handle, url: `${origin}/${caller.org.slug}/approvals/${handle}`, expiresAt } };
  }

  // ---- following a held call ----------------------------------------------

  /**
   * Where a held call stands, and the one place it runs. Only the principal
   * that asked may follow it. A held call runs only when Govern says its
   * approvals are given, the arguments still hash to what was approved, and a
   * fresh decision either allows it or asks only for approvals the recorded
   * votes already satisfy; then the stored arguments run, once.
   */
  async function followApproval(caller: Caller, token: string, args: Record<string, unknown>, run: boolean,
    undoCheck?: { id: string; etag?: string }, acceptCredential = true, checked?: CheckedFollow): Promise<ToolResult> {
    // A guarded follower can observe lifecycle state or receive a fresh
    // result from its own successful claim. Never replay product content.
    const includeResult = run && !checked;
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
    const missing = () => fail(`No held call is named ${handle}.`);
    if (!held || held.handle !== handle || held.orgId !== caller.org.id || held.principal.sub !== caller.sub || held.principal.kind !== caller.kind ||
        !held.authority || held.authority.connection !== await connectionId(caller, held.authority.review)) return missing();
    const review = held.authority.review;
    if (checked && !await matchesHeldChange(held, checked.request)) return missing();
    if (review?.approval && run && !checked) return fail("This action requires its original host and a fresh approval check. Nothing was run.");
    // Check live authority even for a completed call, a status GET or an
    // already approved handle. A narrower connection cannot consume it.
    const [app] = await catalog(caller, token, held.app);
    if (!app || !accessible(app, held.tool) || held.authority.destination !== await destinationDigest(app) ||
        !held.authority.scopes.every((s) => app.scopes.includes(s))) return missing();
    const changed = held.authority.declaration !== await tokenDigest(canonicalJson(declaration(app, held.tool) ?? null));
    if (changed && (held.status !== "held" || !run)) return missing();
    if (run && app.requireChangeReview && !review && !isMcpRead(declaration(app, held.tool))) {
      return fail("The connection now requires reviewed changes. This action cannot run here. Check its status and contact the workspace administrator.");
    }
    if (run && !acceptCredential && returnsCredential(declaration(app, held.tool))) {
      return fail("This client does not accept credentials. Nothing was run.");
    }
    if (run && held.request.context.compensates && held.request.context.compensates.call !== undoCheck?.id) {
      return fail("Follow this approval with admetos_undo and the original journal id. The record must be checked again.");
    }
    const base = { org: held.orgId, app: held.app, tool: held.tool, principal: held.principal.kind, handle, traceId: held.traceId };
    if (!deps.enterprise) setSpanAttributes({ "admetos.app": held.app });

    if (held.status === "running") {
      if (now() - (held.runningSince ?? 0) <= t.call + 5000) return heldView(includeResult, held, "running");
      // The run never reported back. It may or may not have reached the app, so it is never tried again.
      // Only the run this follower saw: if it finished or was reclaimed meanwhile, that one reports.
      const gaveUp = await deps.waitpoints.finish(handle, { status: "running", runningSince: held.runningSince }, { status: "failed", reason: "interrupted" });
      held = gaveUp.call ?? held;
      if (gaveUp.finished) await report(held, { outcome: "failed", reason: "interrupted" });
    }
    if (held.status !== "held") {
      const interruption = checked && held.status === "failed" && held.reason === "interrupted";
      return heldView(includeResult, held, interruption ? "interrupted" : undefined);
    }
    const agentHeld = held.principal.kind === "agent" ? held.principal.id : undefined;
    if (now() >= Date.parse(held.expiresAt)) {
      const r = await endHeld(held, "expired");
      // Metered by the follower that ended it, so a lapse counts once however many followers race.
      if (r.ended && agentHeld) deps.meters?.lapsed(held.orgId);
      return heldView(includeResult, r.call);
    }

    let state: ApprovalState | null;
    try {
      state = await deps.approvals.state(held.orgId, handle, AbortSignal.timeout(t.approvals));
    } catch (err) {
      log({ event: "mcp.approvals_unavailable", ...base, reason: reason(err) });
      return heldView(includeResult, held, "pending", "Govern could not be reached; nothing was run. Try again shortly.");
    }
    if (!state) return heldView(includeResult, await end(held, "unknown"));
    const evidence = approvalEvidence(held, state, now());
    if (!evidence) return heldView(includeResult, await end(held, "mismatch"));
    state = evidence;
    if (state.status === "pending") return heldView(includeResult, held, "pending", undefined, state);
    if (state.status !== "approved") {
      const r = await endHeld(held, state.status === "denied" ? "denied" : state.status === "expired" ? "expired" : "ended");
      if (r.ended && agentHeld && state.status === "denied") deps.meters?.answered(held.orgId, answerSeconds(held, state, now()));
      if (r.ended && agentHeld && state.status === "expired") deps.meters?.lapsed(held.orgId);
      return heldView(includeResult, r.call);
    }
    if (checked && !await approvedComparison(held, state, checked, now())) {
      return fail("The approval evidence has changed or expired. Nothing was run. Inspect the original request.");
    }
    if (!run) return heldView(includeResult, held, "approved", review?.approval
      ? "Approved. Resume only through the original host with a current check."
      : "Approved. Call admetos_approval with this id and mode execute to run it.", state);

    // Approved. Re-check against the installation as it is now and the stored arguments, never the cache.
    const stored = JSON.parse(held.arguments) as Record<string, unknown>;
    if ((await argumentsHash(stored)) !== held.argumentsHash) return heldView(includeResult, await end(held, "mismatch"));
    if (changed) return heldView(includeResult, await refuse(held, "policy_changed"));
    const tools = await appTools(token, app, { changeName: review && held.tool }).catch(() => undefined);
    if (!tools) return heldView(includeResult, held, "approved", "The product catalog is unavailable. Nothing was run. Check its status before proceeding.", state);
    if (review) {
      const approved = declaration(app, held.tool);
      const current = tools.find(t => t.name === held.tool);
      const key = held.idempotencyKey;
      const observed = current && key && eligibleChange(caller, app, approved) && withinLimits(app, approved, stored) &&
        await changeReview(deps.issuer, origin, principalForChange(caller), app, approved, current, tools, key);
      if (!observed || fixedInputs.has(caller) || undoCheck || observed.pin !== review.pin || observed.definition !== review.definition ||
          !await unsubmitted(caller, app, held.tool, key!)) return heldView(includeResult, await refuse(held, "policy_changed"));
      if (review.source && await markInput(caller, { ...review.source, since: new Date(now()).toISOString() })) {
        return fail("The input source could not be recorded. Check approval status before proceeding.");
      }
    }
    const served = new Set(tools.map(t => t.name));
    if (!served.has(held.tool)) return missing();
    let request: PolicyRequest;
    try {
      // An inverse held on an undo is re-checked as taking back the same call.
      const compensates = held.request.context.compensates;
      // A hold never consumes a mandate. On recheck, require the votes
      // to cover the fresh decision without requesting any budget.
      request = await policyRequest(caller, app, held.tool, stored, { approval: handle, ...(compensates ? { compensates } : {}) });
    } catch (err) {
      setSpanAttributes({ "admetos.mcp.policy": "unavailable" });
      log({ event: "mcp.policy_unavailable", ...base, failed: "closed", reason: `taint label unreadable: ${reason(err)}` });
      return heldView(includeResult, held, "approved", "The policy check could not be made; nothing was run. Try again shortly.", state);
    }
    const remote = await decideNow(request);
    if (!remote) return heldView(includeResult, held, "approved", "The policy check could not be made. Nothing was run. Check again later.", state);
    const minimum = mcpApprovalFor(app.changeApproval, request.action);
    const decision = withChangeApproval(remote, minimum, request.action.argumentsHash);
    if (!decision) return heldView(includeResult, await refuse(held, "policy_changed", remote.receipt));
    setSpanAttributes({ "admetos.mcp.policy": decision.decision });
    log({ event: "mcp.policy_decision", ...base, decision: decision.decision, reasons: decision.reasons.map((r) => r.code), receipt: decision.receipt.id, recheck: true,
      ...(minimum && { remote: remote.decision, minimum }) });
    const receipt = decision.receipt;
    if (decision.decision === "deny") return heldView(includeResult, await refuse(held, "policy_denied", receipt));
    if (decision.decision === "require_approval") {
      const now_ = decision.obligations.filter((o): o is ApprovalObligation => o.type === "approval");
      const covered = coversCurrentApproval(held, now_, state.votes, request.principal);
      if (!covered) return heldView(includeResult, await refuse(held, "policy_changed", receipt));
    }

    const witness = minimum && await changeApprovalWitness(minimum, held, state.votes, request.principal, now());
    if (minimum && !witness) return heldView(includeResult, await refuse(held, "policy_changed", receipt));

    // Exactly once: only the caller that moves it from held to running sends it.
    const claimTime = now();
    if (checked && (checked.request.mode !== "resume" || !currentMcpApproval(checked.request.ifApprovalMatches, claimTime))) {
      return fail("The approval check expired. Nothing was run.");
    }
    const claimed = await deps.waitpoints.claim(handle, claimTime);
    if (!claimed) return heldView(includeResult, (await deps.waitpoints.get(handle)) ?? held);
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
    let session: Awaited<ReturnType<typeof openSession>>;
    let downstreamSecret: string;
    const idem = undoCheck?.id ?? held.idempotencyKey;
    const meta = { ...(idem ? { [IDEMPOTENCY_META]: idem } : {}), ...(undoCheck?.etag ? { [IF_MATCH_META]: undoCheck.etag } : {}),
      ...(review ? { [MCP_DEFINITION_META]: review.definition } : {}) };
    const payload = { name: held.tool, arguments: stored, ...(Object.keys(meta).length ? { _meta: meta } : {}) };
    const params = app.protocolVersion ? statelessParams(payload) : payload;
    const headers = receiptHeaders(receipt);
    try {
      const call = { params, receipt: headers?.[RECEIPT_ID_HEADER], ...(review ? { definition: review.definition } : {}) };
      const permit = mcpInputsFor(app.inputLimits, held.tool).length ? await mcpLimitedChangePermit(app, call, witness)
        : witness ? await mcpApprovedChangePermit(app, call, witness) : needsPermit(app) ? await mcpPermit(app, call) : undefined;
      const downstream = await deps.accounts.exchange(token, app.id, signal, permit, app);
      downstreamSecret = downstream.access_token;
      session = await openScrubbed(app, downstream.access_token, token, signal);
    } catch (err) {
      if (witness || checked) {
        // Once claimed, never reacquire a credential for this approval.
        // An uncertain exchange could already have committed its audit.
        const done = await deps.waitpoints.finish(handle, { status: "running", runningSince: claimed.runningSince },
          { status: "ended", reason: "approval_unconfirmed" });
        if (done.finished) {
          log({ event: "mcp.held_call_ended", ...base, reason: "approval_unconfirmed" });
          await report(done.call ?? held, { outcome: "refused", reason: "approval_unconfirmed", receipt });
        }
        return heldView(includeResult, done.call ?? claimed);
      }
      // Nothing reached the tool: it may be tried again on the next poll.
      await deps.waitpoints.release(handle);
      log({ event: "mcp.app_unavailable", org: held.orgId, app: app.id, op: "tools/call", handle, reason: reason(err) });
      return heldView(includeResult, held, "approved", `${app.name} is unavailable right now; nothing was run. Try again shortly.`, state);
    }
    const admission = await admit(caller, app, held.tool, stored, idem, undoCheck?.etag);
    try {
      if (admission.refused) outcome = { result: admission.refused };
      else {
        const raw = await session.request("tools/call", params, headers, signal);
        await acknowledge(admission, raw);
        const safe = scrubbed(caller, app, held.tool, { result: raw }, [downstreamSecret, token]).result;
        outcome = { result: await compensated(caller, app, held.tool, stored, safe, (name) => served.has(name), receipt.id) };
        withheld = await labelled(caller, app, held.tool);
      }
    } catch (err) {
      if (!checked && !witness && !admission.id && err instanceof DownstreamError && !err.maybeDelivered) {
        // The app turned the call away before acting on it: as if it never left, so the next poll may try again.
        await deps.waitpoints.release(handle);
        log({ event: "mcp.app_unavailable", org: held.orgId, app: app.id, op: "tools/call", handle, reason: reason(err) });
        return heldView(includeResult, held, "approved", `${app.name} is unavailable right now; nothing was run. Try again shortly.`, state);
      }
      interrupted = !(err instanceof RpcError);
      if (err instanceof RpcError) {
        const f = await appFailure(caller, app, held.tool, err, [downstreamSecret, token]);
        withheld = f.withheld;
        outcome = f.outcome;
      } else outcome = { error: { code: -32603, message: "interrupted" } };
    }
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
    const credential = returnsCredential(declaration(app, held.tool));
    const kept = !checked && !credential && !withheld && new TextEncoder().encode(JSON.stringify(result)).length <= MAX_HELD_RESULT_BYTES;
    const resultHash = await argumentsHash(result);
    const done = await deps.waitpoints.finish(handle, { status: "running", runningSince: claimed.runningSince }, {
      status: failed ? "failed" : "ran",
      ...(interrupted ? { reason: "interrupted" } : {}),
      ...(kept ? { result } : {}),
      resultKept: kept,
      resultHash,
    });
    log({ event: "mcp.held_call_ran", ...base, outcome: failed ? "failed" : "executed", receipt: receipt.id });
    if (!done.finished) {
      // Another follower gave up on this run as interrupted first, and Govern heard that: one outcome per call.
      log({ event: "mcp.held_call_late", ...base, outcome: failed ? "failed" : "executed", recorded: done.call?.status ?? "missing", resultHash });
      if (checked) return fail("The outcome is unconfirmed. Check the operation key.");
      return (withheld?.result ?? result) as ToolResult;
    }
    await report(done.call ?? held, { outcome: failed ? "failed" : "executed", ...(interrupted ? { reason: "interrupted" } : {}), resultHash, receipt });
    if (checked && !credential && !withheld && !interrupted && outcome.result && !admission.refused) {
      checked.delivered = true;
      return result as ToolResult;
    }
    // A minted secret is delivered only to the execution's owner, once.
    if (credential && !withheld) return result as ToolResult;
    return heldView(includeResult, done.call ?? held);
  }

  /** End a call that is still held. A follower that lost the race (it was claimed, ran or ended meanwhile) changes nothing. */
  async function endHeld(held: HeldCall, why: string): Promise<{ call: HeldCall; ended: boolean }> {
    const r = await deps.waitpoints!.finish(held.handle, { status: "held" }, { status: "ended", reason: why });
    if (r.finished) log({ event: "mcp.held_call_ended", org: held.orgId, handle: held.handle, reason: why, traceId: held.traceId });
    return { call: r.call ?? held, ended: r.finished };
  }

  async function end(held: HeldCall, why: string): Promise<HeldCall> {
    return (await endHeld(held, why)).call;
  }

  /** Approved, then not run because the re-check would not allow it. Govern is told, unless another follower got there first. */
  async function refuse(held: HeldCall, why: string, receipt?: { id: string; at: string }): Promise<HeldCall> {
    const r = await endHeld(held, why);
    if (r.ended) await report(r.call, { outcome: "refused", reason: why, ...(receipt ? { receipt } : {}) });
    return r.call;
  }

  async function report(held: HeldCall, outcome: { outcome: "executed" | "failed" | "refused"; reason?: string; resultHash?: string; receipt?: { id: string; at: string } }): Promise<void> {
    const traceId = currentTrace()?.traceId ?? held.traceId;
    try {
      await deps.approvals!.report(held.orgId, held.handle, { ...outcome, traceId }, AbortSignal.timeout(t.approvals));
    } catch (err) {
      // The run is recorded here and in the gateway's log line; Govern's copy can be repaired from it.
      log({ event: "mcp.approvals_unavailable", org: held.orgId, handle: held.handle, op: "report", outcome: outcome.outcome, reason: reason(err) });
    }
  }

  /** What a follower sees. A run returns the tool's own result when it was kept. */
  function heldView(includeResult: boolean, held: HeldCall, status?: string, note?: string, state?: ApprovalState): ToolResult {
    if (includeResult && (held.status === "ran" || held.status === "failed") && held.result !== undefined) return held.result as ToolResult;
    const shown = status ?? (held.status === "ran" ? "executed" : held.status === "failed" ? "failed" : held.status === "ended" ? (held.reason ?? "ended") : held.status);
    const data = {
      id: held.handle,
      status: shown,
      ...(held.authority?.review?.approval && { requiresApprovalCheck: true }),
      tool: federatedToolName(held.app, held.tool),
      argumentsHash: held.argumentsHash,
      expiresAt: held.expiresAt,
      traceId: held.traceId,
      ...(state ? { approvals: approvalProgress(state, held) } : {}),
      ...(held.resultHash ? { resultHash: held.resultHash, resultKept: held.resultKept ?? false } : {}),
      ...(note ? { note } : {}),
    };
    const isError = held.status === "ended" || held.status === "failed";
    return { ...(isError ? { isError: true } : {}), content: [{ type: "text", text: note ?? heldSentence(shown) }], structuredContent: data };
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
  async function undo(caller: Caller, token: string, args: Record<string, unknown>): Promise<ToolResult> {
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
    const own = entry !== undefined && entry.principal.sub === caller.sub;
    if (!entry || entry.orgId !== caller.org.id || (!own && !(caller.kind === "person" && entry.principal.kind === "agent"))) return fail(`No journaled call is named ${id}.`);
    const [app] = await catalog(caller, token, entry.app);
    if (!app || (deps.enterprise && !entry.destination) || (entry.destination && entry.destination !== await destinationDigest(app)) || !accessible(app, entry.tool) ||
        ("call" in entry.compensation && !accessible(app, entry.compensation.call.tool)) ||
        (entry.observe && !accessible(app, entry.observe.call.tool))) return fail(`No journaled call is named ${id}.`);
    if (app.requireChangeReview) return fail("This connection requires reviewed changes. Automatic reversal is disabled. Check the record and seek authorized assistance.");
    await republish(entry);
    if ("manual" in entry.compensation) return undoView(entry, MANUAL_REASONS[entry.compensation.manual]);
    const inverse = entry.compensation.call;
    if (returnsCredential(declaration(app, inverse.tool)) || (entry.observe && returnsCredential(declaration(app, entry.observe.call.tool)))) {
      return undoView(entry, "A person must review this reversal because one of its tools issues credentials.");
    }
    const by = principalOf(caller);
    const of = { kind: entry.principal.kind, id: entry.principal.id };
    const compensates: NonNullable<PolicyContext["compensates"]> = { call: id, principal: of };
    const base = { org: entry.orgId, app: entry.app, tool: entry.tool, inverse: inverse.tool, entry: id, principal: caller.kind, by: by.id, of: of.id };
    if (!deps.enterprise) setSpanAttributes({ "admetos.app": entry.app });

    if (entry.status === "compensating") {
      const since = entry.compensatingSince ?? 0;
      if (now() - since <= t.call + 5000) return undoView(entry);
      // It never reported back and may have reached the app, so it is never run again.
      const gaveUp = await journal.finish(id, since, { status: "failed", reason: "interrupted", eventPending: true });
      entry = gaveUp.entry ?? entry;
      if (gaveUp.finished) await announce(entry);
    }
    if (entry.status === "compensated" || entry.status === "failed") return undoView(entry);
    if (now() >= Date.parse(entry.expiresAt)) return undoView(entry, "This call is past the journal's 30 days and cannot be taken back here.");
    const served = await servedTo(token, app);
    if (!served(inverse.tool)) return undoView(entry, MANUAL_REASONS.not_served);

    // Held for approval on an earlier undo: check the record, then follow that approval, which runs the inverse once when it is given.
    if (entry.status === "held" && entry.approval) {
      // The record version and journal id travel with a held inverse, too.
      const checked = await changedSince(caller, token, app, entry, served, base);
      if (checked.stop) return checked.stop;
      const followed = await followApproval(caller, token, { id: entry.approval }, true, {
        id, ...(entry.observe?.precondition === "etag" && checked.etag ? { etag: checked.etag } : {}),
      });
      const held = await deps.waitpoints?.get(entry.approval).catch(() => undefined);
      if (!held || held.status === "held" || held.status === "running") return followed;
      const claimed = await journal.claim(id, now());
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

    const checked = await changedSince(caller, token, app, entry, served, base);
    if (checked.stop) return checked.stop;
    const gate = await checkPolicy(caller, app, inverse.tool, inverse.arguments, served, undefined, compensates);
    if (!("allowed" in gate)) {
      const pending = (gate.result as { structuredContent?: { approval?: { id?: unknown } } } | undefined)?.structuredContent?.approval?.id;
      if (typeof pending === "string") {
        const holding = await journal.hold(id, pending).catch(() => undefined);
        log({ event: "mcp.compensation_held", ...base, approval: pending, recorded: Boolean(holding) });
        return gate.result as ToolResult;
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
    if (conditional[IF_MATCH_META] && result?.isError === true && (result.structuredContent as { error?: { code?: unknown } } | undefined)?.error?.code === "precondition_failed") {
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

  // ---- the twelve tools every connection gets --------------------------------

  const openUrl = (urn: string) => `${issuer}/l/${urn}`;

  function searchHit(t: IndexedTool, details: boolean) {
    return {
      ...summary(t), ...routeFor(t.app, t.tool.name, t.declaration, t.restrictedInputs),
      ...(details ? searchDetails(t, !!deps.enterprise) : {}),
    };
  }

  /** All conditions, input provenance and policy decisions precede the
   * first action. Each customer request still gets an independent signed
   * exchange, product ACL and labelled result. No distributed rollback. */
  async function readGroup(caller: Caller, token: string, args: Record<string, unknown>, meta: Record<string, unknown>): Promise<ToolResult> {
    if (!deps.enterprise || !deps.accounts.catalogSet) return fail("This gateway does not support guarded read groups.");
    const provenance = meta[UNTRUSTED_INPUT_META];
    const compact = meta[MCP_READ_GROUP_SUMMARY_META];
    const invalid = () => fail("Supply two or three distinct guarded product reads and one shared provenance. No group was run.");
    if ((compact !== undefined && compact !== 1) || !Array.isArray(args.reads) || args.reads.length > MCP_READ_GROUP_LIMIT ||
        (provenance !== undefined && args.untrustedInput !== undefined) || meta[ACCEPT_CREDENTIAL_META] === true ||
        [MANDATE_META, IDEMPOTENCY_META, IF_MATCH_META, "ifReadMatches"].some(k => Object.hasOwn(meta, k))) return invalid();
    const input = McpReadGroupRequest.safeParse(provenance === undefined ? args : { ...args, untrustedInput: provenance });
    if (!input.success) return invalid();
    const { reads, untrustedInput, requireAllTickets } = input.data;
    const request = await mcpReadGroupDigest(input.data);
    const header = { readGroup: MCP_READ_GROUP_VERSION, request } as const;
    const report = (data: McpReadGroup): ToolResult => {
      const label = data.status === "returned" ? mcpReadGroupLabel(data.outcomes) : undefined;
      const text = data.status === "refused" ? "Read group refused before dispatch."
        : data.complete ? "Read group complete." : "Read group incomplete. Check each outcome before proceeding.";
      const responseMeta = {
        ...(label ? { [UNTRUSTED_OUTPUT_META]: label } : {}),
        ...(compact ? { [MCP_READ_GROUP_SUMMARY_META]: 1 } : {}),
      };
      return { content: [{ type: "text", text: compact ? text : JSON.stringify(data) }], structuredContent: data,
        ...(data.complete ? {} : { isError: true }),
        ...(label || compact ? { _meta: responseMeta } : {}) };
    };
    const refused = (reason: "confirmation" | "provenance" | "policy" | "tickets") =>
      report({ ...header, status: "refused", complete: false, reason });
    const names = reads.map(r => r.name);
    const targets = mcpReadTargets(names);
    if (requireAllTickets && !canIssueTogether(targets)) return refused("tickets");
    const { tools, exact, budget } = await federated(caller, token, targets, undefined, "read", discoveryRun(t.list),
      true, requireAllTickets ? names : undefined);
    const verified = await Promise.all(reads.map(async row => {
      const t = tools.find(item => item.name === row.name);
      if (!t || !isMcpRead(t.declaration) || !t.declaration?.access || !searchDetails(t, true).details) return;
      const app = exact?.find(item => item.id === t.app.id);
      const tool = t.tool.name;
      const values = row.arguments ?? {};
      if (!app || !app[ONLY_READS]?.includes(tool) || !accessible(app, tool) ||
          !argumentNamesMatch(t.tool.inputSchema, values) ||
          (fixedInputs.has(caller) && !await approvedInput(caller, app, tool, values)) ||
          row.ifReadMatches !== await readGuard(caller, app, t.declaration, t.tool)) return;
      return { name: row.name, app, tool, values, output: toolOutput(t.declaration) };
    }));
    const ready = verified.filter(member => member !== undefined);
    if (ready.length !== reads.length) return refused("confirmation");
    // Suppress policy traffic when an exact, visible set is already
    // known to be too large. Only the issuer can serialize with a race.
    if (requireAllTickets && (!budget || budget.mode === "no_ticket_limit" ||
        !mcpReadBudgetFits(budget, names.length) ||
        ready.some(({ app }) => deps.routes?.readService?.(app.id) !== app.mcp))) return refused("tickets");
    if (untrustedInput && await markInput(caller, untrustedInput)) return refused("provenance");
    const allowed = await Promise.all(ready.map(async ({ app, tool, values }) => {
      const gate = await checkPolicy(caller, app, tool, values, name => name === tool,
        undefined, undefined, undefined, "read");
      return "allowed" in gate ? ReceiptId.safeParse(gate.allowed.id).data : undefined;
    }));
    if (allowed.some(id => !id) || new Set(allowed).size !== ready.length) return refused("policy");
    // This optional private exchange runs only after *all* policy
    // decisions. A transport or envelope failure must never cause a
    // second exchange. Issuance might already have used a lifetime grant.
    let group: (GroupGrant | null)[] | undefined;
    if (deps.accounts.exchangeGroup) {
      const signal = AbortSignal.timeout(t.call);
      try {
        const targets = await Promise.all(ready.map(async ({ app, tool, values }, i) => {
          const fixedInput = fixedInputs.has(caller) ? await approvedInput(caller, app, tool, values) : undefined;
          if (fixedInputs.has(caller) && !fixedInput) throw Error("Missing read approval");
          const params = statelessParams({ name: tool, arguments: values });
          return { app, permit: await mcpPermit(app, { params, receipt: allowed[i]!, fixedInput }) };
        }));
        const issued = await deps.accounts.exchangeGroup(token, signal, caller.org, targets, requireAllTickets);
        if (issued !== undefined) {
          if (issued.length !== targets.length) throw Error("Missing read grants");
          if (requireAllTickets) {
            const entries = Array.from(issued);
            if (entries.every(entry => entry === null)) return refused("tickets");
            if (entries.some(entry => !entry)) throw Error("Unconfirmed group");
          }
          group = targets.map((target, i) => issued[i] ? { ...target, issued: issued[i]!, signal } : null);
        }
      } catch {
        group = ready.map(() => null);
      }
    }
    // Undefined denotes ineligibility before exchange. A thrown error
    // might follow a debit. In that case every outcome is unconfirmed.
    if (requireAllTickets && !group) return refused("tickets");
    const outcomes = await Promise.all(ready.map(async (member, i): Promise<McpReadGroupOutcome> => {
      const { app, name, tool, values, output } = member;
      const receipt = allowed[i]!;
      const grant = group?.[i];
      if (group && !grant) return { name, receipt, state: "unconfirmed" };
      const bytes = groupDelivery();
      try {
        const answer = await forward(token, caller, app, tool, values, { id: receipt },
          undefined, candidate => candidate === tool, false, {}, bytes.charge, grant ?? undefined);
        return groupMemberResult(name, receipt, output, answer.result, bytes.exceeded());
      } catch {
        return { name, receipt, state: "unconfirmed" };
      }
    }));
    const complete = outcomes.every(o => o.state === "success");
    return report({ ...header, status: "returned", complete, outcomes });
  }

  async function readSlots(caller: Caller, names: readonly string[], tools: IndexedTool[], exact: CatalogApp[] | undefined, guarded: boolean) {
    const byName = new Map(tools.map(t => [t.name, t]));
    return Promise.all(names.map(async name => {
      const tool = byName.get(name);
      if (!tool || !isMcpRead(tool.declaration) || !tool.declaration?.access) return { name, state: "unavailable" };
      const { details } = searchDetails(tool, true);
      if (!details) return { name, state: "schema_omitted", effect: "read" };
      const listed = { name, state: "listed", effect: "read", details };
      if (!guarded) return listed;
      const app = exact?.find(row => row.id === tool.app.id);
      if (!app) return { name, state: "unavailable" };
      return { ...listed, ifReadMatches: await readGuard(caller, app, tool.declaration, tool.tool) };
    }));
  }

  /** Resolve exact reads with one fresh issuer snapshot, one discovery
   * deadline and at most one wave. Never call or probe a record. The same
   * empty slot covers absence, denial, non-reads and discovery failure. */
  async function checkReads(caller: Caller, token: string, args: Record<string, unknown>, leaders: boolean) {
    if (!deps.enterprise || !deps.accounts.catalogSet) return fail("This gateway does not support exact read checks.");
    const withBudget = args.includeReadBudget === true;
    const guards = args.includeReadGuards === true;
    const guarded = guards || withBudget;
    if (leaders || (args.includeReadGuards !== undefined && !guards) ||
        (args.includeReadBudget !== undefined && !withBudget) || Object.keys(args).length !== 1 + Number(guards) + Number(withBudget) ||
        !Array.isArray(args.reads) || args.reads.length > MCP_READ_CHECK_LIMIT) {
      return fail("Use reads with one to six distinct canonical product names. Optional includeReadGuards and includeReadBudget must be true.");
    }
    const input = McpReadNames.safeParse(args.reads);
    if (!input.success) return fail("Supply one to six distinct canonical product read names.");
    if (withBudget && !deps.accounts.catalogBudget) return fail("This gateway does not support read budget checks.");
    const run = discoveryRun(t.list);
    const targets = mcpReadTargets(input.data);
    const { tools, exact, budget } = await federated(caller, token, targets, undefined, "read", run,
      false, withBudget ? input.data : undefined).finally(() => run.clearHint?.());
    const reads = await readSlots(caller, input.data, tools, exact, guarded);
    const listed = reads.filter(row => row.state === "listed").length;
    setSpanAttributes({
      "admetos.search.matches": reads.filter(row => row.state !== "unavailable").length,
      "admetos.search.returned": listed,
    });
    if (withBudget) {
      if (!budget) return fail("Read budget unconfirmed.");
      const current = projectMcpReadBudget(budget, reads.filter(r => r.state === "listed").map(r => r.name));
      const complete = listed === reads.length;
      const blocked = complete && current.mode === "per_tool" && typeof current.requiredGroup === "number" &&
        !canIssueTogether(targets);
      return ok({ readCheck: MCP_BUDGET_CHECK_VERSION, complete, budget: current,
        ...(blocked && { groupUnavailable: true }), fits: complete && !blocked && mcpReadBudgetFits(current, listed), reads });
    }
    return ok({ readCheck: guarded ? MCP_PREPARED_READ_VERSION : MCP_READ_CHECK_VERSION, complete: listed === reads.length, reads });
  }

  /** One issuer snapshot, two six-name listing windows and one deadline.
   * A missing or withdrawn name cannot reveal any positive budget bit. */
  async function checkTicketPlan(caller: Caller, token: string, args: Record<string, unknown>, leaders: boolean) {
    const inspect = deps.accounts.catalogTicketPlan;
    if (!wideChecks || !inspect) return fail("This gateway does not support ticket plans.");
    if (leaders || Object.keys(args).length !== 1 || !Array.isArray(args.ticketReads) ||
        args.ticketReads.length > MCP_TICKET_PLAN_LIMIT) return fail("Use ticketReads alone.");
    const input = McpTicketPlanNames.safeParse(args.ticketReads);
    if (!input.success) return fail("Supply seven to twelve distinct canonical product read names.");
    const run = discoveryRun(t.list);
    try {
      return await inspectTicketPlan(caller, token, input.data, run, inspect);
    } finally { run.clearHint?.(); }
  }

  async function inspectTicketPlan(caller: Caller, token: string, names: string[], run: ReturnType<typeof discoveryRun>,
    inspect: NonNullable<Accounts["catalogTicketPlan"]>) {
    const targets = mcpReadTargets(names);
    const signal = t.accounts < t.list ? AbortSignal.timeout(t.accounts) : run.deadline;
    const planWindows = planMcpReadChecks(names);
    if (planWindows.groups.length !== 2) throw new CatalogFailure(503);
    const windows = planWindows.groups.map(({ reads }) => ({ reads, targets: mcpReadTargets(reads) }));
    const width = windows[0]!.targets.size + windows[1]!.targets.size;
    const disjoint = width === targets.size && width <= FANOUT && canIssueTogether(targets);
    // One authority read for either path. Resolve disjoint cold windows
    // together only with reviewed services and private resolution enabled.
    const obtain = async (): Promise<PlanSnapshot> => {
      if (disjoint && deps.accounts.resolveTicketPlan && (listCacheMs === 0 || (trackPartitions &&
          await preissue([...targets.keys()], names, catalogPartition(caller, token).partition, signal, run)))) {
        const row = await deps.accounts.resolveTicketPlan(token, signal, caller.org, targets);
        if (!row || typeof row.listing !== "function") throw Error("Missing private plan");
        return row;
      }
      return inspect(token, signal, caller.org, names);
    };
    const snapshot = await withDeadline(obtain(), signal).catch(catalogFailure);
    const { apps, plan } = snapshot;
    const decision = McpTicketPlanDecision.safeParse(plan);
    let last = "";
    if (!decision.success || decision.data.mode !== expectedBudgetMode(caller) || !Array.isArray(apps) || apps.length > targets.size) {
      throw new CatalogFailure(503);
    }
    for (const app of apps) {
      if (!app || app.id <= last || !targets.has(app.id) || !currentMcpProduct(app)) throw new CatalogFailure(503);
      last = app.id;
    }
    if (decision.data.fits && declaredMcpBudgetReads(names, apps).length !== names.length) throw new CatalogFailure(503);

    const slots = new Map<string, Awaited<ReturnType<typeof readSlots>>[number]>();
    async function listWindow(window: typeof windows[number]) {
      if (run.deadline.aborted || Date.now() >= run.end) throw new CatalogFailure(503);
      const { tools, exact } = await federated(caller, token, window.targets, undefined, "read", run, false, undefined, snapshot);
      for (const row of await readSlots(caller, window.reads, tools, exact, true)) slots.set(row.name, row);
    }
    // Keep each listing selection within six names. Both windows share
    // a byte budget and clock, even when they can run concurrently.
    if (disjoint) {
      const results = await Promise.allSettled(windows.map(listWindow));
      for (const result of results) if (result.status === "rejected") throw result.reason;
    } else {
      for (const window of windows) await listWindow(window);
    }
    const reads = names.map(name => slots.get(name)!);
    const listed = reads.filter(row => row.state === "listed").length;
    setSpanAttributes({
      "admetos.search.matches": reads.filter(row => row.state !== "unavailable").length,
      "admetos.search.returned": listed,
    });
    const complete = reads.length === listed;
    return ok({ readCheck: MCP_TICKET_PLAN_VERSION, complete, mode: decision.data.mode,
      fits: complete && decision.data.fits && canIssueTogether(targets), reads });
  }

  /** Host-only enumeration of the same authorized product tools as
   * search. A page has one discovery deadline, independent product
   * observations and no retained metadata, scores or partial results. */
  async function inventory(caller: Caller, token: string, args: Record<string, unknown>): Promise<ToolResult> {
    const request = McpInventoryRequest.safeParse(args);
    const invalid = () => fail("Use a fresh inventory request with at most an effect and the matching cursor.");
    if (!request.success) return invalid();
    const { effect, cursor } = request.data;
    const start = inventoryPosition(cursor);
    const scope = await tokenDigest(canonicalJson(["admetos.inventory/v1", deps.issuer, origin,
      principalForChange(caller), effect ?? null]));
    if (start && start.scope !== scope) return invalid();
    const { tools, next, unavailable } = await federated(caller, token, undefined, start?.after,
      effect, discoveryRun(t.list, "inventory"));
    const incomplete = () => fail("Inventory incomplete. A current product listing could not be confirmed.");
    if (unavailable.length) return incomplete();
    const entries: McpInventoryEntry[] = [];
    for (const item of tools) {
      const declared = item.declaration;
      if (!declared || declared.name !== item.tool.name) return incomplete();
      let last = entries.at(-1);
      if (last?.[0] !== item.app.id) {
        last = [item.app.id, []];
        entries.push(last);
      }
      last[1].push([declared.name, declared.effect]);
    }
    for (const [, names] of entries) names.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    const page: McpInventoryPage = {
      version: 1, effect: effect ?? null, cursor: cursor ?? null, next: next ? "ti1." + scope + "." + next : null,
      count: tools.length, entries,
    };
    if (!isMcpInventoryPage(page)) return incomplete();
    return { ...ok(inventorySummary(page)), _meta: { [MCP_TOOL_INVENTORY_META]: page } };
  }

  async function search(caller: Caller, token: string, args: Record<string, unknown>, leaders: boolean, id: unknown): Promise<CoreResult> {
    if (args.ticketReads !== undefined) return checkTicketPlan(caller, token, args, leaders);
    if (args.reads !== undefined || args.includeReadGuards !== undefined || args.includeReadBudget !== undefined) return checkReads(caller, token, args, leaders);
    const query = args.query ?? "";
    if (typeof query !== "string" || query.length > 500 || new Set(words(query)).size > 32) return fail("Use a query of at most 500 characters and 32 distinct words.");
    if (args.app !== undefined && typeof args.app !== "string") return fail("Use an app id from admetos_search.");
    const app = typeof args.app === "string" && args.app ? args.app : undefined;
    if (args.includeSchemas !== undefined && typeof args.includeSchemas !== "boolean") return fail("Use true or false for includeSchemas.");
    const details = args.includeSchemas === true;
    if (details && args.limit !== undefined && (typeof args.limit !== "number" || !Number.isInteger(args.limit) ||
        args.limit < 1 || args.limit > MCP_SEARCH_DETAIL_LIMIT)) return fail("With includeSchemas use a limit from 1 to 3.");
    const limit = clampInt(args.limit, 1, 25, details ? MCP_SEARCH_DETAIL_LIMIT : 8);
    const effect = PolicyEffect.optional().safeParse(args.effect);
    if (!effect.success) return fail("Choose read, write, destructive or external.");
    if (app !== undefined && !Slug.safeParse(app).success) return fail("Use an app id from admetos_search.");
    const width = args.rankWindows;
    if (width !== undefined) {
      if (typeof width !== "number" || !Number.isInteger(width) || width < 1 || width > MCP_SEARCH_RANK_WINDOWS ||
          args.app !== undefined || leaders || !words(query).length) {
        return fail("Use rankWindows from 1 to 3 with a meaningful query, without an app or window metadata.");
      }
      if (args.limit !== undefined && args.limit !== limit) return fail("Use a whole result limit from 1 to 25.");
    }
    const browse = !query.trim() && !app && !effect.data;
    // A cursor carries a position, never a result set or authorization.
    // Reject a different query or a missing anchor. New permissions win.
    const identity = () => tokenDigest(canonicalJson(width === undefined
      ? [caller.org.id, query, app ?? null, effect.data ?? null]
      : ["ranked/v1", caller.org.id, query, effect.data ?? null, limit, details]));
    const bad = () => fail("The search cursor is invalid or no longer visible. Search again without a cursor.");
    const cursor = async (start?: string, anchor?: Anchor) => btoa(JSON.stringify([
      await identity(), start ?? null, anchor?.name ?? null, anchor?.score ?? null,
    ]));
    let start: string | undefined;
    let after: Anchor | undefined;
    if (args.cursor !== undefined) {
      if (typeof args.cursor !== "string" || args.cursor.length > 512) return bad();
      try {
        const tuple: unknown = JSON.parse(atob(args.cursor));
        if (!Array.isArray(tuple) || tuple.length !== 4 || tuple[0] !== await identity()) return bad();
        if (tuple[1] !== null) {
          if (app || !Slug.safeParse(tuple[1]).success) return bad();
          start = tuple[1];
        }
        if (tuple[2] !== null) {
          if (width !== undefined || browse || typeof tuple[2] !== "string" || !Number.isFinite(tuple[3])) return bad();
          after = { name: tuple[2], score: tuple[3] };
        } else if (!start || tuple[3] !== null) return bad();
      } catch {
        return bad();
      }
    }
    if (width !== undefined) {
      const run = discoveryRun(t.list);
      const unavailable: string[] = [];
      let hits: Hit[] = [];
      let matches = 0;
      let next = start;
      // Each extra directory read has the same rate cost as a separate
      // search. Discard earlier results if Accounts or admission refuses.
      do {
        if (run.windows) {
          if (run.deadline.aborted || Date.now() >= run.end) break;
          const refused = await withDeadline(limited(caller, "call", id), run.deadline);
          if (refused) return refused;
          if (run.deadline.aborted || Date.now() >= run.end) break;
        }
        const window = await federated(caller, token, undefined, next, effect.data, run);
        const page = searchPage(window.tools, query, limit);
        hits = mergeMcpLeaders(hits, page.hits, limit);
        matches += page.matches;
        unavailable.push(...window.unavailable);
        next = window.next;
      } while (next && run.windows < width);
      const complete = !start && !next && !unavailable.length;
      setSpanAttributes({ "admetos.search.matches": matches, "admetos.search.returned": hits.length });
      return ok({
        tools: hits.map(({ tool, score }) => ({ ...searchHit(tool, details), score })),
        matches, ranking: "across_windows",
        coverage: { windows: run.windows, fromStart: !start, more: !!next, complete },
        ...(next ? { nextCursor: await cursor(next) } : {}),
        ...(unavailable.length ? { unavailable } : {}),
        ...(!complete ? { hint: "Best matches in the visited apps only. Follow nextCursor with the same filters and limit, even after zero matches. Merge by descending score, earlier pages first on ties. Unavailable apps are missing." } : {}),
      });
    }
    if (browse) {
      if (details) return fail("Choose a query, app or effect to include tool schemas.");
      const { apps, next } = await browseDirectory(caller, token, start);
      return ok({ apps: apps.map((a) => ({ id: a.id, name: a.name })), hint: "Search with a query, an app, or both.",
        ...(next ? { nextCursor: await cursor(next) } : {}) });
    }
    const { tools, unavailable: down, next } = await federated(caller, token, app, start, effect.data);
    const page = searchPage(tools, query, limit, after);
    if (!page.valid) return bad();
    setSpanAttributes({ "admetos.search.matches": page.matches, "admetos.search.returned": page.hits.length });
    const last = page.hits.at(-1);
    // Only an initial slice can supply the k leaders of this window.
    // A cooperating SDK can skip its remaining results when taking global
    // top k. Default callers keep their ordinary, exhaustive cursor.
    const firstSlice = leaders && !after;
    const nextWindow = next && (firstSlice || !page.more) ? await cursor(next) : undefined;
    const nextCursor = last && page.more ? await cursor(start, { name: last.tool.name, score: last.score }) : nextWindow;
    const result = ok({
      tools: page.hits.map(({ tool }) => searchHit(tool, details)),
      matches: page.matches,
      ...(nextCursor ? { nextCursor } : {}),
      ...(next || start ? { ranking: "per_window", hint: "Matches and ranking cover this group of apps. Follow nextCursor even if this page has no hits." } : {}),
      ...(down.length ? { unavailable: down } : {}),
    });
    if (firstSlice) result._meta = {
      [MCP_SEARCH_WINDOWS_META]: { version: 1, scores: page.hits.map(h => h.score), next: nextWindow ?? null },
    };
    return result;
  }

  function withinLimits(app: CatalogApp, declared: ToolPolicyDeclaration, args: unknown) {
    return !app.inputLimits || !!mcpInputSelection(declared, mcpInputsFor(app.inputLimits, declared.name), args);
  }

  function routeFor(app: IndexedTool["app"], tool: string, declared?: ToolPolicyDeclaration, restrictedInputs?: McpInputFields) {
    if (app.requireChangeReview && !isMcpRead(declared)) {
      const minimum = declared && mcpApprovalFor(app.changeApproval, declared);
      return { requiresChangeReview: true, ...(minimum && { requiresApproval: minimum }), ...(restrictedInputs && { restrictedInputs }) };
    }
    const nativeName = deps.enterprise && tool.includes(".") && nativeMcpName(app.id, tool);
    return nativeName ? { nativeName } : {};
  }

  /** Explicit, read-only recovery. Use one fresh purpose-bound exchange
   * with no fallback to execution, cached sessions, or raw business data. */
  async function compareOperation(caller: Caller, token: string, app: CatalogApp, tool: string, key: string, store: Operations) {
    const actor = policyPrincipal(caller);
    const reference = await mcpOperationReference(caller.org.id, actor, app.id, tool, key);
    const id = await mcpOperationFromReference(caller.org.id, actor, app.id, tool, reference);
    const gateway = await store.observe(id);
    if (gateway.operation !== id) throw new Error("Mismatched gateway record");
    const signal = AbortSignal.timeout(t.list);
    const observe = async () => {
      const params = statelessParams({ name: tool, reference });
      const permit = await mcpStatusPermit(app, params);
      const issued = await deps.accounts.exchange(token, app.id, signal, permit, app);
      const session = await openScrubbed(app, issued.access_token, token, signal);
      const reply = await session.request(MCP_COMMAND_STATUS, params, undefined, signal);
      return McpCommandEvidence.parse(reply);
    };
    const product = await withDeadline(observe(), signal).catch(() => undefined);
    const comparison = compareMcpCommands(gateway, product);
    setSpanAttributes({ "admetos.mcp.recovery": comparison.assessment });
    log({ event: "mcp.operation_checked", app: app.id, tool, assessment: comparison.assessment });
    return { state: gateway.state, retentionDays: OPERATION_DAYS, ...comparison };
  }

  async function unsubmitted(caller: Caller, app: CatalogApp, tool: string, key: string) {
    try { return await deps.operations?.status(await operationFor(caller, app, tool, key)) === "absent"; }
    catch { return false; }
  }

  function reviewsAvailable(caller: Caller, meta: Record<string, unknown>) {
    return deps.enterprise && !!deps.operations && !!deps.routes?.checkDefinition &&
      !fixedInputs.has(caller) && !controlConflict(meta);
  }

  async function previewChange(caller: Caller, token: string, args: Record<string, unknown>, meta: Record<string, unknown>) {
    const preview = McpChangePreview.safeParse(args);
    if (!preview.success || !reviewsAvailable(caller, meta)) {
      return fail("Supply one canonical change with one new operation key and either explicit fields or one private commitment.");
    }
    const request = preview.data;
    const { name, idempotencyKey: key, previewChange: proposal } = request;
    const split = splitFederatedToolName(name)!;
    const app = (await catalog(caller, token, split.appId)).find(a => a.id === split.appId);
    const approved = app && declaration(app, split.tool);
    if (!app || !eligibleChange(caller, app, approved)) return fail("This connection does not offer that change.");
    if ("arguments" in proposal && !withinLimits(app, approved, proposal.arguments)) {
      return fail("This connection restricts change inputs. Stop and review the selected values in Accounts.");
    }
    if ("mandate" in proposal && proposal.mandate && mcpApprovalFor(app.changeApproval, approved)) {
      return fail("This change requires independent approval. Remove the mandate and review a new intent.");
    }
    const tools = await appTools(token, app, { changeName: split.tool }).catch(() => undefined);
    const tool = tools?.find(t => t.name === split.tool);
    const review = tools && tool && await changeReview(deps.issuer, origin, principalForChange(caller), app, approved, tool, tools, key);
    if (!tool || !review) return fail("The live definition could not be confirmed. Stop and check the product.");
    const suppliesProductKey = suppliesKey(tool);
    if ("arguments" in proposal && !argumentNamesMatch(tool.inputSchema,
        suppliesProductKey ? { ...proposal.arguments, idempotencyKey: key } : proposal.arguments)) {
      return fail("Check required and unknown fields against the product schema. Omit any product operation key.");
    }
    if (!await unsubmitted(caller, app, split.tool, key)) return fail("A new operation could not be confirmed. Investigate the original intent and key.");
    const check = {
      changeCheck: MCP_CHANGE_VERSION, name, app: app.id, mode: "arguments" in proposal ? "inline" : "private",
      ...await changeCondition(review, request, now() + MCP_CHANGE_TTL_MS),
      operation: { state: "absent", retentionDays: OPERATION_DAYS }, effect: approved.effect,
      irreversible: approved.effect !== "write" || !!approved.irreversible, compensation: review.compensation,
      requiresApproval: mcpApprovalFor(app.changeApproval, approved),
      restrictedInputs: mcpInputFields(app.inputLimits, approved),
      ...("commitment" in proposal && proposal.requireApprovalCheck && { requiresApprovalCheck: true }),
      environment: approved.environment, target: approved.target, suppliesProductKey, description: tool.description,
      details: { inputSchema: tool.inputSchema, outputSchema: tool.outputSchema, ...toolRequirements(approved, true) },
    };
    return McpChangeCheck.safeParse(check).success ? ok(check) : fail("This tool cannot be reviewed.");
  }

  async function describe(caller: Caller, token: string, args: Record<string, unknown>): Promise<ToolResult> {
    const name = typeof args.name === "string" ? args.name : "";
    const core = (agentRuns.has(caller) ? runTools : guardedPerson(caller) ? ticketTools! : coreTools).find((c) => c.name === name);
    if (args.checkProduct !== undefined && (typeof args.checkProduct !== "boolean" ||
        (args.checkProduct && (core || !args.idempotencyKey)))) return fail("To compare a product record, supply a write name and original key.");
    if (core) return ok({ ...core, app: "admetos" });
    const split = deps.enterprise ? resolveMcpName(name) : splitFederatedToolName(name);
    const app = split && (await catalog(caller, token, split.appId)).find((a) => a.id === split.appId);
    if (!split || !app || !accessible(app, split.tool)) return fail(`No tool is named ${name}. Find one with admetos_search.`);
    let tools: Tool[];
    try {
      tools = await appTools(token, readListing(app, split.tool));
    } catch (err) {
      log({ event: "mcp.app_unavailable", org: caller.org.id, app: app.id, op: "tools/list", reason: reason(err) });
      return unavailable(app).result;
    }
    const tool = tools.find((x) => x.name === split.tool);
    if (!tool) return fail(`No tool is named ${name}. Find one with admetos_search.`);
    const approved = declaration(app, tool.name);
    const guarded = deps.enterprise && approved?.effect !== "read";
    let operation: ({ state: string; retentionDays: number } & Partial<McpCommandComparison>) | undefined;
    if (args.idempotencyKey !== undefined) {
      if (!guarded || !deps.operations || typeof args.idempotencyKey !== "string" || !IDEMPOTENCY_KEY.test(args.idempotencyKey)) return fail("Supply a valid operation key for an enterprise write.");
      try {
        if (args.checkProduct) {
          operation = await compareOperation(caller, token, app, split.tool, args.idempotencyKey, deps.operations);
        } else {
          const id = await operationFor(caller, app, split.tool, args.idempotencyKey);
          operation = { state: await deps.operations.status(id), retentionDays: OPERATION_DAYS };
        }
      } catch {
        return fail("Operation status unavailable. Check the product before taking further action.");
      }
    }
    return ok({
      ...present(tool, approved), name: federatedToolName(app.id, split.tool), app: app.id,
      ...routeFor(app, split.tool, approved, mcpInputFields(app.inputLimits, approved)),
      effect: approved?.effect ?? "destructive",
      ...toolRequirements(approved, !!deps.enterprise),
      ...(operation ? { operation } : {}),
    });
  }

  /** Permission to call the tool still comes from Accounts, the product
   * and policy. A capable host must also opt in to receiving a secret. */
  function acceptsCredentials(meta: Record<string, unknown>): boolean {
    return meta[ACCEPT_CREDENTIAL_META] === true || (!deps.enterprise && meta[ACCEPT_CREDENTIAL_META] === undefined);
  }

  async function call(caller: Caller, token: string, args: Record<string, unknown>, meta: Record<string, unknown>, intent: "read" | "any", id: unknown): Promise<CoreResult> {
    const name = typeof args.name === "string" ? args.name : "";
    if (name.length > 192 || (args.arguments !== undefined && !record(args.arguments))) return fail("Supply a tool name and an arguments object.");
    const inner = record(args.arguments) ? args.arguments : {};
    const condition = args.ifReadMatches;
    if (intent === "read" && (Object.hasOwn(inner, "ifReadMatches") || Object.hasOwn(meta, "ifReadMatches"))) {
      return fail("Supply ifReadMatches beside name on admetos_read. Nothing was run.");
    }
    if (condition !== undefined && (intent !== "read" || !deps.enterprise || !deps.accounts.catalogSet ||
        typeof condition !== "string" || !McpReadGuard.safeParse(condition).success || !McpReadNames.safeParse([name]).success)) {
      return fail("Use the exact canonical read name and its ifReadMatches value from a version 2 check. Nothing was run.");
    }
    if (intent === "read" && (CORE_NAMES.has(name) || args.mandate !== undefined || args.idempotencyKey !== undefined ||
        meta[MANDATE_META] !== undefined || meta[IDEMPOTENCY_META] !== undefined || meta[IF_MATCH_META] !== undefined ||
        inner[NATIVE_OPERATION_KEY] !== undefined || inner.idempotencyKey !== undefined)) {
      return fail("Supply one product read without operation keys, mandates or other core tools.");
    }
    if (name === "admetos_call") return fail("admetos_call cannot call itself.");
    if (name === "admetos_change" || hasChangeControls(args) || hasChangeControls(inner)) {
      return fail("Request the preview directly with admetos_describe and submit only with admetos_change.");
    }
    if (name === "admetos_read_group") return fail("Submit a guarded group directly to admetos_read_group.");
    if (CORE_NAMES.has(name)) return core(caller, token, name, inner, meta, id);
    // Accept the portable explicit arguments and native MCP metadata.
    // Reject conflicting copies. Unrelated client metadata stops here.
    const forwarded: Record<string, unknown> = {};
    if (intent !== "read" && meta[ACCEPT_CREDENTIAL_META] !== undefined) forwarded[ACCEPT_CREDENTIAL_META] = meta[ACCEPT_CREDENTIAL_META];
    for (const [key, value] of [[MANDATE_META, args.mandate], [IDEMPOTENCY_META, args.idempotencyKey], [UNTRUSTED_INPUT_META, args.untrustedInput]] as const) {
      if (meta[key] !== undefined && value !== undefined) return fail(`Supply ${key} only once.`);
      if (value !== undefined || meta[key] !== undefined) forwarded[key] = value === undefined ? meta[key] : value;
    }
    return outcomeFor(name, await callTool(caller, token, { name, arguments: inner, _meta: forwarded }, intent, condition));
  }

  async function followChecked(caller: Caller, token: string, args: Record<string, unknown>, meta: Record<string, unknown>) {
    const parsed = McpApprovalFollow.safeParse(args);
    if (!parsed.success || !reviewsAvailable(caller, meta)) return fail("Use a checked approval on its original connection.");
    const request = parsed.data;
    if (request.mode === "resume" && !currentMcpApproval(request.ifApprovalMatches, now())) {
      return fail("The approval check expired. Nothing was run.");
    }
    const checked: CheckedFollow = { request };
    const result = await followApproval(caller, token, args, request.mode === "resume", undefined, false, checked);
    if (request.mode === "inspect") {
      const observed = inspectHeldView(result.structuredContent, checked);
      if (!observed) return fail("The original approval could not be confirmed. Nothing was run.");
      return { ...ok(observed), _meta: { [MCP_APPROVAL_RESPONSE_META]: await mcpApprovalInspectionId(request, observed) } };
    }
    if (!checked.delivered) return fail("No confirmed product reply for this attempt. Check the approval and operation history. Do not retry.");
    return { ...result, _meta: { ...result._meta, [MCP_CHANGE_RESPONSE_META]: await mcpApprovalDeliveryId(request) } };
  }

  async function submitChange(caller: Caller, token: string, args: Record<string, unknown>, meta: Record<string, unknown>) {
    const parsed = McpChangeRequest.safeParse(args);
    if (!parsed.success || !reviewsAvailable(caller, meta) || !conditionCurrent(parsed.data.ifChangeMatches, now())) {
      return fail("A current, exact change review is required. Stop and check the original intent and operation key.");
    }
    const change = parsed.data;
    const { name, arguments: fields, idempotencyKey, mandate, untrustedInput } = change;
    const forwarded = { [IDEMPOTENCY_META]: idempotencyKey, [MANDATE_META]: mandate, [UNTRUSTED_INPUT_META]: untrustedInput };
    const responseId = await mcpChangeResponseId(change);
    const result = outcomeFor(name, await callTool(caller, token, { name, arguments: fields, _meta: forwarded }, "any", undefined, change));
    return { ...result, _meta: { ...result._meta, [MCP_CHANGE_RESPONSE_META]: responseId } };
  }

  function outcomeFor(name: string, { result, error }: CallOutcome) {
    if (!error) return result as ToolResult;
    const message = error.code === -32602 && error.message.startsWith("Unknown tool") ? `No tool is named ${name}. Find one with admetos_search.` : error.message;
    const label = labelIn(error.data);
    // A refusal remains a tool result, with the gateway's label intact.
    return { ...fail(message), structuredContent: { error: { code: error.code, message } },
      ...(label ? { _meta: { [UNTRUSTED_OUTPUT_META]: label } } : {}) };
  }

  /** A graph token for the caller, or the tool result that explains why there is none. */
  async function graphAccess(caller: Caller, token: string, read: McpGraphRead): Promise<{ graph: Graph; token: string } | { refused: ToolResult }> {
    if (!deps.graph) return { refused: fail("The workspace graph is not available on this connection.") };
    try {
      const g = await deps.accounts.graphToken(token, AbortSignal.timeout(t.accounts), await mcpGraphPermit(read));
      return { graph: deps.graph, token: g.access_token };
    } catch (err) {
      if (err instanceof TokenRequestError && err.code === "invalid_scope") {
        return { refused: fail("This connection cannot use that graph read. Check events:read and the graph limits in Accounts.") };
      }
      log({ event: "mcp.graph_unavailable", org: caller.org.id, op: "token", reason: reason(err) });
      return { refused: fail("The workspace graph is unavailable right now.") };
    }
  }

  async function object(caller: Caller, token: string, args: Record<string, unknown>): Promise<ToolResult> {
    const urn = ObjectUrn.safeParse(args.urn);
    if (!urn.success) return fail("urn must look like urn:admetos:<app>:<kind>:<id>.");
    const access = await graphAccess(caller, token, { tool: "admetos_object", urn: urn.data });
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
    if (args.cursor !== undefined && (!cursor || cursor[2]!.length > MCP_GRAPH_CURSOR_MAX)) return fail("cursor must be one this tool returned.");
    const asked = args.direction === "outgoing" || args.direction === "incoming" ? args.direction : "both";
    const direction = cursor ? (cursor[1] === "o" ? "outgoing" : "incoming") : asked;
    const query = { direction, limit, ...(cursor ? { after: cursor[2]! } : {}) } as const;
    const access = await graphAccess(caller, token, { tool: "admetos_related", urn: urn.data, ...query });
    if ("refused" in access) return access.refused;
    try {
      const page = await access.graph.links(access.token, urn.data, query, AbortSignal.timeout(t.graph));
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
    const access = await graphAccess(caller, token, { tool: "admetos_brief", urn: urn.data });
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
    const access = await graphAccess(caller, token, { tool: "admetos_fitness", days, ...(urn ? { urn: urn.data } : { limit }) });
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

  function core(caller: Caller, token: string, name: string, args: Record<string, unknown>, meta: Record<string, unknown>, id: unknown): Promise<CoreResult> {
    if (readOnlyMenu(caller) && (!RUN_NAMES.has(name) ||
        (name === "admetos_describe" && (Object.keys(args).some(key => key !== "name") ||
          (typeof args.name === "string" && CORE_NAMES.has(args.name) && !RUN_NAMES.has(args.name)))) ||
        (name === "admetos_search" && args.effect !== undefined && args.effect !== "read"))) {
      return Promise.resolve(fail(guardedPerson(caller) ? "Only guarded personal reads are available on this connection."
        : "Only the selected product reads are available in this agent run."));
    }
    if (name === "admetos_read" && guardedPerson(caller) && args.ifReadMatches === undefined) {
      return Promise.resolve(fail("Check the selected read first. Supply the matching ifReadMatches guard. Nothing was run."));
    }
    // In particular, a misspelled control field can never become an
    // implicit instruction to dispatch. Keep the schema and allowlist paired.
    if (deps.enterprise && Object.keys(args).some(key => !CORE_INPUT_KEYS.get(name)?.has(key))) {
      return Promise.resolve(fail("Unexpected argument. Check the tool schema and supply only its declared fields."));
    }
    switch (name) {
      case "admetos_search":
        if (meta[MCP_TOOL_INVENTORY_META] === 1) return inventory(caller, token, args);
        return search(caller, token, args, meta[MCP_SEARCH_WINDOWS_META] === 1, id);
      case "admetos_describe":
        return args.previewChange === undefined ? describe(caller, token, args) : previewChange(caller, token, args, meta);
      case "admetos_change":
        return submitChange(caller, token, args, meta);
      case "admetos_read":
        return call(caller, token, args, meta, "read", id);
      case "admetos_read_group":
        return readGroup(caller, token, args, meta);
      case "admetos_call":
        return call(caller, token, args, meta, "any", id);
      case "admetos_object":
        return graphRead(caller, name, object(caller, token, args));
      case "admetos_brief":
        return graphRead(caller, name, brief(caller, token, args));
      case "admetos_fitness":
        return graphRead(caller, name, fitness(caller, token, args));
      case "admetos_approval":
        if (args.mode === "inspect" || args.mode === "resume" || hasChangeControls(args)) {
          return followChecked(caller, token, args, meta);
        }
        if (args.mode !== undefined && args.mode !== "execute" && args.mode !== "status") {
          return Promise.resolve(fail("Choose status to check an approval or execute to run it if approved."));
        }
        return followApproval(caller, token, args, args.mode === "execute" || (args.mode === undefined && !deps.enterprise),
          undefined, acceptsCredentials(meta));
      case "admetos_undo":
        return undo(caller, token, args);
      default:
        return graphRead(caller, name, related(caller, token, args));
    }
  }

  async function handleRpc(caller: Caller, token: string, msg: RpcMessage, mode: Mode, modern: boolean): Promise<Response> {
    const id = msg.id;
    const reply = (body: { result?: unknown; error?: unknown }, status = 200) => {
      setSpanAttributes({
        "admetos.mcp.outcome": body.error !== undefined ? "rpc_error" :
          record(body.result) && body.result.isError === true ? "tool_error" : "result",
      });
      // Only product results can carry this field. Reserved product-supplied
      // metadata was discarded before stamping the gateway policy reference.
      const meta = record(body.result) && record(body.result._meta) ? body.result._meta : {};
      const receipt = deps.enterprise && msg.method === "tools/call" ? meta[MCP_RECEIPT_META] : undefined;
      const headers = typeof receipt === "string" ? receiptHeaders({ id: receipt }) : undefined;
      if (modern && record(body.result)) body = { result: modernResult(String(msg.method), body.result, SERVER_INFO) };
      return Response.json({ jsonrpc: "2.0", id, ...body }, { status, headers });
    };
    const missing = () => reply({ error: { code: -32601, message: "Method not found" } }, modern ? 404 : 200);
    if (modern && (msg.method === "initialize" || msg.method === "ping")) return missing();
    const params = msg.params && typeof msg.params === "object" ? (msg.params as Record<string, unknown>) : {};
    // An explicit request for enumeration can never fall through to a
    // native action, another method or an ordinary search on this server.
    const meta = record(params._meta) ? params._meta : {};
    if (Object.hasOwn(params, MCP_TOOL_INVENTORY_META) ||
        (record(params.arguments) && Object.hasOwn(params.arguments, MCP_TOOL_INVENTORY_META)) ||
        (Object.hasOwn(meta, MCP_TOOL_INVENTORY_META) && (
          !modern || !deps.enterprise || !deps.routes?.checkDefinition || !deps.accounts.catalogPage ||
          msg.method !== "tools/call" || params.name !== "admetos_search" || meta[MCP_TOOL_INVENTORY_META] !== 1 ||
          Object.keys(params).some(key => !["name", "arguments", "_meta"].includes(key)) ||
          (meta[ACCEPT_CREDENTIAL_META] !== undefined && meta[ACCEPT_CREDENTIAL_META] !== false) ||
          Object.keys(meta).some(key => !INVENTORY_REQUEST_KEYS.has(key))
        ))) {
      return reply({ error: { code: -32602, message: "Invalid or unsupported inventory request." } }, modern ? 400 : 200);
    }
    // Do not place arbitrary method names, product tool names or arguments
    // in the trace. The reviewed core names form a closed vocabulary.
    const operation = msg.method === "tools/list" ? (mode === "all" ? "list_all" : "list_core")
      : msg.method === "tools/call" ? (typeof params.name === "string" && CORE_NAMES.has(params.name) ? params.name : "product_call")
      : msg.method === "server/discover" ? "discover" : msg.method === "initialize" ? "initialize"
      : msg.method === "resources/list" || msg.method === "resources/templates/list" || msg.method === "prompts/list" || msg.method === "skills/list" ? "guide_list"
      : msg.method === "resources/read" || msg.method === "skills/get" ? "guide_read" : msg.method === "prompts/get" ? "prompt_get"
      : msg.method === "ping" ? "ping" : "unknown";
    setSpanAttributes({ "admetos.mcp.protocol": modern ? "stateless" : "legacy", "admetos.mcp.operation": operation });
    switch (msg.method) {
      case "server/discover":
        return modern ? reply({ result: gatewayDiscovery(false, instructionsFor(caller), wholeGroup, wideChecks) }) : missing();
      case "initialize": {
        const asked = params.protocolVersion;
        const protocolVersion = (PROTOCOL_VERSIONS as readonly unknown[]).includes(asked) ? asked : PROTOCOL_VERSIONS[0];
        const instructions = gatewayInstructions(instructionsFor(caller), wholeGroup, wideChecks);
        return reply({ result: { protocolVersion, capabilities: { tools: { listChanged: false }, ...guideCapabilities }, serverInfo: SERVER_INFO, instructions } });
      }
      case "ping":
        return reply({ result: {} });
      case "tools/list": {
        const display = !agentRuns.has(caller) && offersView(view, modern, params._meta);
        if (guardedPerson(caller)) {
          if (params.cursor !== undefined) return reply({ error: { code: -32602, message: "Invalid cursor" } });
          // Both addresses use only wrappers that carry a live listing guard.
          return reply({ result: { tools: display ? ticketDisplay! : ticketTools! } });
        }
        if (mode === "core") return reply({ result: { tools: agentRuns.has(caller) ? runTools : display ? displayTools : coreTools } });
        const position = params.cursor === undefined ? {} : decodePosition(params.cursor);
        if (position === null) return reply({ error: { code: -32602, message: "Invalid cursor" } });
        return reply({ result: await listAll(caller, token, position, display) });
      }
      case "tools/call": {
        const name = typeof params.name === "string" ? params.name : "";
        if (hasChangeControls(params) || hasChangeControls(params._meta) ||
            (name !== "admetos_change" && name !== "admetos_describe" && name !== "admetos_approval" && hasChangeControls(params.arguments))) {
          return reply({ result: fail("Use reviewed change fields only in their declared tool arguments. Nothing was run.") });
        }
        if (CORE_NAMES.has(name)) {
          if (params.arguments !== undefined && !record(params.arguments)) return reply({ error: { code: -32602, message: "Expected object arguments" } });
          const args = record(params.arguments) ? params.arguments : {};
          const result = await core(caller, token, name, args, record(params._meta) ? params._meta : {}, id);
          return result instanceof Response ? result : reply({ result });
        }
        if (guardedPerson(caller)) {
          return reply({ error: { code: -32602, message: "Use admetos_read or admetos_read_group with the current guards." } });
        }
        return reply(await callTool(caller, token, params, agentRuns.has(caller) ? "read" : "any"));
      }
      default: {
        const agentRead = agentRuns.has(caller);
        const app = !agentRead && msg.method === "resources/read" ? searchResource(view, mount.origin, params) : undefined;
        const guide = app ?? guideReply(msg.method, params, modern, agentRead ? "agent" : guardedPerson(caller) ? "ticket" : undefined);
        if (!guide) return missing();
        return reply(guide, modern && "error" in guide ? 400 : 200);
      }
    }
  }

  /** Public proofs are checked once, before any catalog read, cache hit,
   * status observation or side effect. A verified assertion travels only
   * over the private Accounts binding. No proof reaches an app. */
  async function authenticate(req: Request, path: string): Promise<{ caller: Caller; token: string } | Response> {
    const auth = req.headers.get("authorization") ?? "";
    const match = /^(Bearer|DPoP) ([^\s,]+)$/i.exec(auth);
    const dpop = match?.[1]?.toLowerCase() === "dpop";
    const proof = req.headers.get("dpop");
    if (!match?.[2]) return unauthenticated(req, () => challenge(path, 401));
    let token = match[2];
    try {
      if (dpop) {
        // Never derive the expected host from forwarded headers or use a
        // client-supplied alias. Preserve the actual path, including slash.
        const url = new URL(req.url);
        if (!deps.proofs || !proof || proof.length > 8192 || url.origin !== mount.origin ||
            (req.method !== "GET" && req.method !== "POST") || isMcpAccessKey(token)) throw new Error();
        const caller = await deps.verify(token, {
          method: req.method, url: mount.origin + url.pathname, proof, store: deps.proofs,
        });
        if (!proved.delete(caller)) throw new Error();
        return { caller, token };
      }
      if (proof !== null) throw new Error();
      if (isMcpAccessKey(token)) {
        if (!deps.accounts.accessKeyToken) throw new Error();
        token = (await deps.accounts.accessKeyToken(token, AbortSignal.timeout(t.accounts))).access_token;
      }
      const caller = await deps.verify(token);
      if (agentRuns.has(caller) && (!deps.enterprise || !deps.accounts.privateAgentReads)) throw new Error();
      return { caller, token };
    } catch (e) {
      if (e instanceof ProofStoreUnavailable) {
        return unauthenticated(req, () => Response.json({ error: "temporarily_unavailable" }, {
          status: 503, headers: { "cache-control": "no-store", "retry-after": "5" },
        }));
      }
      return unauthenticated(req, () => dpop && deps.proofs
        ? challenge(path, 401, "invalid_dpop_proof", "a valid, fresh proof is required", true)
        : challenge(path, 401, "invalid_token", "the token is not valid here"));
    }
  }

  async function handleMcp(req: Request, slug: string, mode: Mode): Promise<Response> {
    const path = mode === "all" ? `${slug}/${ALL_SEGMENT}` : slug;
    if (req.method !== "POST") return unauthenticated(req, () => new Response(null, { status: 405, headers: { allow: "POST" } }));
    const verified = await authenticate(req, path);
    if (verified instanceof Response) return verified;
    const { caller, token: bearer } = verified;
    setSpanAttributes(deps.enterprise ? { "admetos.mcp.principal": caller.kind } : { "admetos.org": caller.org.id });
    // From here every request is counted against the token's own principal and org.
    if (caller.org.slug !== slug) {
      return (await limited(caller, "list", null)) ?? challenge(path, 403, "invalid_token", "this address belongs to another organization");
    }

    let msg: unknown;
    try {
      if (req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
        return (await limited(caller, "list", null)) ?? Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Send application/json" } }, { status: 415 });
      }
      msg = await readJson(req, MAX_REQUEST_BYTES, AbortSignal.timeout(10_000));
    } catch (error) {
      if (error instanceof TooLarge || error instanceof TooDeep) {
        return (await limited(caller, "list", null)) ?? Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request exceeds the byte or nesting limit" } }, { status: 413 });
      }
      return (await limited(caller, "list", null)) ?? Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
    }
    if (Array.isArray(msg) || !msg || typeof msg !== "object") {
      return (await limited(caller, "list", null)) ?? Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Send one JSON-RPC message" } }, { status: 400 });
    }
    const m = msg as RpcMessage;
    const refused = await limited(caller, m.method === "tools/call" ? "call" : "list", m.id, groupCharge(m));
    if (refused) return refused;
    if (m.jsonrpc !== "2.0" || (m.id !== undefined && typeof m.id !== "string" && !Number.isSafeInteger(m.id)) ||
        (typeof m.id === "string" && m.id.length > 256) || typeof m.method !== "string" || m.method.length > 128) {
      return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } }, { status: 400 });
    }
    // No notification may trigger a tool call.
    if (m.id === undefined) return new Response(null, { status: 202 });
    const era = protocol(req.headers, m);
    if (era instanceof Response) return era;
    if ((m.params !== undefined && !record(m.params)) ||
        (record(m.params) && m.params._meta !== undefined && !record(m.params._meta)) ||
        (m.method === "tools/call" && (!record(m.params) || typeof m.params.name !== "string" || m.params.name.length > 192 ||
          (m.params.arguments !== undefined && !record(m.params.arguments))))) {
      return Response.json({ jsonrpc: "2.0", id: m.id, error: { code: -32602, message: "Invalid params" } }, { status: 400 });
    }
    try {
      return await handleRpc(caller, bearer, m, mode, era === "modern");
    } catch (error) {
      setSpanAttributes({ "admetos.mcp.outcome": error instanceof CatalogFailure ? "directory_error" : "gateway_error" });
      if (error instanceof CatalogFailure) {
        if (error.status === 401) return challenge(path, 401, "invalid_token", "Accounts no longer accepts this token");
        if (error.status === 403) return challenge(path, 403, "insufficient_scope", "Accounts refused workspace access");
        return Response.json({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: "The workspace catalog is temporarily unavailable." } },
          { status: 503, headers: { "cache-control": "no-store", "retry-after": "5" } });
      }
      log({ event: "mcp.request_failed", org: caller.org.id, failed: "closed" });
      return Response.json({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: "The request could not be completed. Check the outcome before retrying." } }, { status: 503 });
    }
  }

  /** `<slug>` or `<slug>/all`; anything else is not an address. */
  function address(segments: string[]): { slug: string; mode: Mode } | undefined {
    if (!Slug.safeParse(segments[0]).success) return undefined;
    if (segments.length === 1) return { slug: segments[0]!, mode: "core" };
    if (segments.length === 2 && segments[1] === ALL_SEGMENT) return { slug: segments[0]!, mode: "all" };
    return undefined;
  }

  /** `GET /<slug>/approvals/<handle>`: where a held call stands, for the principal that asked. Never runs it. */
  async function handleApproval(req: Request, slug: string, handle: string): Promise<Response> {
    if (req.method !== "GET") return unauthenticated(req, () => new Response(null, { status: 405, headers: { allow: "GET" } }));
    const verified = await authenticate(req, slug);
    if (verified instanceof Response) return verified;
    const { caller, token: bearer } = verified;
    setSpanAttributes(deps.enterprise ? { "admetos.mcp.principal": caller.kind } : { "admetos.org": caller.org.id });
    const refused = await limited(caller, "list", null);
    if (refused) return refused;
    if (caller.org.slug !== slug) return challenge(slug, 403, "invalid_token", "this address belongs to another organization");
    if (guardedPerson(caller)) return challenge(slug, 403, "insufficient_scope", "Personal tickets cannot inspect approvals");
    if (agentRuns.has(caller)) return challenge(slug, 403, "insufficient_scope", "This run cannot inspect approvals");
    setSpanAttributes({ "admetos.mcp.operation": "approval_status" });
    let view: ToolResult;
    try {
      view = await followApproval(caller, bearer, { id: handle }, false);
    } catch (error) {
      setSpanAttributes({ "admetos.mcp.outcome": error instanceof CatalogFailure ? "directory_error" : "gateway_error" });
      if (error instanceof CatalogFailure) {
        if (error.status === 401) return challenge(slug, 401, "invalid_token", "Accounts no longer accepts this token");
        if (error.status === 403) return challenge(slug, 403, "insufficient_scope", "Accounts refused workspace access");
      }
      return Response.json({ error: "temporarily_unavailable" }, { status: 503, headers: { "cache-control": "no-store", "retry-after": "5" } });
    }
    setSpanAttributes({ "admetos.mcp.outcome": view.structuredContent ? "result" : "not_found" });
    if (!view.structuredContent) return Response.json({ error: "not_found", error_description: view.content[0]?.text }, { status: 404, headers: { "cache-control": "no-store" } });
    return Response.json(view.structuredContent, { headers: { "cache-control": "no-store" } });
  }

  async function route(req: Request): Promise<Response> {
    const url = new URL(req.url);
    // An edge route on a shared host forwards the original pathname.
    // Metadata is rooted at the host, calls at the configured mount.
    if (req.method === "GET" && url.pathname.startsWith(mount.metadata + "/")) {
      const at = address(url.pathname.slice(mount.metadata.length + 1).split("/"));
      return unauthenticated(req, () => (at ? protectedResourceMetadata(at.mode === "all" ? `${at.slug}/${ALL_SEGMENT}` : at.slug) : notFound()));
    }
    if (!url.pathname.startsWith(mount.path + "/")) return unauthenticated(req, notFound);
    const path = url.pathname.slice(mount.path.length + 1).replace(/\/$/, "");
    const segments = path.split("/");
    if (segments.length === 3 && segments[1] === "approvals" && Slug.safeParse(segments[0]).success) return handleApproval(req, segments[0]!, segments[2]!);
    const at = address(segments);
    if (at) return handleMcp(req, at.slug, at.mode);
    return unauthenticated(req, notFound);
  }

  /**
   * CORS (ADRs 0058 and 0080). Never authorize cookies. In enterprise mode a
   * valid origin also needs explicit admission. A non-browser client without
   * an Origin still needs a bearer and all the same permissions.
   */
  async function withCors(req: Request): Promise<Response> {
    const from = req.headers.get("origin");
    if (from !== null && (!acceptableOrigin(from)
      || (deps.enterprise && !from.startsWith("https://"))
      || !(deps.browserOrigins?.has(from) ?? !deps.enterprise))) {
      return unauthenticated(req, () => Response.json({ jsonrpc: "2.0", error: { code: -32600, message: "This Origin may not call the gateway" } }, { status: 403, headers: { "cache-control": "no-store" } }));
    }
    const res =
      req.method === "OPTIONS"
        ? await unauthenticated(req, () => new Response(null, { status: 204, headers: { allow: "GET, POST, OPTIONS", "access-control-max-age": "600" } }))
        : await route(req);
    if (from === null) return res;
    const out = new Response(res.body, res);
    out.headers.set("access-control-allow-origin", from);
    out.headers.append("vary", "Origin");
    out.headers.set("access-control-expose-headers", MCP_CORS_EXPOSED_HEADERS.join(", "));
    if (req.method === "OPTIONS") {
      out.headers.set("access-control-allow-methods", "GET, POST, OPTIONS");
      out.headers.set("access-control-allow-headers", MCP_CORS_REQUEST_HEADERS.join(", "));
    }
    return out;
  }

  return {
    // The same security headers as every platform Worker (@admetos/sdk/headers).
    async fetch(req: Request): Promise<Response> {
      const res = withSecurityHeaders(await withCors(req));
      if (!res.headers.has("cache-control")) res.headers.set("cache-control", "private, no-store");
      return res;
    },
  };
}

type Mode = "core" | "all";
const INVENTORY_REQUEST_KEYS = new Set([MCP_TOOL_INVENTORY_META, ACCEPT_CREDENTIAL_META,
  "io.modelcontextprotocol/protocolVersion", "io.modelcontextprotocol/clientCapabilities", "io.modelcontextprotocol/clientInfo"]);
type CallOutcome = { result?: unknown; error?: { code: number; message: string; data?: unknown } };

/** The label `marked` put in an app error's `data._meta`, if any. */
function labelIn(data: unknown): unknown {
  if (!data || typeof data !== "object" || Array.isArray(data)) return undefined;
  const meta = (data as { _meta?: unknown })._meta;
  return meta && typeof meta === "object" && !Array.isArray(meta) ? (meta as Record<string, unknown>)[UNTRUSTED_OUTPUT_META] : undefined;
}
type ToolResult = { content: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean; _meta?: Record<string, unknown> };
/** Only gateway admission may return an HTTP refusal instead of a tool result. */
type CoreResult = ToolResult | Response;

/** The second path segment of the address that lists every federated tool. */
export const ALL_SEGMENT = "all";
/** Federated tools per `tools/list` page at `/<slug>/all`. */
export const TOOLS_PAGE_SIZE = 100;

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const URN_PROPERTY = { type: "string", description: "A record's URN, urn:admetos:<app>:<kind>:<id>." };

export const CORE_TOOLS = [
  {
    name: "admetos_search",
    title: "Find a tool",
    description:
      "Find tools by intent, e.g. \"create a task\" or \"find a contact by email\". Returns matches with arguments (? marks optional). Use app for one product or no filters to list products. Ranking is per group of apps by default. Use rankWindows for the best hits across groups. Follow nextCursor even on empty pages. Missing products may be unavailable or outside your permissions.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: 500, description: "What you want to do, in up to 32 distinct words." },
        reads: { type: "array", items: { type: "string", maxLength: 192 }, minItems: 1, maxItems: MCP_READ_CHECK_LIMIT,
          uniqueItems: true, description: "Check exact <app>_<tool> reads in order without opening records. Use alone or with includeReadGuards or includeReadBudget. Only listed entries have schemas. For schema_omitted use admetos_describe. A listing never guarantees call access." },
        ticketReads: {
          type: "array", items: { type: "string", maxLength: 192 }, minItems: MCP_TICKET_PLAN_MIN, maxItems: MCP_TICKET_PLAN_LIMIT,
          uniqueItems: true, description: "Use alone to check 7 to 12 distinct read names in one ticket decision. Require readCheck 4, complete and fits. Each group must use requireAllTickets. No reservation.",
        },
        includeReadBudget: { type: "boolean", enum: [true], description: "With reads, request readCheck 3 with guards and ticket availability. Stop unless fits is true. A requiredGroup needs every read together and a single debit. No record is opened or ticket reserved. Never retry from this alone." },
        includeReadGuards: { type: "boolean", enum: [true], description: "With reads only, request readCheck 2. Each listed entry supplies a private ifReadMatches value for admetos_read. This does not authorize a call." },
        app: { type: "string", description: "Only this product's tools, by id (the part of a tool name before the first _)." },
        effect: { type: "string", enum: [...PolicyEffect.options], description: "Filter by installed effect. Undeclared tools count as destructive." },
        cursor: { type: "string", maxLength: 512, description: "Continue from nextCursor using the same search options." },
        rankWindows: { type: "integer", minimum: 1, maximum: MCP_SEARCH_RANK_WINDOWS, description: "With a query and no app, return only the top hits across up to this many groups. Costs one search per group. Check coverage.complete before claiming full coverage." },
        limit: { type: "integer", minimum: 1, maximum: 25, description: "Most results to return. Default 8, or 3 with includeSchemas." },
        includeSchemas: { type: "boolean", description: "For a query, app or effect, include argument schemas and access details for up to 3 hits. Use admetos_describe for larger schemas." },
      },
      additionalProperties: false,
    },
    annotations: { title: "Find a tool", ...READ_ONLY },
  },
  {
    name: "admetos_describe",
    title: "Describe a tool",
    description: "Show a tool’s schema, installed effect and access requirements. Supply the original operation key to check a write without running it.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "The tool's name, <app>_<tool>." },
        idempotencyKey: { type: "string", pattern: IDEMPOTENCY_KEY.source, description: "For a write, also look up this intent without running it. An absent record is not evidence that a previous attempt was safe." },
        previewChange: previewField,
        checkProduct: { type: "boolean", description: "With the original key, also compare the product command record. Never retries, releases a key or confirms provider delivery." },
      },
      required: ["name"],
      additionalProperties: false,
    },
    annotations: { title: "Describe a tool", ...READ_ONLY },
  },
  {
    name: "admetos_read",
    title: "Read from a product",
    description: "Read with one product tool found by admetos_search. Requires a current, explicitly authorized read. Refuses write, destructive and external effects, credential issuance, secret areas and approval workflows. Results can contain private or untrusted data.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", maxLength: 192, description: "The exact product tool name." },
        ifReadMatches: { type: "string", pattern: "^sha256:[0-9a-f]{64}$", description: "Copy this value from the same canonical name in readCheck 2. Require a fresh listing matching that connection and observed read. Stop on mismatch." },
        arguments: { type: "object", description: "Inputs required by the product read.", additionalProperties: true },
        untrustedInput: { type: "object", properties: { since: { type: "string" }, app: { type: "string" }, tool: { type: "string" } }, required: ["since", "app", "tool"], additionalProperties: false, description: "The untrusted-output label from a prior result that supplied input to this read." },
      },
      required: ["name"],
      additionalProperties: false,
    },
    annotations: { title: "Read from a product", readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  groupTool,
  changeTool,
  {
    name: "admetos_call",
    title: "Run a tool",
    description: "Call a product tool directly when expressly authorized to use the compatibility path. For a reviewed change use admetos_change. Never bypass a failed review.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "The tool's name, <app>_<tool>." },
        arguments: { type: "object", description: "The tool's arguments, as admetos_describe shows them.", additionalProperties: true },
        idempotencyKey: { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$", description: "Required for enterprise writes. Use one stable key per intent, matching the product key. Never repeat an unresolved operation." },
        untrustedInput: { type: "object", properties: { since: { type: "string" }, app: { type: "string" }, tool: { type: "string" } }, required: ["since", "app", "tool"], additionalProperties: false, description: "The untrusted-output label from a prior result that supplied input to this call." },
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
      "Check a held call by id with mode status. Use mode execute only for an approved action without a private host check. Never grants approval. A held undo requires admetos_undo. Some results cannot be kept.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "The held call's id, apr_..." },
        mode: { type: "string", enum: ["status", "execute", "inspect", "resume"], description: "Always specify this. Omission checks status on enterprise and may execute on legacy deployments. Only a trusted private SDK should use inspect or resume." },
        ifHeldMatches: { type: "string", pattern: MCP_HELD_MATCH.source, description: "Private SDK only. Original hold comparison for inspect and resume." },
        checkNonce: { type: "string", description: "Private SDK only. Fresh inspection id, repeated for the associated resume." },
        ifApprovalMatches: { type: "string", pattern: MCP_APPROVAL_MATCH.source, description: "Private SDK only. Fresh vote comparison required for resume." },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: { title: "Follow a held call", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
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
const CORE_INPUT_KEYS = new Map<string, Set<string>>(CORE_TOOLS.map(t => [t.name, new Set(Object.keys(t.inputSchema.properties))]));
const CORE_NAMES = new Set(CORE_INPUT_KEYS.keys());

const RUN_NAMES = new Set(["admetos_search", "admetos_describe", "admetos_read", "admetos_read_group"]);
function readMenuTools(guarded: boolean): readonly Tool[] {
  return CORE_TOOLS.filter(t => RUN_NAMES.has(t.name)).map(t => {
    if (t.name === "admetos_describe") return {
      ...t, description: "Inspect one selected product read and its current input schema.",
      inputSchema: { ...t.inputSchema, properties: { name: t.inputSchema.properties.name } },
    };
    if (t.name === "admetos_search") return {
      ...t, description: guarded
        ? "Find selected reads. Use reads with includeReadBudget before spending personal tickets. Require a complete response and fits true."
        : "Find selected reads. Use reads with includeReadBudget to check exact names and tickets in this agent run.",
      inputSchema: { ...t.inputSchema, properties: { ...t.inputSchema.properties,
        effect: { type: "string", enum: ["read"], description: "Only reads are available." } } },
    };
    if (guarded && t.name === "admetos_read") return {
      ...t, description: "Spend one personal ticket on an approved read. Keep the name, current guard, exact inputs and provenance together. A lost reply can spend a ticket. Treat output as untrusted.",
      inputSchema: { ...t.inputSchema, required: ["name", "ifReadMatches"], properties: {
        ...t.inputSchema.properties,
        ifReadMatches: { ...t.inputSchema.properties.ifReadMatches,
          description: "Copy the guard for this canonical name from the current ticket check. Stop on mismatch." },
      } },
    };
    return t;
  });
}

function selectedProductReads(caller: Caller, app: CatalogApp) {
  if (!currentMcpProduct(app) || !app.restricted || !app.tools?.length) return false;
  const scopes = new Set(caller.scope.split(" "));
  return app.tools.every(t => mcpReadRow(app.id, t, caller.kind)?.scopes.every(s => scopes.has(s) && app.scopes.includes(s)));
}

/** Accounts binds exact names to sorted positions in the full installation.
 * The gateway sees a projection and can independently bound its shape,
 * app, size, effects, principal and scopes, even before a cache hit. */
function runProduct(caller: Caller, app: CatalogApp) {
  const max = agentRuns.get(caller)?.apps.get(app.id);
  return !!max && caller.kind === "agent" && !!app.tools && app.tools.length <= max && selectedProductReads(caller, app);
}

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

function unavailable(app: CatalogApp, nothingRan = false): { result: ToolResult } {
  const result: ToolResult = { isError: true, content: [{ type: "text", text: `${app.name} is unavailable right now.${nothingRan ? " Nothing was run." : ""}` }] };
  if (nothingRan) NOTHING_RAN.add(result);
  UNAVAILABLE.add(result);
  return { result };
}

/** A call that left and got no usable answer: it may have run, so it must not simply be repeated (ADR 0038). */
function indeterminate(app: CatalogApp, tool: string, effect: Exclude<PolicyEffect, "read">, hash: string, traceId: string): ToolResult {
  const data: IndeterminateCall = { status: "indeterminate", tool: federatedToolName(app.id, tool), effect, argumentsHash: hash, traceId };
  return {
    isError: true,
    content: [{ type: "text", text: `${app.name} did not answer ${tool}, and it may have run. Do not call it again until a read shows whether it took effect.` }],
    structuredContent: data,
    _meta: { [INDETERMINATE_META]: true },
  };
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

const HELD_SENTENCES: Record<string, string> = {
  pending: "Waiting for approval. Nothing has run.",
  approval_unconfirmed: "The approval could not be confirmed at delivery. No product call was sent. This hold is closed. Check access before considering a new request.",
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
