import { mcpAgentRank, mcpFixedReadBoundary, mcpGraphSelection, mcpSafetyRank, type McpBoundary, type McpClientRules } from "./mcp-access.js";
import { relaxesMcpApproval } from "./mcp-change-approval.js";
import { relaxesMcpInputLimits } from "./mcp-input-limits.js";
import { mcpReadInputNames } from "./mcp-read-inputs.js";

export const MCP_SELECTION_FORMAT = "admetos.mcp.selection/v1";
export type McpSelectionKind = "workspace" | "team" | "person" | "client" | "key" | "agent";

export function mcpBoundaryBytes(kind: McpSelectionKind) {
  return (kind === "team" ? 64 : 512) * 1024;
}

export function mcpParentSelection(kind: McpSelectionKind) {
  return kind === "workspace" || kind === "team" || kind === "person";
}

export function mcpBoundaryApplies(kind: McpSelectionKind, boundary: McpBoundary) {
  return (!mcpFixedReadBoundary(boundary) || kind === "key") &&
    (!boundary.clients || kind === "workspace") &&
    (!boundary.agentReads || kind === "agent") &&
    (!boundary.requireSelection || mcpParentSelection(kind));
}

/** Reasons only. Reporting identifiers, scope or tool names from a saved
 * record could reveal something no longer visible to the editor. */
export const MCP_SELECTION_REASONS = {
  access: "product or graph access",
  safety: "read and action restrictions",
  fewerApprovers: "changes with fewer independent people or administrators",
  changeInputs: "permitted change inputs or product versions",
  directChanges: "direct changes without a matching preview",
  enrollment: "connections without a selection",
  selected: "connections that require a selection",
  time: "time allowed",
  readGrants: "lifetime read grants",
  readInputs: "per-tool argument restrictions",
  keys: "access keys",
  agents: "agents",
  specialists: "specialists",
  oauth: "OAuth registrations, callbacks, sender proofs or ticket rules",
  unknown: "requests without a connection type",
  graph: "workspace graph",
  catalog: "inherited and future apps",
  apps: "selected apps",
  bindings: "app versions or installation grants",
  tools: "selected tools",
  scopes: "app scopes",
} as const;
export type McpSelectionReason = keyof typeof MCP_SELECTION_REASONS;

const empty = (b: McpBoundary) => b.mode === "off" || b.safety === "paused" ||
  (b.mode === "custom" && !b.graph && !b.apps.length) ||
  (!!b.clients && b.clients.oauth === "approved" && !b.clients.approved.length &&
    !b.clients.keys && !b.clients.agents && !b.clients.specialists);

function compareClients(a: McpClientRules | undefined, b: McpClientRules | undefined, more: Set<McpSelectionReason>) {
  if (!a) return;
  if (!b) more.add("unknown");
  const agents = (c?: McpClientRules) => c?.agents === false ? 0 : mcpAgentRank(c?.agentReads);
  if (agents(b) > agents(a)) more.add("agents");
  for (const key of ["keys", "specialists"] as const) {
    if (!a[key] && (!b || b[key])) more.add(key);
  }
  if (a.requireKeyTickets && (!b || b.keys && !b.requireKeyTickets)) more.add("keys");
  const permitsOAuth = b?.oauth !== "approved" || b.approved.length > 0;
  if (permitsOAuth && ((a.requireDpop && !b?.requireDpop) ||
      (a.requireOAuthTickets && !b?.requireOAuthTickets))) more.add("oauth");
  if (a.oauth === "approved") {
    if (!b || b.oauth === "all" || b.approved.length > a.approved.length) more.add("oauth");
    else if (b.approved.length) {
      const pins = new Map(a.approved.map(p => [p.id, p.binding]));
      if (b.approved.some(p => pins.get(p.id) !== p.binding)) more.add("oauth");
    }
  }
}

function containsAll(allowed: readonly string[], selected: readonly string[]) {
  // All three schemas enforce distinct names. A longer list therefore
  // has a witness even before we inspect individual names.
  if (selected === allowed || selected.length === 0) return true;
  if (selected.length > allowed.length) return false;
  if (selected.length === 1) return allowed.includes(selected[0]!);
  if (allowed.length <= 8) return selected.every(name => allowed.includes(name));
  // Long edits usually preserve most applications. Reuse a matching
  // prefix only for this call. A reordered list still gets a set test.
  let i = 0;
  while (i < selected.length && selected[i] === allowed[i]) i++;
  if (i === selected.length) return true;
  const names = new Set(allowed);
  for (; i < selected.length; i++) if (!names.has(selected[i]!)) return false;
  return true;
}

