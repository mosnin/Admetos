/** One private token-exchange response for a fresh, bounded read
 * discovery. Never accepted as a bearer. Each entry still needs its own
 * audience-bound, destination-bound, selected listing token. */
import { z } from "zod";
import { McpChangeApproval } from "./mcp-change-approval.js";
import { McpEffectiveInputs } from "./mcp-input-limits.js";
import { Slug } from "./ids.js";
import { MCP_STATELESS_VERSION, MCP_SCOPES, McpDestination, federatedToolName } from "./mcp.js";
import { MCP_ACCESS_VERSION, MCP_CATALOG_PAGE_BYTES, MCP_DISCOVERY_WIDTH } from "./mcp-access.js";
import { canonicalMcpReadName, McpReadBudget, type McpReadBudgetRequest } from "./mcp-read-check.js";
import { ToolName, ToolPolicyDeclaration, isMcpRead } from "./policy.js";
import { Scope } from "./scopes.js";

export const MCP_READ_RESOLUTION_RESOURCE = "urn:admetos:mcp:read-resolution";
export const MCP_READ_RESOLUTION_TYPE = "urn:admetos:params:oauth:token-type:mcp-read-resolution";
export const MCP_READ_RESOLUTION_BYTES = MCP_CATALOG_PAGE_BYTES + 192 * 1024;
export const MCP_READ_RESOLUTION_REQUEST_BYTES = 4096;

const app = Slug.refine(id => id !== "admetos");
const hash = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const workspace = z.strictObject({ id: z.string().min(1).max(256), slug: Slug });
const ordered = (values: string[]) => values.every((v, i) => !i || values[i - 1]! < v);
const target = z.strictObject({
  app, destination: hash, reads: z.array(ToolName).min(1).max(MCP_DISCOVERY_WIDTH).refine(ordered),
}).refine(t => t.reads.every(name => !!canonicalMcpReadName(federatedToolName(t.app, name))));
export const McpReadResolutionRequest = z.strictObject({
  v: z.literal(1), accessVersion: z.literal(MCP_ACCESS_VERSION), nonce: z.uuidv4(), org: workspace,
  checkBudget: z.literal(true).optional(),
  targets: z.array(target).min(1).max(MCP_DISCOVERY_WIDTH)
    .refine(rows => ordered(rows.map(t => t.app)) && rows.reduce((n, row) => n + row.reads.length, 0) <= MCP_DISCOVERY_WIDTH),
});
export type McpReadResolutionRequest = z.infer<typeof McpReadResolutionRequest>;

/** Combined checks have no separate list of requested names to trust.
 * Both peers derive one canonical order. Only the public response
 * converts it back to presentation order. */
export function resolutionBudgetRequest(input: McpReadResolutionRequest): McpReadBudgetRequest | undefined {
  if (!input.checkBudget) return;
  return { v: 1, accessVersion: input.accessVersion, nonce: input.nonce, org: input.org,
    reads: input.targets.flatMap(t => t.reads.map(name => federatedToolName(t.app, name))).sort() };
}

const product = z.strictObject({
  id: app, name: z.string().min(1).max(60), mcp: McpDestination,
  protocolVersion: z.literal(MCP_STATELESS_VERSION), restricted: z.literal(true).optional(),
  requireChangeReview: z.literal(true).optional(), changeApproval: McpChangeApproval.optional(),
  inputLimits: McpEffectiveInputs.optional(),
  scopes: z.array(Scope.refine(s => MCP_SCOPES.includes(s))).min(1).max(MCP_SCOPES.length)
    .refine(scopes => new Set(scopes).size === scopes.length),
  tools: z.array(ToolPolicyDeclaration).min(1).max(500)
    .refine(tools => tools.every(t => !!t.access) && new Set(tools.map(t => t.name)).size === tools.length),
});
export const McpReadResolutionEnvelope = z.strictObject({
  v: z.literal(1), accessVersion: z.literal(MCP_ACCESS_VERSION), request: hash, org: workspace,
  budget: McpReadBudget.optional(),
  entries: z.array(z.strictObject({
    product, access_token: z.string().min(1).max(16384), scope: z.string().min(1).max(2048),
  })).max(MCP_DISCOVERY_WIDTH).refine(entries => ordered(entries.map(e => e.product.id))),
});
export type McpReadResolutionEnvelope = z.infer<typeof McpReadResolutionEnvelope>;

/** Missing or unapproved names stay out. Both peers independently
 * intersect the exact request with the complete current grant. */
export function resolvedReadNames(tools: readonly ToolPolicyDeclaration[], names: readonly string[]) {
  return tools.filter(t => names.includes(t.name) && isMcpRead(t)).map(t => t.name).sort();
}
