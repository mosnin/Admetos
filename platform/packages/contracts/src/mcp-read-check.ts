import { z } from "zod";
import { MCP_FIXED_INPUT_TOOLS } from "./mcp-read-inputs.js";
import { MCP_READ_GROUP_LIMIT } from "./mcp-read-issuance.js";
import { Slug } from "./ids.js";
import { MCP_ACCESS_VERSION, MCP_DISCOVERY_WIDTH } from "./mcp-access.js";
import { McpSearchDetails, splitFederatedToolName } from "./mcp.js";
import { isMcpRead, ToolName, type ToolPolicyDeclaration } from "./policy.js";
import { hasCredentialPrefix } from "./tokens.js";

/** One directory snapshot and at most one wave of signed list grants.
 * Only canonical names. Neither product arguments nor an action can
 * enter the check. The response has one slot per name in request order. */
export const MCP_READ_CHECK_LIMIT = MCP_DISCOVERY_WIDTH;
export const MCP_READ_CHECK_VERSION = 1;
export const MCP_PREPARED_READ_VERSION = 2;
export const MCP_BUDGET_CHECK_VERSION = 3;
export const MCP_TICKET_PLAN_VERSION = 4;
// This check always pays for exactly two separate listing windows.
const twoWindows: 12 = MCP_FIXED_INPUT_TOOLS;
export const MCP_TICKET_PLAN_LIMIT = twoWindows;
export const MCP_TICKET_PLAN_MIN = MCP_READ_CHECK_LIMIT + 1;
/** Opaque comparison value for one connection's observed read.
 * Never a permission, operation identifier, receipt or signature. */
export const McpReadGuard = z.string().length(71).regex(/^sha256:[0-9a-f]{64}$/);
/** Resolve once for callers grouping a bounded list of canonical names. */
export function canonicalMcpProductName(value: string) {
  if (typeof value !== "string" || value.length > 192) return;
  const parts = splitFederatedToolName(value);
  if (parts && !hasCredentialPrefix(value) && !hasCredentialPrefix(parts.tool) && parts.appId !== "admetos" &&
      Slug.safeParse(parts.appId).success && ToolName.safeParse(parts.tool).success) return parts;
}
export const canonicalMcpReadName = canonicalMcpProductName;
const name = z.string().max(192).refine(value => !!canonicalMcpReadName(value));
export const McpReadNames = z.array(name).min(1).max(MCP_READ_CHECK_LIMIT)
  .refine(names => names.length === new Set(names).size);

/** A separate request form leaves the width of every existing wire and
 * downstream selection unchanged. Require unique, canonical read names. */
export const McpTicketPlanNames = z.array(name).min(MCP_TICKET_PLAN_MIN).max(MCP_TICKET_PLAN_LIMIT)
  .refine(names => names.length === new Set(names).size);

/** Group only validated names. Retain request order separately. */
export function mcpReadTargets(names: readonly string[]) {
  const targets = new Map<string, Set<string>>();
  for (const value of names) {
    const { appId, tool } = splitFederatedToolName(value)!;
    let tools = targets.get(appId);
    if (!tools) { tools = new Set(); targets.set(appId, tools); }
    tools.add(tool);
  }
  return targets;
}

const details = McpSearchDetails.refine(d => !!d.requiredScopes?.length && !!d.principals?.length &&
  !d.returnsCredential && !d.requiresIdempotencyKey && !d.areas.includes("secrets"));
const listed = z.strictObject({ name, state: z.literal("listed"), effect: z.literal("read"), details });
const gaps = [
  z.strictObject({ name, state: z.literal("schema_omitted"), effect: z.literal("read") }),
  z.strictObject({ name, state: z.literal("unavailable") }),
] as const;
function consistent(result: { complete: boolean; reads: { name: string; state: string }[] }) {
  return result.complete === result.reads.every(row => row.state === "listed") &&
    result.reads.length === new Set(result.reads.map(r => r.name)).size;
}
const slot = z.discriminatedUnion("state", [listed, ...gaps]);
export const McpReadCheck = z.strictObject({
  readCheck: z.literal(MCP_READ_CHECK_VERSION),
  complete: z.boolean(),
  reads: z.array(slot).min(1).max(MCP_READ_CHECK_LIMIT),
}).refine(consistent);
export type McpReadCheck = z.infer<typeof McpReadCheck>;