/** Find axes where b may admit more than a. Interpret each setting across
 * all times and other valid limits, not just today's visible installation.
 * A custom individual selection also satisfies a mandatory enrollment gate.
 * Product grants are rectangles of names × scopes at one exact binding.
 * Never expand those rectangles, enumerate clients or materialize a catalog. */
function additions(parent: boolean, a: McpBoundary, b: McpBoundary): McpSelectionReason[] {
  if (b.mode === "off" || empty(b)) return [];
  if (a.mode === "off" || empty(a)) return ["access"];
  const more = new Set<McpSelectionReason>();
  if (mcpSafetyRank(a.safety) < mcpSafetyRank(b.safety)) more.add("safety");
  if ((a.requireChangeReview || a.changeApproval) && !b.requireChangeReview && !b.changeApproval) more.add("directChanges");
  if (relaxesMcpApproval(a.changeApproval, b.changeApproval)) more.add("fewerApprovers");
  if (relaxesMcpInputLimits(a.inputLimits, b.inputLimits)) more.add("changeInputs");
  if (mcpAgentRank(b.agentReads) > mcpAgentRank(a.agentReads)) more.add("agents");
  if (parent && a.requireSelection && !b.requireSelection) more.add("enrollment");
  if (!parent && a.mode === "inherit" && b.mode === "custom") more.add("selected");
  if ((b.expiresAt ?? Infinity) > (a.expiresAt ?? Infinity)) more.add("time");
  if (a.mode === "custom" && a.readGrantLimit !== undefined &&
      (b.mode === "inherit" || (b.readGrantLimit ?? Infinity) > a.readGrantLimit ||
        (a.oncePerTool && !b.oncePerTool && (b.readGrantLimit ?? Infinity) > 1))) more.add("readGrants");
  if (a.mode === "custom" && a.fixedReadInputs) {
    // Distinct random salts are incomparable without the original values.
    // Check corresponding names, including after a subset shifts slots.
    const prior = a.fixedReadInputs;
    const next = b.mode === "custom" ? b.fixedReadInputs : undefined;
    // Removing any companion from a required set can permit an
    // independent debit even when the remaining reads are unchanged.
    if (prior.issueTogether && (!next?.issueTogether || b.mode !== "custom" ||
        mcpReadInputNames(a.apps).join() !== mcpReadInputNames(b.apps).join())) more.add("readGrants");
    if (b.mode === "inherit" || !next || next.nonce !== prior.nonce) more.add("readInputs");
    else {
      const slots = new Map(mcpReadInputNames(a.apps).map((name, i) => [name, prior.hashes[i]]));
      if (mcpReadInputNames(b.apps).some((name, i) => slots.get(name) !== next.hashes[i])) more.add("readInputs");
    }
  }
  compareClients(a.clients, b.clients, more);
  if (a.mode === "custom") {
    if (!containsAll(mcpGraphSelection(a), mcpGraphSelection(b))) more.add("graph");
    if (b.mode === "inherit") more.add("catalog");
    else {
      const old = a.apps.length > 1 ? new Map(a.apps.map(app => [app.app, app])) : undefined;
      for (const app of b.apps) {
        const prior = old ? old.get(app.app) : a.apps[0]?.app === app.app ? a.apps[0] : undefined;
        if (!prior) more.add("apps");
        else {
          if (prior.binding !== app.binding) more.add("bindings");
          if (!containsAll(prior.tools, app.tools)) more.add("tools");
          if (!containsAll(prior.scopes, app.scopes)) more.add("scopes");
        }
      }
    }
  }
  return [...more].sort();
}

