import { z } from "zod";
import type { McpAgentReadIndex } from "./mcp-agent-reads.js";
import { McpChangeApproval, McpApprovalWitness, combineMcpApprovals, matchesMcpApproval, mcpApprovalFor } from "./mcp-change-approval.js";
import {
  McpInputLimits, McpEffectiveInputs, McpInputGuard, McpInputSelection,
  mcpInputLimitIndex, mcpVisibleInputLimits, validMcpInputLimits, mcpInputsFor,
  mcpInputSelection, mcpInputGuard, matchesMcpInputSelection,
} from "./mcp-input-limits.js";
import { MCP_PILOT_READ_SCOPES, MCP_READ_LIST_APPS, MCP_READ_LIST_LIMIT, formatMcpReadList, isMcpReadScope, mcpReadRow, type McpReadList } from "./mcp-read-list.js";
import { Slug } from "./ids.js";
import { mcpDigest } from "./mcp-digest.js";
import { McpFixedReadInputs, McpFixedReadProof, mcpReadInputNames } from "./mcp-read-inputs.js";
import { MCP_GRAPH_TOOLS, McpGraphTool, MCP_SCOPES, MCP_STATELESS_VERSION, federatedToolName } from "./mcp.js";
import { admitsTool, admitsReadTicket, canonicalJson, isMcpRead, PolicyEffect, ReceiptId, Sha256Ref, ToolName, type ToolPolicyDeclaration } from "./policy.js";
import { canonicalRecord } from "./canonical-record.js";
import { Scope, type Scope as ScopeName } from "./scopes.js";

/**
 * A boundary takes permissions away. No selection here issues a scope,
 * installs an app, accepts an unreviewed tool or overrides Govern.
 */
const distinct = <T>(values: readonly T[]) => new Set(values).size === values.length;
const ApprovedApp = z.object({
  app: Slug,
  binding: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  tools: z.array(ToolName).min(1).max(2000).refine(distinct),
  scopes: z.array(Scope.refine((s) => MCP_SCOPES.includes(s))).min(1).max(MCP_SCOPES.length).refine(distinct),
}).strict();

const ClientPin = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,256}$/),
  binding: z.string().regex(/^sha256:[a-f0-9]{64}$/),
});

/** Requirements form a chain. Smaller ranks admit fewer credentials.
 * Undefined keeps general agent access subject to all other limits. */
export const McpAgentRequirement = z.enum(["once", "fixed", "selected"]);
export type McpAgentRequirement = z.infer<typeof McpAgentRequirement>;
export function mcpAgentRank(requirement?: McpAgentRequirement) {
  switch (requirement) {
    case "once": return 1;
    case "fixed": return 2;
    case "selected": return 3;
    case undefined: return 4;
    default: throw new TypeError("Invalid agent requirement");
  }
}

export function mcpAgentRequirement(workspace?: McpAgentRequirement, agent?: McpAgentRequirement) {
  return mcpAgentRank(workspace) < mcpAgentRank(agent) ? workspace : agent;
}

function admitsAgent(requirement?: McpAgentRequirement, run?: McpAgentReadIndex) {
  switch (requirement) {
    case undefined: return true;
    case "selected": return !!run;
    case "fixed": return !!run?.inputs;
    case "once": return !!run?.inputs && run.oncePerTool === true;
    default: return false;
  }
}

/** A workspace may separately restrict how callers connect. A reviewed
 * OAuth registration is the issuer row id and the exact callback review.
 * Keep URL strings, display names and identities out of the stored pins. */
export const McpClientRules = z.strictObject({
  oauth: z.enum(["all", "approved"]),
  requireDpop: z.literal(true).optional(),
  /** Admission minima for separate personal credential classes. */
  requireOAuthTickets: z.literal(true).optional(),
  requireKeyTickets: z.literal(true).optional(),
  approved: z.array(ClientPin).max(256).refine(pins => distinct(pins.map(p => p.id))),
  keys: z.boolean(),
  specialists: z.boolean(),
  agents: z.boolean(),
  /** These restrictions apply only to independent agents. */
  agentReads: McpAgentRequirement.optional(),
}).refine(r => (r.agents || !r.agentReads) && (r.keys || !r.requireKeyTickets));
export type McpClientRules = z.infer<typeof McpClientRules>;
export const McpAgentRule = z.enum(["off", ...McpAgentRequirement.options, "general"]);
export type McpAgentRule = z.infer<typeof McpAgentRule>;

/** Credential class only. Saved rules alone cannot establish live authority. */
export function mcpAgentRule(clients?: McpClientRules, agentReads?: McpAgentRequirement): McpAgentRule {
  if (clients?.agents === false) return "off";
  return mcpAgentRequirement(clients?.agentReads, agentReads) ?? "general";
}

export type McpConnection =
  | { kind: "oauth"; dpop?: boolean; registration?: z.infer<typeof ClientPin>; approval?: McpOAuthTicketApproval }
  | { kind: "key"; requiresSelection?: boolean }
  | { kind: "specialist" | "agent" };

/** Call only with the issuer-validated task or saved key selection. An
 * ordinary read-only selection and a pooled limit both lack this property. */
export function missingMcpTickets(rules: McpClientRules, connection: McpConnection, selection?: McpBoundary) {
  if (connection.kind === "oauth") return !!rules.requireOAuthTickets && !connection.approval;
  return connection.kind === "key" && !!rules.requireKeyTickets &&
    (connection.requiresSelection !== true || selection?.mode !== "custom" || selection.oncePerTool !== true ||
     !selection.fixedReadInputs || !selection.fixedReadListDigest ||
     selection.readGrantLimit !== selection.fixedReadInputs.hashes.length);
}