const prepared = z.discriminatedUnion("state", [listed.extend({ ifReadMatches: McpReadGuard }), ...gaps]);
export const McpPreparedReads = z.strictObject({
  readCheck: z.literal(MCP_PREPARED_READ_VERSION),
  complete: z.boolean(),
  reads: z.array(prepared).min(1).max(MCP_READ_CHECK_LIMIT),
}).refine(consistent).refine(result => {
  const guards = result.reads.flatMap(row => row.state === "listed" ? [row.ifReadMatches] : []);
  return guards.length === new Set(guards).size;
});
export type McpPreparedReads = z.infer<typeof McpPreparedReads>;

/** Private, delegated directory request. The nonce binds this response to
 * one fresh check across a trusted service binding. Keep names out of URLs.
 * No record arguments, approval digests or ticket positions on this wire. */
export const MCP_BUDGET_REQUEST_BYTES = 4096;
export const McpReadBudgetRequest = z.strictObject({
  v: z.literal(1), accessVersion: z.literal(MCP_ACCESS_VERSION), nonce: z.uuidv4(),
  org: z.strictObject({ id: z.string().min(1).max(256), slug: Slug }), reads: McpReadNames,
});
export type McpReadBudgetRequest = z.infer<typeof McpReadBudgetRequest>;

/** A single issuer statement checks all the named grants. Only a bit
 * survives. In particular no shared headroom or ticket index travels. */
export const McpTicketPlanRequest = McpReadBudgetRequest.extend({
  v: z.literal(2), reads: McpTicketPlanNames,
});
export type McpTicketPlanRequest = z.infer<typeof McpTicketPlanRequest>;
export const McpBudgetRequest = z.discriminatedUnion("v", [McpReadBudgetRequest, McpTicketPlanRequest]);
export type McpBudgetRequest = z.infer<typeof McpBudgetRequest>;
const mode = z.enum(["no_ticket_limit", "per_tool", "shared"]);
export const McpTicketPlanDecision = z.strictObject({ mode, fits: z.boolean() })
  .refine(d => !d.fits || d.mode !== "no_ticket_limit");
export type McpTicketPlanDecision = z.infer<typeof McpTicketPlanDecision>;
export const McpTicketPlanReply = z.strictObject({ request: McpReadGuard, plan: McpTicketPlanDecision });

/** Only called with current, authority-filtered products. The product
 * listing can still remove these names before the public projection. */
export function declaredMcpBudgetReads(reads: readonly string[], apps: readonly {
  id: string; tools?: readonly ToolPolicyDeclaration[];
}[]) {
  return reads.filter(n => {
    const parts = canonicalMcpReadName(n);
    if (!parts) return false;
    const entry = apps.find(a => a.id === parts.appId)?.tools?.find(t => t.name === parts.tool);
    return !!entry?.access && isMcpRead(entry);
  });
}

/** The budget only describes the requested and still visible names.
 * Shared counts saturate at that width. Neither placement in this array
 * nor the name of any unlisted read can disclose a ticket index. */
export const McpReadBudget = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("no_ticket_limit") }),
  z.strictObject({ mode: z.literal("shared"), available: z.number().int().min(0).max(MCP_READ_CHECK_LIMIT) }),
  z.strictObject({
    mode: z.literal("per_tool"),
    spent: z.array(name).max(MCP_READ_CHECK_LIMIT).refine(names => names.length === new Set(names).size),
    // Report the exact width only when every required tool is listed.
    requiredGroup: z.union([z.literal(2), z.literal(MCP_READ_GROUP_LIMIT), z.literal("incomplete")]).optional(),
  }),
]);
export type McpReadBudget = z.infer<typeof McpReadBudget>;
export const McpReadBudgetReply = z.strictObject({ request: McpReadGuard, budget: McpReadBudget });