// Report credential transitions independently of today's enrollment,
// product selection, pause and registration list. Blocking all keys is
// stricter than keeping only keys with one ticket per tool.
function ticketChanges(a?: McpClientRules, b?: McpClientRules) {
  const keyRank = (r?: McpClientRules) => r?.keys === false ? 0 : r?.requireKeyTickets ? 1 : 2;
  if (a?.requireKeyTickets === b?.requireKeyTickets && a?.requireOAuthTickets === b?.requireOAuthTickets) return {};
  const additions = (left?: McpClientRules, right?: McpClientRules) => {
    const more: ("oauth" | "keys")[] = [];
    if (left?.requireOAuthTickets && !right?.requireOAuthTickets) more.push("oauth");
    if (keyRank(left) < keyRank(right)) more.push("keys");
    return more;
  };
  return { ticketRules: { mayExpand: additions(a, b), mayReduce: additions(b, a) } };
}

/** Partial order on abstract product and graph ceilings only. Inputs must
 * be validated boundaries for the same target. No result grants access. */
export function compareMcpBoundaries(kind: McpSelectionKind, before: McpBoundary, after: McpBoundary) {
  if (!mcpBoundaryApplies(kind, before) || !mcpBoundaryApplies(kind, after)) {
    throw new TypeError("Invalid selection for this target");
  }
  const parent = mcpParentSelection(kind);
  const limits = relationOf(parent, before, after);
  // Retain a credential change even on a disabled target. It may
  // matter when a dormant selection is restored later.
  const rank = (b: McpBoundary) => b.clients?.agents === false ? 0 : mcpAgentRank(b.clients?.agentReads ?? b.agentReads);
  const prior = rank(before), future = rank(after);
  return {
    ...limits,
    ...ticketChanges(before.clients, after.clients),
    ...(prior !== future ? { agentCredentials: { mayExpand: prior < future, mayReduce: prior > future } } : {}),
    ...(compareSafety(parent, before, after) ?? {}),
  };
}

// Validated settings consist of bounded records, dense arrays and JSON
// primitives. Object order and absent optional fields have no effect.
// Array order still matters, even when two grants permit the same set.
function identicalSelection(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length &&
    a.every((entry, i) => identicalSelection(entry, b[i]));
  if (Array.isArray(b)) return false;
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  for (const key of Object.keys(left)) {
    if (!identicalSelection(left[key], Object.hasOwn(right, key) ? right[key] : undefined)) return false;
  }
  for (const key of Object.keys(right)) {
    if (!Object.hasOwn(left, key) && right[key] !== undefined) return false;
  }
  return true;
}

function restricted(b: McpBoundary) {
  return b.safety || b.requireChangeReview || b.changeApproval || b.inputLimits || b.agentReads;
}

// A pause can hide unrelated edits. Compare the stored choices too.
// Skip the object copies when neither side carries an extra restriction.
function compareSafety(parent: boolean, before: McpBoundary, after: McpBoundary) {
  if (!restricted(before) && !restricted(after)) return;
  const { safety: previous, requireChangeReview: wasRequired, changeApproval: oldApproval, inputLimits: oldInputs, agentReads: oldReads, ...a } = before;
  const { safety: next, requireChangeReview: required, changeApproval: newApproval, inputLimits: inputs, agentReads: reads, ...b } = after;
  const identical = identicalSelection(a, b);
  const mayExpand = relaxesMcpInputLimits(oldInputs, inputs);
  return {
    ...(oldInputs || inputs ? { changeInputs: { mayExpand, mayReduce: relaxesMcpInputLimits(inputs, oldInputs) } } : {}),
    underlying: {
      identical,
      ...relationOf(parent, a, b, identical),
      relaxesSafety: mcpSafetyRank(next) > mcpSafetyRank(previous) || (!!wasRequired && !required) ||
        relaxesMcpApproval(oldApproval, newApproval) || mayExpand || mcpAgentRank(reads) > mcpAgentRank(oldReads),
    },
  };
}

function relationOf(parent: boolean, before: McpBoundary, after: McpBoundary, identical = false) {
  const mayExpand = identical ? [] : additions(parent, before, after);
  const mayReduce = identical ? [] : additions(parent, after, before);
  const relation = mayExpand.length ? mayReduce.length ? "mixed" : "broader" :
    mayReduce.length ? "narrower" : "equivalent";
  return { relation, mayExpand, mayReduce } as const;
}
export type McpSelectionComparison = ReturnType<typeof compareMcpBoundaries>;