export function mcpClientAllowed(
  rules: McpClientRules, connection?: McpConnection, run?: McpAgentReadIndex, selection?: McpBoundary,
) {
  switch (connection?.kind) {
    case "agent": return rules.agents && admitsAgent(rules.agentReads, run);
    case "specialist": return rules.specialists;
    case "key": return rules.keys && !missingMcpTickets(rules, connection, selection);
    case "oauth": {
      if (missingMcpTickets(rules, connection, selection)) return false;
      const pin = connection.registration;
      // A proof presented voluntarily by a bearer-capable client does
      // not meet the registration requirement.
      if (rules.requireDpop && (connection.dpop !== true || !pin)) return false;
      return rules.oauth === "all" || !!pin && rules.approved.some(a => a.id === pin.id && a.binding === pin.binding);
    }
    default: return false;
  }
}

/** An additional ceiling, independent of the underlying selection. No
 * value permits more than the selection already allows. Lower is stricter. */
export const MCP_SAFETY = Object.freeze(["paused", "basic", "reads"] as const);
export const McpSafety = z.enum(MCP_SAFETY);
export type McpSafety = z.infer<typeof McpSafety>;
export function mcpSafetyRank(level?: McpSafety) {
  return level === undefined ? MCP_SAFETY.length : MCP_SAFETY.indexOf(level);
}

// Only workspace, team or personal rules can require a separate selection.
// Keep this in the strict JSON contract. Older decoders refuse it rather
// than treating an individually restricted connection as unrestricted.
const rule = {
  version: z.literal(1), safety: McpSafety.optional(), requireChangeReview: z.literal(true).optional(),
  changeApproval: McpChangeApproval.optional(),
  inputLimits: McpInputLimits.optional(),
  // A named agent can require a more restrictive credential than its workspace.
  agentReads: McpAgentRequirement.optional(),
  requireSelection: z.literal(true).optional(), clients: McpClientRules.optional(),
};
// Exclusive Unix second. Only a deliberate edit can reinstate an
// expired selection. No timed rule may turn off a denial.
const timed = { ...rule, expiresAt: z.number().int().positive().max(253402300799).optional() };
/** Optional lifetime ceiling on action credentials for one fixed read key.
 * Older strict boundary readers reject an unfamiliar limit. */
export const MCP_READ_GRANT_MAX = 10_000;
export const McpBoundary = z.discriminatedUnion("mode", [
  z.object({ ...timed, mode: z.literal("inherit") }).strict(),
  z.object({ ...rule, mode: z.literal("off") }).strict(),
  z.object({
    ...timed,
    mode: z.literal("custom"),
    readGrantLimit: z.number().int().min(1).max(MCP_READ_GRANT_MAX).optional(),
    // An independent, nontransferable ticket for each approved input.
    oncePerTool: z.literal(true).optional(),
    // Private evidence of the original per-tool scope assignment.
    // Only the immutable key writer sets this, never a generic editor.
    fixedReadListDigest: Sha256Ref.optional(),
    fixedReadInputs: McpFixedReadInputs.optional(),
    graph: z.boolean(),
    // Missing means the legacy all/none choice. A partial list is always
    // explicit, so a previous strict decoder cannot ignore a restriction.
    graphTools: z.array(McpGraphTool).min(1).max(MCP_GRAPH_TOOLS.length - 1)
      .refine(values => values.every((tool, i) => !i || MCP_GRAPH_TOOLS.indexOf(values[i - 1]!) < MCP_GRAPH_TOOLS.indexOf(tool))).optional(),
    apps: z.array(ApprovedApp).max(256).refine((apps) => distinct(apps.map((a) => a.app))),
  }).strict().refine(b => b.graph || b.graphTools === undefined)
    .refine(b => b.fixedReadListDigest === undefined || b.expiresAt !== undefined)
    .refine(b => b.fixedReadInputs === undefined || (b.fixedReadListDigest !== undefined &&
      b.apps.reduce((count, app) => count + app.tools.length, 0) === b.fixedReadInputs.hashes.length))
    .refine(b => !b.fixedReadInputs?.issueTogether || b.oncePerTool === true)
    .refine(b => !b.oncePerTool || (!!b.fixedReadInputs && b.readGrantLimit === b.fixedReadInputs.hashes.length))
    .refine(b => (b.readGrantLimit === undefined && b.fixedReadListDigest === undefined) || (!b.graph && !b.clients && !b.agentReads && !b.requireSelection && !b.safety && !b.requireChangeReview && !b.changeApproval && !b.inputLimits &&
      b.apps.length > 0 && b.apps.length <= MCP_READ_LIST_APPS &&
      b.apps.reduce((count, app) => count + app.tools.length, 0) <= MCP_READ_LIST_LIMIT &&
      b.apps.every(app => app.scopes.every(isMcpReadScope)))),
]);
export type McpBoundary = z.infer<typeof McpBoundary>;
export const mcpFixedReadBoundary = (b: McpBoundary) => b.mode === "custom" &&
  (b.readGrantLimit !== undefined || b.fixedReadListDigest !== undefined);
export const MCP_INHERIT: McpBoundary = Object.freeze({ version: 1, mode: "inherit" });

/** A separate, immutable consent layer. It never replaces or edits
 * the connection's live settings. Only the verified issuer supplies it. */
export const McpOAuthTickets = z.strictObject({
  v: z.literal(1), inputs: McpFixedReadInputs, readListDigest: Sha256Ref,
});
export type McpOAuthTickets = z.infer<typeof McpOAuthTickets>;
export const McpOAuthTicketApproval = z.strictObject({
  boundary: z.strictObject({
    version: z.literal(1), mode: z.literal("custom"), graph: z.literal(false), expiresAt: timed.expiresAt.unwrap(),
    apps: z.array(ApprovedApp).min(1).max(MCP_READ_LIST_APPS).refine(apps =>
      distinct(apps.map(a => a.app)) && apps.every(a => a.scopes.every(isMcpReadScope))),
  }),
  tickets: McpOAuthTickets,
}).refine(({ boundary, tickets }) =>
  boundary.apps.reduce((n, a) => n + a.tools.length, 0) === tickets.inputs.hashes.length);
