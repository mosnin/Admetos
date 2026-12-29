import { z } from "zod";
import { Slug } from "./ids.js";
import { MCP_DISCOVERY_WIDTH } from "./mcp-access.js";
import { McpSearchDetails, splitFederatedToolName } from "./mcp.js";
import { ToolName } from "./policy.js";
import { hasCredentialPrefix } from "./tokens.js";

/** One directory snapshot and at most one wave of signed list grants.
 * Only canonical names. Neither product arguments nor an action can
 * enter the check. The response has one slot per name in request order. */
export const MCP_READ_CHECK_LIMIT = MCP_DISCOVERY_WIDTH;
export const MCP_READ_CHECK_VERSION = 1;
export const MCP_PREPARED_READ_VERSION = 2;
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