/** Restrict an issuer snapshot to a smaller (possibly empty) listing.
 * Use request order throughout. Applying two restrictions is equivalent
 * to restricting directly to their intersection for nested listings. */
export function projectMcpReadBudget(budget: McpReadBudget, listed: readonly string[]): McpReadBudget {
  switch (budget.mode) {
    case "shared": return { mode: "shared", available: Math.min(budget.available, listed.length) };
    case "per_tool": {
      const { requiredGroup } = budget;
      return { mode: "per_tool", spent: listed.filter(n => budget.spent.includes(n)),
        ...(requiredGroup && { requiredGroup: listed.length === requiredGroup ? requiredGroup : "incomplete" as const }) };
    }
    case "no_ticket_limit": return { mode: "no_ticket_limit" };
  }
}

export function mcpReadBudgetFits(budget: McpReadBudget, width: number) {
  if (!Number.isSafeInteger(width) || width < 1 || width > MCP_READ_CHECK_LIMIT) return false;
  switch (budget.mode) {
    case "shared": return budget.available === width;
    case "per_tool": return !budget.spent.length && (budget.requiredGroup === undefined || budget.requiredGroup === width);
    case "no_ticket_limit": return true;
  }
}

/** 'complete' still describes the schema check. 'fits' additionally
 * requires sufficient unspent issuer tickets and a configured route for
 * any mandatory group at that instant. No claim
 * of input match, future issuance, authorization, delivery or retry safety. */
export const McpReadBudgetCheck = z.strictObject({
  readCheck: z.literal(MCP_BUDGET_CHECK_VERSION), complete: z.boolean(), fits: z.boolean(),
  // Public gateway only, after every required name has been listed.
  groupUnavailable: z.literal(true).optional(),
  budget: McpReadBudget, reads: z.array(prepared).min(1).max(MCP_READ_CHECK_LIMIT),
}).refine(consistent).refine(result => {
  const listed = result.reads.filter(r => r.state === "listed");
  if (listed.length !== new Set(listed.map(r => r.ifReadMatches)).size) return false;
  const budget = result.budget;
  if (result.groupUnavailable && (!result.complete || budget.mode !== "per_tool" ||
      typeof budget.requiredGroup !== "number")) return false;
  if (budget.mode === "shared" && budget.available > listed.length) return false;
  if (budget.mode === "per_tool") {
    const visible = listed.map(r => r.name);
    if (budget.requiredGroup !== undefined &&
        (budget.requiredGroup === "incomplete" ? visible.length >= MCP_READ_GROUP_LIMIT : budget.requiredGroup !== visible.length)) return false;
    let last = -1;
    for (const name of budget.spent) {
      const index = visible.indexOf(name);
      if (index <= last) return false;
      last = index;
    }
  }
  return result.fits === (result.complete && !result.groupUnavailable && mcpReadBudgetFits(budget, result.reads.length));
});
export type McpReadBudgetCheck = z.infer<typeof McpReadBudgetCheck>;

/** A plan has no per-name balance projection. Suppress any positive
 * decision on a missing entry, repeated guard or unmetered credential. */
export const McpTicketPlanCheck = z.strictObject({
  readCheck: z.literal(MCP_TICKET_PLAN_VERSION), complete: z.boolean(), fits: z.boolean(), mode,
  reads: z.array(prepared).min(MCP_TICKET_PLAN_MIN).max(MCP_TICKET_PLAN_LIMIT),
}).refine(consistent).refine(result => {
  if (result.fits && (!result.complete || result.mode === "no_ticket_limit")) return false;
  const guards = result.reads.flatMap(row => row.state === "listed" ? [row.ifReadMatches] : []);
  return guards.length === new Set(guards).size;
});
export type McpTicketPlanCheck = z.infer<typeof McpTicketPlanCheck>;