export type McpOAuthTicketApproval = z.infer<typeof McpOAuthTicketApproval>;

const NO_GRAPH: readonly McpGraphTool[] = Object.freeze([]);

/** A saved ceiling, before connection requirements, scope and time. */
export function mcpGraphSelection(b: McpBoundary): readonly McpGraphTool[] {
  if (b.safety) return NO_GRAPH;
  if (b.mode === "inherit") return MCP_GRAPH_TOOLS;
  if (b.mode === "off" || !b.graph) return NO_GRAPH;
  return b.graphTools ?? MCP_GRAPH_TOOLS;
}

function intersectGraph(boundaries: readonly McpBoundary[]): readonly McpGraphTool[] {
  let selected: readonly McpGraphTool[] = MCP_GRAPH_TOOLS;
  for (const b of boundaries) {
    const limit = mcpGraphSelection(b);
    if (!limit.length) return NO_GRAPH;
    if (limit === MCP_GRAPH_TOOLS) continue;
    if (selected === MCP_GRAPH_TOOLS) selected = limit;
    else {
      selected = selected.filter(tool => limit.includes(tool));
      if (!selected.length) return NO_GRAPH;
    }
  }
  // Never expose a mutable alias to the database value or the evaluator.
  return selected === MCP_GRAPH_TOOLS ? selected : Object.freeze([...selected]);
}

/** The catalog/untrusted client split. With restrictions, only the exact
 * declarations in the catalog are callable. No fallback to "undeclared". */
export const MCP_ACCESS_VERSION = 1;
// Four waves of six in the gateway. Large workspaces resume at a live
// directory position instead of turning one request into unbounded fanout.
export const MCP_CATALOG_PAGE_SIZE = 24;
export const MCP_CATALOG_PAGE_BYTES = 3 * 1024 * 1024;

export interface McpProduct {
  id: string;
  mcp: string;
  protocolVersion?: typeof MCP_STATELESS_VERSION;
  tools: ToolPolicyDeclaration[];
  scopes: string[];
  agentScopes?: readonly string[];
}

// Entries live exactly as long as their owned declaration arrays. Never
// associate an encoding with a caller-supplied key or a tenant object.
const publicBindings = new WeakMap<ToolPolicyDeclaration[], { maxBytes: number; text?: string }>();

// Input is the parsed, validated declaration tree. Copy and seal in a
// single walk. Spread creates own data properties even for special keys.
function frozenDeclaration<T>(value: T): T {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    const copy = [...value];
    for (let i = 0; i < copy.length; i++) copy[i] = frozenDeclaration(copy[i]);
    return Object.freeze(copy) as T;
  }
  const copy = { ...value };
  for (const key of Object.keys(copy) as (keyof T)[]) copy[key] = frozenDeclaration(copy[key]);
  return Object.freeze(copy);
}

/** For validated, public JSON declarations only. Copy in registration
 * order. A shallow freeze of the input would still leave nested fields
 * writable through aliases. No caller can provide the encoded fragment.
 * An optional encoding costs at most maxBytes at two bytes per code unit. */
export function prepareMcpBindingTools(tools: readonly ToolPolicyDeclaration[], maxBytes: number) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError("Invalid binding budget");
  const owned = frozenDeclaration(tools) as ToolPolicyDeclaration[];
  if (maxBytes) publicBindings.set(owned, { maxBytes });
  return owned;
}

function bindingTools(tools: ToolPolicyDeclaration[]) {
  const entry = publicBindings.get(tools);
  if (entry?.text !== undefined) return entry.text;
  const text = canonicalJson([...tools].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (entry) {
    if (2 * text.length <= entry.maxBytes) entry.text = text;
    else publicBindings.delete(tools);
  }
  return text;
}

/** Bind what the administrator saw, including where the token is sent.
 * A changed URL, effective declaration or installation scope requires review.
 * The caller's narrower scope set is NOT included in this fingerprint. */
export async function mcpBinding(product: McpProduct): Promise<string> {
  const stable = canonicalRecord({
    id: product.id,
    url: product.mcp,
    protocolVersion: product.protocolVersion,
    scopes: [...product.scopes].sort(),
    agentScopes: [...(product.agentScopes ?? [])].sort(),
    tools: product.tools,
  }, (value, key) => key === "tools" ? bindingTools(value as ToolPolicyDeclaration[]) : canonicalJson(value));
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(stable)));
  return "sha256:" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

type Approved = z.infer<typeof ApprovedApp>;
type CommonGrant = { binding: string; tools: Set<string>; scopes: Set<string> };

/** A candidate must occur at every level. Missing a level permanently
 * excludes that name. Skip identical sequences, with order-independent
 * matching for all others. Use the smallest list for the working set. */
function commonNames(lists: readonly string[][]) {
  const base = lists.reduce((a, b) => a.length <= b.length ? a : b);
  const different = lists.filter(names => names !== base &&
    (names.length !== base.length || names.some((name, i) => base[i] !== name)));
  if (!different.length) return new Set(base);
  const index = new Map<string, number>();
  base.forEach((name, i) => index.set(name, i));
  const seen = new Uint32Array(base.length);
  for (let depth = 0; depth < different.length; depth++) {
    let any = false;
    for (const name of different[depth]!) {
      const i = index.get(name);
      if (i === undefined || seen[i] !== depth) continue;
      seen[i] = depth + 1;
      any = true;
    }
    if (!any) return new Set<string>();
  }
  return new Set(base.filter((_, i) => seen[i] === different.length));
}

function permissions(boundaries: readonly McpBoundary[]) {
  const levels = boundaries.flatMap(b => b.mode === "custom" ? [b.apps] : []);
  if (!levels.length) return;
  const smallest = levels.reduce((a, b) => a.length <= b.length ? a : b);
  const common = new Map<string, CommonGrant>();
  if (levels.length === 1) {
    for (const a of smallest) common.set(a.app, { binding: a.binding, scopes: new Set(a.scopes), tools: new Set(a.tools) });
    return common;
  }
  // One reference per applicable level and candidate. Build an index
  // only for apps with a common destination and at least one scope.
  const groups = new Map<string, Approved[]>();
  for (const a of smallest) groups.set(a.app, []);
  for (const level of levels) {
    for (const a of level) groups.get(a.app)?.push(a);
  }
  for (const [app, rows] of groups) {
    if (rows.length !== levels.length) continue;
    const { binding } = rows[0]!;
    if (rows.some(a => a.binding !== binding)) continue;
    const scopes = commonNames(rows.map(a => a.scopes));
    if (!scopes.size) continue;
    const tools = commonNames(rows.map(a => a.tools));
    if (tools.size) common.set(app, { binding, scopes, tools });
  }
  return common;
}

/** Intersect the ceilings, then the individual connection or agent.
 * Intersection is commutative, associative and idempotent. When a parent
 * requires a selection only the identified connection can satisfy it.
 * Omitting the connection, or setting the parent-only flag on it, denies. */
export function mcpAccess(parents: readonly McpBoundary[], connection?: McpBoundary, via?: McpConnection, run?: McpAgentReadIndex) {
  const approval = via?.kind === "oauth" ? via.approval : undefined;
  const boundaries: readonly McpBoundary[] = approval ? [...parents, ...(connection ? [connection] : []), approval.boundary]
    : connection ? [...parents, connection] : parents;
  // Independent of graph permissions and the pause/read limit. Any one
  // applicable restriction removes the direct mutation paths.
  const changeApproval = combineMcpApprovals(boundaries);
  const conditions = boundaries.some(b => b.inputLimits) ? mcpInputLimitIndex(boundaries) : undefined;
  const requireChangeReview = !!changeApproval || boundaries.some(b => b.requireChangeReview);
  let safety: McpSafety | undefined;
  for (const b of boundaries) {
    if (b.safety && mcpSafetyRank(b.safety) < mcpSafetyRank(safety)) safety = b.safety;
  }
  const required = (via?.kind === "key" && via.requiresSelection === true) || parents.some(b => b.requireSelection);
  const managed = parents.some(b => b.clients);
  const readGrantLimit = connection?.mode === "custom" ? connection.readGrantLimit : undefined;
  const fixedInputs = approval?.tickets.inputs ?? run?.inputs ?? (connection?.mode === "custom" ? connection.fixedReadInputs : undefined);
  // Always index the original list. A later live rule can hide an earlier
  // name. It must never move a surviving name to another ticket.
  const fixedNames = approval ? mcpReadInputNames(approval.boundary.apps)
    : !run && fixedInputs && connection?.mode === "custom" ? mcpReadInputNames(connection.apps) : undefined;
  const fixedReadPosition = (name: string) => fixedInputs
    ? (run ? run.proofPosition(name) : fixedNames?.indexOf(name) ?? -1) : -1;
  const fixedReads = connection !== undefined && mcpFixedReadBoundary(connection);
  const invalidLimit = parents.some(mcpFixedReadBoundary) || (fixedReads && (via?.kind !== "key" || !via.requiresSelection));
  const off = safety === "paused" || invalidLimit || (!!approval && !connection) || (!!run && (!connection || via?.kind !== "agent")) ||
    parents.some(b => b.agentReads !== undefined) ||
    (connection?.agentReads !== undefined && (via?.kind !== "agent" || !admitsAgent(connection.agentReads, run))) ||
    boundaries.some(b => b.mode === "off") || connection?.requireSelection === true || !!connection?.clients ||
    (managed && parents.some(b => b.clients && !mcpClientAllowed(b.clients, via, run, connection))) ||
    (required && !approval && connection?.mode !== "custom");
  const ends = boundaries.flatMap(b => b.mode !== "off" && b.expiresAt !== undefined ? [b.expiresAt] : []);
  const expiresAt = ends.length ? Math.min(...ends) : undefined;
  const expired = () => expiresAt !== undefined && Date.now() >= expiresAt * 1000;
  const grants = off ? undefined : permissions(boundaries);
  // A prefilter can save SQL work but never grant authority.
  const ids = run ? run.apps.filter(id => !grants || grants.has(id)) : grants ? [...grants.keys()].sort() : undefined;
  const graphTools = off || run ? NO_GRAPH : intersectGraph(boundaries);
  const singleUse = run ? run.oncePerTool === true : !!approval || readGrantLimit !== undefined;
  const project = (preview: boolean) => async (product: McpProduct, available: readonly string[], principal?: "person" | "agent" | "people", role?: string):
    Promise<{ scopes: ScopeName[]; tools: ToolPolicyDeclaration[]; restricted?: true; requireChangeReview?: true;
      changeApproval?: McpChangeApproval; inputLimits?: McpEffectiveInputs } | null> => {
    if (off || expired() || !available.length) return null;
    const rules = conditions?.get(product.id);
    const review = requireChangeReview || !!rules;
    if ((safety || review) && (product.protocolVersion !== MCP_STATELESS_VERSION || product.id === "admetos")) return null;
    // Filtering an unscoped product down to its declared subset must
    // never turn an unsupported installation into an enterprise one.
    if (review && product.tools.some(t => !t.access)) return null;
    const ceiling = new Set(product.scopes);
    const grant = grants?.get(product.id);
    if (grants && !grant) return null;
    const scopes = available.filter((s): s is ScopeName =>
      ceiling.has(s) && MCP_SCOPES.includes(s as ScopeName) && (!grant || grant.scopes.has(s)));
    if (!scopes.length) return null;
    // The same complete installation identity covers the saved tool
    // list, change rules and sorted positions in an agent read grant.
    if (run && (principal !== "agent" || !run.binding(product.id))) return null;
    if (approval && (principal !== "person" || product.protocolVersion !== MCP_STATELESS_VERSION)) return null;
    if (grant || rules || run) {
      const binding = await mcpBinding(product);
      if (expired() || (grant && grant.binding !== binding) || (run && run.binding(product.id) !== binding) ||
          (rules && (rules.binding !== binding || !validMcpInputLimits(product.tools, rules.sources)))) return null;
    }
    const selected = run?.select(product);
    if (run && !selected) return null;
    const tools = product.tools.filter(t => (!selected || selected.has(t)) && (!grant || grant.tools.has(t.name)) &&
      admitsTool(t, scopes, principal, role) &&
      (!t.readTicket || (product.protocolVersion === MCP_STATELESS_VERSION && !!t.access && isMcpRead(t) &&
        (preview || admitsReadTicket(t.readTicket, singleUse, !!fixedInputs)))) &&
      (!review || reviewEligible(t)) && !rules?.blocked.has(t.name) &&
      (!safety || (isMcpRead(t) && !!t.access?.scopes.length && t.access.scopes.every(isMcpReadScope) &&
        (safety !== "basic" || t.access.scopes.every(s => MCP_PILOT_READ_SCOPES.includes(s))))) &&
      ((!fixedReads && !approval) || (principal !== "agent" && !!mcpReadRow(product.id, t, "person"))));
    if (!run && !grant && !rules && !safety && !review && !managed && expiresAt === undefined && tools.length === product.tools.length) {
      return { scopes, tools };
    }
    if (!tools.length) return null;
    if (!run && !safety && !review) return { scopes, tools, restricted: true as const };
    // The legacy path above cannot apply. A restricted listing and
    // every action must carry a permit. Drop even unrelated read scopes.
    const needed = new Set(tools.flatMap(t => t.access!.scopes));
    const inputLimits = rules && mcpVisibleInputLimits(rules, tools);
    return { scopes: scopes.filter(s => needed.has(s)), tools, restricted: true as const,
      ...(review && { requireChangeReview: true as const }), ...(changeApproval && { changeApproval }),
      ...(inputLimits && { inputLimits }) };
  };
  return {
    safety,
    changeApproval,
    requireChangeReview,
    readGrantLimit,
    consentTickets: !!approval,
    perToolRun: run?.oncePerTool,
    perToolKey: connection?.mode === "custom" ? connection.oncePerTool : undefined,
    fixedInputs,
    fixedReadPosition,
    matchesInput(app: string, tool: string, proof: McpFixedReadProof | undefined) {
      if (!fixedInputs) return proof === undefined;
      if (!proof || proof.app !== app || proof.nonce !== fixedInputs.nonce) return false;
      const name = federatedToolName(app, tool);
      const index = fixedReadPosition(name);
      return index >= 0 && fixedInputs.hashes[index] === proof.digest;
    },
    restricted: off || !!run || !!safety || requireChangeReview || !!conditions || managed || grants !== undefined || expiresAt !== undefined,
    expiresAt,
    get expired() { return expired(); },
    get candidates() { return off || expired() ? [] : ids; },
    /** Summary only. Check graphTools for the specific operation. */
    get graph() { return !!graphTools.length && !expired(); },
    get graphTools() { return expired() ? NO_GRAPH : graphTools; },
    /** Pass the full installed product and the intersection of installation,
     * agent and caller scopes. The result is a ceiling for both exchange and discovery. */
    apply: project(false),
    /** For the account owner choosing a future credential. Never use
     * to mint a ticket, discover tools or authorize a request. */
    choices: project(true),
  };
}
export type McpAccess = ReturnType<typeof mcpAccess>;
/** RFC 8693 private parameter and signed JWT claim. The caller never gets
 * to supply either. Only the confidential gateway can request one. */
const Hash = z.string().regex(/^sha256:[a-f0-9]{64}$/);
/** Private gateway-to-product condition. The digest also appears in the
 * signed permit. Old, strict permit readers reject the extra field. */
export const MCP_DEFINITION_META = "com.admetos/expected-definition";
const audience = { v: z.literal(1), destination: Hash, authority: Hash };
const ListPermit = z.object({ ...audience, purpose: z.literal("list") }).strict();
export const McpPermit = z.discriminatedUnion("purpose", [
  ListPermit,
  z.object({ ...audience, purpose: z.literal("status"), tool: ToolName, effect: PolicyEffect.exclude(["read"]), request: Hash }).strict(),
  z.object({ ...audience, purpose: z.literal("call"), tool: ToolName, effect: PolicyEffect, request: Hash,
    fixedInput: McpFixedReadProof.optional(), singleUse: z.literal(true).optional(), definition: Hash.optional(),
    inputs: McpInputGuard.optional() }).strict()
    .refine(p => p.effect === "read" ? !p.definition && !p.inputs : !p.fixedInput && !p.singleUse && (!p.inputs || !!p.definition)),
]);
export type McpPermit = z.infer<typeof McpPermit>;

/** Private RFC 8693 requested token type. The response is a transport
 * envelope, never a bearer. Each enclosed JWT has exactly one audience.
 * Keep this bound equal to the gateway's maximum discovery wave. */
export const MCP_DISCOVERY_WIDTH = 6;
export const MCP_DISCOVERY_RESOURCE = "urn:admetos:mcp:discovery";
export const MCP_DISCOVERY_TYPE = "urn:admetos:params:oauth:token-type:mcp-discovery-set";
// This attenuation can appear only in the private exchange request.
// The JWT keeps its existing permit and issuer-produced selection bits.
const orderedReads = z.array(ToolName).min(1).max(MCP_DISCOVERY_WIDTH)
  .refine(names => names.every((s, i) => i === 0 || names[i - 1]! < s));
const NarrowList = ListPermit.extend({ onlyReads: orderedReads });
const ChangeList = ListPermit.extend({ onlyChange: ToolName });
// A product redemption is attached by the issuer only after a committed
// debit. The private gateway cannot supply this marker in a request.
const ApprovedCall = z.strictObject({
  ...audience, purpose: z.literal("call"), tool: ToolName, effect: PolicyEffect.exclude(["read"]),
  request: Hash, definition: Hash, approval: McpApprovalWitness,
});
const LimitedCall = z.strictObject({
  ...audience, purpose: z.literal("call"), tool: ToolName, effect: PolicyEffect.exclude(["read"]),
  request: Hash, definition: Hash, approval: McpApprovalWitness.optional(),
  inputs: McpInputGuard, selection: McpInputSelection,
});
export const McpExchangePermit = z.union([McpPermit, NarrowList, ChangeList, ApprovedCall, LimitedCall])
  .refine(p => !("singleUse" in p) && (!("inputs" in p) || "selection" in p));
export type McpExchangePermit = z.infer<typeof McpExchangePermit>;
export const McpDiscoveryRequest = z.array(z.strictObject({ app: Slug, permit: z.union([ListPermit, NarrowList]) }))
  .min(2).max(MCP_DISCOVERY_WIDTH).refine(items => distinct(items.map(i => i.app)))
  .refine(items => {
    const sizes = items.map(({ permit }) => "onlyReads" in permit ? permit.onlyReads.length : 0);
    return sizes.every(n => !n) || (sizes.every(n => n > 0) && sizes.reduce((a, b) => a + b, 0) <= MCP_DISCOVERY_WIDTH);
  });
export type McpDiscoveryRequest = z.infer<typeof McpDiscoveryRequest>;
export const McpDiscoveryEnvelope = z.strictObject({
  v: z.literal(1),
  entries: z.array(z.strictObject({
    app: Slug, access_token: z.string().min(1).max(16384), scope: z.string().min(1).max(2048),
  })).max(MCP_DISCOVERY_WIDTH).refine(items => distinct(items.map(i => i.app))),
});

export { mcpDigest };

/** The audit binds the canonical receipt with its own random nonce.
 * This inner commitment is specific to one workspace, owner and key.
 * It covers the assignment of scopes to individual tools, without adding
 * a copy of the portable list to every hot-path authorization snapshot. */
export async function mcpFixedReadListDigest(org: string, userId: string, keyId: string, list: McpReadList) {
  if (!org || !userId || !keyId || list.principal !== "person") throw new TypeError("Invalid fixed read review");
  return mcpDigest(["admetos.fixed-read-list/v1", org, userId, keyId, formatMcpReadList(list)]);
}

/** Covers the whole parameter object, including conditionals and caller
 * idempotency, plus the receipt reference. RPC ids have no authority. */
export function mcpCallDigest(params: unknown, receipt?: string | null) {
  return mcpDigest({ method: "tools/call", params, receipt: receipt ?? null });
}

export type McpDestinationGrant = Pick<McpProduct, "id" | "mcp" | "protocolVersion" | "scopes"> & {
  tools?: ToolPolicyDeclaration[];
  requireChangeReview?: true;
  changeApproval?: McpChangeApproval;
  inputLimits?: McpEffectiveInputs;
};

function reviewEligible(t: ToolPolicyDeclaration) {
  return !!t.access?.principals.length && !!t.access.scopes.length && !t.credential &&
    (t.effect !== "read" || isMcpRead(t));
}

export function validReviewGrant(app: Pick<McpDestinationGrant, "protocolVersion" | "tools" | "requireChangeReview" | "changeApproval" | "inputLimits">) {
  if (app.requireChangeReview === undefined) return app.changeApproval === undefined && app.inputLimits === undefined;
  if (app.changeApproval !== undefined && !McpChangeApproval.safeParse(app.changeApproval).success) return false;
  if (app.inputLimits !== undefined && (!McpEffectiveInputs.safeParse(app.inputLimits).success ||
      !validMcpInputLimits(app.tools ?? [], app.inputLimits))) return false;
  return app.requireChangeReview === true && app.protocolVersion === MCP_STATELESS_VERSION &&
    !!app.tools?.length && app.tools.every(reviewEligible);
}

/** Accounts recomputes this from the active installation at exchange.
 * The gateway's earlier listing is never taken on trust. */
async function authorityFor(app: McpDestinationGrant, tool?: string, onlyReads?: readonly string[], onlyChange?: string, approval?: McpApprovalWitness) {
  const tools = app.tools ?? [];
  const [destination, authority] = await Promise.all([
    mcpDigest(new URL(app.mcp).href),
    mcpDigest({ app: app.id, protocolVersion: app.protocolVersion, scopes: [...app.scopes].sort(), onlyReads, onlyChange,
      requireChangeReview: app.requireChangeReview, changeApproval: app.changeApproval, inputLimits: app.inputLimits, approval,
      tools: tool !== undefined ? tools.find(t => t.name === tool) ?? null : [...tools].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0) }),
  ]);
  return { v: 1 as const, destination, authority };
}

export function mcpAuthority(app: McpDestinationGrant, tool?: string, approval?: McpApprovalWitness) {
  return authorityFor(app, tool, undefined, undefined, approval);
}

/** Bind the complete live grant and, separately, the ordered subset.
 * Removing or replacing the sub-selection changes the authority. */
export async function mcpListRequest(app: McpDestinationGrant, reads?: readonly string[]) {
  const onlyReads = reads === undefined ? undefined : orderedReads.parse(reads);
  const base = { ...await authorityFor(app, undefined, onlyReads), purpose: "list" as const };
  return onlyReads ? { ...base, onlyReads } : base;
}

/** A single action and at most its accessible, declared inverse.
 * The issuer derives the selection from the full current grant. */
export async function mcpChangeListRequest(app: McpDestinationGrant, name: string) {
  const onlyChange = ToolName.parse(name);
  return { ...await authorityFor(app, undefined, undefined, onlyChange), purpose: "list" as const, onlyChange };
}

export function mcpChangeTools(app: McpDestinationGrant, name: string) {
  const tools = app.tools ?? [];
  if (app.protocolVersion !== MCP_STATELESS_VERSION || !tools.every(t => !!t.access?.principals.length)) return;
  const tool = tools.find(t => t.name === name);
  if (!tool?.access?.scopes.length || tool.effect === "read" || tool.credential) return;
  const inverse = typeof tool.compensation === "object" ? tool.compensation.tool : undefined;
  const found = tools.filter(t => t.name === name || (t.name === inverse && !t.credential && t.effect !== "read" && t.effect !== "external"));
  if (found.length > 2 || !distinct(found.map(t => t.name))) return;
  return found;
}

export function mcpIssuedPermit(request: McpExchangePermit, metered = false): McpPermit {
  if ("singleUse" in request) throw Error("Expected an exchange request");
  if (metered && request.purpose !== "list") {
    if (request.purpose !== "call" || request.effect !== "read") throw Error("Expected a metered read");
    return { ...request, singleUse: true };
  }
  if ("selection" in request) {
    const { selection: _, approval: _approval, ...permit } = request;
    return permit;
  }
  if ("inputs" in request) throw new Error("Missing input selection");
  if ("approval" in request) {
    const { approval: _, ...permit } = request;
    return permit;
  }
  if ("onlyChange" in request) {
    const { onlyChange: _, ...permit } = request;
    return permit;
  }
  if (!("onlyReads" in request)) return request;
  const { onlyReads: _, ...permit } = request;
  return permit;
}

/** For a validated request and the current effective grant. A selected
 * listing is all or nothing within one product. Never use caller scopes
 * or let an unsupported selection widen to an ordinary list. */
export function mcpExchangeTools(app: McpDestinationGrant, request: McpExchangePermit) {
  const tools = app.tools ?? [];
  if (!validReviewGrant(app)) return;
  if ("approval" in request && !app.changeApproval) return;
  if (app.requireChangeReview && request.purpose === "call") {
    const tool = tools.find(t => t.name === request.tool);
    if (!tool || tool.effect !== request.effect || (tool.effect !== "read" && !request.definition) ||
        !!mcpInputsFor(app.inputLimits, tool.name).length !== ("selection" in request) ||
        !matchesMcpApproval(mcpApprovalFor(app.changeApproval, tool), "approval" in request ? request.approval : undefined)) return;
  }
  if (request.purpose === "call" && request.definition) {
    const tool = tools.find(t => t.name === request.tool);
    if (app.protocolVersion !== MCP_STATELESS_VERSION || !tool?.access?.scopes.length ||
        tool.effect === "read" || tool.credential || request.effect !== tool.effect) return;
  }
  if (request.purpose !== "list") return tools.filter(t => t.name === request.tool);
  if ("onlyChange" in request) return mcpChangeTools(app, request.onlyChange);
  if (!("onlyReads" in request)) return tools;
  if (app.protocolVersion !== MCP_STATELESS_VERSION || !tools.every(t => !!t.access?.principals.length)) return;
  if (request.onlyReads.length < 1 || request.onlyReads.length > MCP_DISCOVERY_WIDTH ||
      request.onlyReads.some((name, i, all) => i > 0 && name <= all[i - 1]!)) return;
  const wanted = new Set(request.onlyReads);
  const found = tools.filter(t => wanted.has(t.name));
  if (found.length !== wanted.size || !distinct(found.map(t => t.name)) || !found.every(isMcpRead)) return;
  return found;
}

type PermitCall = {
  params: { name: string; arguments?: unknown; _meta?: unknown }; receipt?: string | null; fixedInput?: McpFixedReadProof; definition?: string;
};
export async function mcpPermit(app: McpDestinationGrant, call?: PermitCall): Promise<McpPermit> {
  if (!call) return { ...await mcpAuthority(app), purpose: "list" };
  return callGrant(app, call);
}

/** Only a gateway following a live, adjudicated hold may request this.
 * The product sees the authority digest and no reviewer identities. */
export async function mcpApprovedChangePermit(
  app: McpDestinationGrant, call: PermitCall, approval: McpApprovalWitness,
): Promise<McpExchangePermit> {
  const witness = McpApprovalWitness.parse(approval);
  return ApprovedCall.parse({ ...await callGrant(app, call, witness), approval: witness });
}

/** The issuer must check the private selection again after resolving its
 * own live copy of the conditions. Only the signed guard reaches the app. */
export async function mcpLimitedChangePermit(
  app: McpDestinationGrant, call: PermitCall, approval?: McpApprovalWitness,
): Promise<McpExchangePermit> {
  const limits = mcpInputsFor(app.inputLimits, call.params.name);
  const tool = app.tools?.find(t => t.name === call.params.name);
  const selection = tool && mcpInputSelection(tool, limits, call.params.arguments);
  if (!tool || !selection?.length) throw new TypeError("Expected a permitted input selection");
  const permit = await callGrant(app, call, approval, true);
  if (permit.purpose !== "call") throw new TypeError("Expected a change");
  const inputs = await mcpInputGuard(tool, limits, permit.request, selection);
  return LimitedCall.parse({ ...permit, inputs, selection, ...(approval && { approval }) });
}

export async function mcpExchangeInputs(app: McpDestinationGrant, permit: McpExchangePermit) {
  if (permit.purpose !== "call") return true;
  const limits = mcpInputsFor(app.inputLimits, permit.tool);
  if (!("selection" in permit)) return !limits.length && !("inputs" in permit);
  const tool = app.tools?.find(t => t.name === permit.tool);
  return !!tool && matchesMcpInputSelection(tool, limits, permit.request, permit.inputs, permit.selection);
}

async function callGrant(app: McpDestinationGrant, call: PermitCall, approval?: McpApprovalWitness, limited = false): Promise<McpPermit> {
  if (!!mcpInputsFor(app.inputLimits, call.params.name).length !== limited) throw new TypeError("Missing change input check");
  const [binding, request] = await Promise.all([mcpAuthority(app, call.params.name, approval), mcpCallDigest(call.params, call.receipt)]);
  const declared = app.tools?.find(t => t.name === call.params.name);
  const effect = declared?.effect ?? "destructive";
  if (!validReviewGrant(app) || (app.requireChangeReview && (!declared || (effect !== "read" && !call.definition)))) {
    throw new TypeError("Expected a reviewed change");
  }
  if (!matchesMcpApproval(declared && mcpApprovalFor(app.changeApproval, declared), approval)) {
    throw new TypeError("Expected an approved change");
  }
  const meta = call.params._meta;
  const expected = meta && typeof meta === "object" ? (meta as Record<string, unknown>)[MCP_DEFINITION_META] : undefined;
  if (call.definition !== expected || (call.definition !== undefined &&
      (!Hash.safeParse(call.definition).success || !ReceiptId.safeParse(call.receipt).success ||
       !declared?.access?.scopes.length || declared.credential || effect === "read" || app.protocolVersion !== MCP_STATELESS_VERSION))) {
    throw new TypeError("Invalid change definition grant");
  }
  if (call.fixedInput && (call.fixedInput.app !== app.id || effect !== "read" || app.protocolVersion !== MCP_STATELESS_VERSION)) {
    throw new TypeError("Invalid fixed input grant");
  }
  return { ...binding, purpose: "call", tool: call.params.name, effect, request,
    ...(call.definition ? { definition: call.definition } : {}),
    ...(call.fixedInput ? { fixedInput: McpFixedReadProof.parse(call.fixedInput) } : {}) };
}
/** A reviewed scope set and the server's advertised set must agree.
 * Legacy tools are checked against the token when the listing is read. */
export function mcpScopesMatch(declaration: ToolPolicyDeclaration, actual: unknown): boolean {
  const need = declaration.access?.scopes;
  if (!need) return true;
  return Array.isArray(actual) && actual.length === need.length && need.every(scope => actual.includes(scope));
}
export const MCP_IDEMPOTENCY_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

/** A read-only, private extension of the stateless product transport.
 * An observation can never be used as a claim or as permission to retry. */
export const MCP_COMMAND_STATUS = "org.admetos/commands/status";
export const McpStatusParams = z.strictObject({ name: ToolName, reference: Hash, _meta: z.record(z.string(), z.unknown()) });
export const McpCommandEvidence = z.union([
  z.strictObject({ state: z.literal("absent"), operation: Hash }),
  z.strictObject({ state: z.enum(["submitted", "complete"]), operation: Hash, digest: Hash }),
]);
export type McpCommandEvidence = z.infer<typeof McpCommandEvidence>;

export function mcpStatusDigest(params: unknown) {
  return mcpDigest({ method: MCP_COMMAND_STATUS, params });
}

export async function mcpStatusPermit(app: McpDestinationGrant, params: z.input<typeof McpStatusParams>): Promise<McpPermit> {
  const { name: tool } = McpStatusParams.parse(params);
  const declaration = app.tools?.find(t => t.name === tool);
  if (!declaration?.access || declaration.effect === "read" || app.protocolVersion !== MCP_STATELESS_VERSION) {
    throw new Error("Status requires a declared stateless product mutation");
  }
  const [binding, request] = await Promise.all([mcpAuthority(app, tool), mcpStatusDigest(params)]);
  return { ...binding, purpose: "status", tool, effect: declaration.effect, request };
}

type Actor = { kind: string; id: string };

/** Scope the reference so that two products do not see a common key.
 * On the status path the raw key never has to leave the gateway. */
export function mcpOperationReference(org: string, actor: Actor, app: string, tool: string, key: string) {
  return mcpDigest(["admetos.operation-key/v1", org, actor.kind, actor.id, app, tool, key]);
}

/** Re-bind the reference to independently verified claims at the product.
 * A reference alone cannot select another workspace or principal's row. */
export function mcpOperationFromReference(org: string, actor: Actor, app: string, tool: string, reference: string) {
  return mcpDigest(["admetos.operation/v2", org, actor.kind, actor.id, app, tool, reference]);
}

/** Both stores use this identity. Reauthorizing a connection or changing
 * the policy receipt preserves an intent. */
export async function mcpOperationId(org: string, actor: Actor, app: string, tool: string, key: string) {
  return mcpOperationFromReference(org, actor, app, tool, await mcpOperationReference(org, actor, app, tool, key));
}
