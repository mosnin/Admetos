import { z } from "zod";
import { Slug } from "./ids.js";
import { mcpDigest } from "./mcp-access.js";
import { MCP_SCOPES, type McpSearchDetails } from "./mcp.js";
import { MCP_READ_CHECK_LIMIT, McpReadNames, mcpReadTargets } from "./mcp-read-check.js";
import { MCP_READ_LIST, mcpReadGroups, parseMcpReadList } from "./mcp-read-list.js";
import { SensitiveArea, ToolOutput } from "./policy.js";
import { Scope } from "./scopes.js";
import { hasCredentialPrefix } from "./tokens.js";

// Local review material only. A task has no destinations, argument
// templates, conditions, callbacks, identity, grant or executable steps.
const words = z.string().min(4).max(240).regex(/^[A-Z][a-zA-Z0-9 ',.()-]*[a-zA-Z0-9.?)]$/);
const step = z.strictObject({ name: z.string().max(192), use: words });
const plan = {
  id: Slug.refine(s => !hasCredentialPrefix(s)),
  title: words.max(64), question: words, compare: words, caution: words,
};
function distinctProducts(steps: { name: string }[]) {
  const names = McpReadNames.safeParse(steps.map(t => t.name));
  return names.success && mcpReadTargets(names.data).size > 1;
}
export const McpWorkflowSource = z.strictObject({
  format: z.literal("admetos.read-workflows/v1"),
  workflows: z.array(z.strictObject({
    ...plan, steps: z.array(step).min(2).max(MCP_READ_CHECK_LIMIT).refine(distinctProducts),
  })).min(1).max(16).refine(rows => new Set(rows.map(w => w.id)).size === rows.length),
});
export type McpWorkflowSource = z.infer<typeof McpWorkflowSource>;

const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const actors = ["admin", "agent", "member", "owner"] as const;
const ordered = (values: readonly string[]) => values.every((v, i) => !i || v > values[i - 1]!);
const audiences = z.array(z.enum(actors)).min(1).max(actors.length).refine(ordered);
const scopes = z.array(Scope.refine(s => MCP_SCOPES.includes(s))).min(1).max(MCP_SCOPES.length).refine(ordered);
const reviewed = step.extend({
  projection: digest, providerInput: z.boolean(), scopes, audiences,
  areas: z.array(SensitiveArea.exclude(["secrets"])).max(SensitiveArea.options.length).refine(ordered),
  output: ToolOutput,
});
const product = z.strictObject({ app: Slug, scopes, release: digest, guide: digest });

/** Only complete workflows can become portable lists. A mixed spending
 * scope on any one read means manual review for the entire workflow. */
export const McpReadWorkflow = z.strictObject({
  ...plan, format: z.literal("admetos.read-workflow/v1"), reviewId: digest,
  steps: z.array(reviewed).min(2).max(MCP_READ_CHECK_LIMIT).refine(distinctProducts),
  audiences, readList: z.boolean(),
  products: z.array(product).min(2).max(MCP_READ_CHECK_LIMIT),
}).refine(w => {
  if (!distinctProducts(w.steps)) return false;
  const eligible = actors.filter(actor => w.steps.every(t => t.audiences.includes(actor)));
  if (eligible.join() !== w.audiences.join()) return false;
  const rows = w.steps.map(({ name, scopes }) => ({ name, scopes }));
  const principal = eligible[0] === "agent" ? "agent" : "person";
  const text = [MCP_READ_LIST + " " + principal,
    ...rows.map(t => [t.name, ...t.scopes].join(" "))].join("\n");
  if (!!parseMcpReadList(text) !== w.readList) return false;
  const groups = mcpReadGroups({ principal, rows });
  return groups.length === w.products.length && groups.every((g, i) =>
    g.app === w.products[i]!.app && g.scopes.join() === w.products[i]!.scopes.join());
});
export type McpReadWorkflow = z.infer<typeof McpReadWorkflow>;

/** The policy and schemas visible in checkReads. Object order and
 * ordering within permission sets have no significance. Only explicitly
 * provider-owned inputs vary. A host must inspect those every time. */
export function mcpReadProjection(name: string, details: McpSearchDetails, providerInput: boolean) {
  const { inputSchema, areas, requiredScopes, principals, personRoles, ...rest } = details;
  return mcpDigest(["admetos.read-projection/v1", name, providerInput, {
    ...rest, areas: [...areas].sort(), requiredScopes: [...(requiredScopes ?? [])].sort(),
    principals: [...(principals ?? [])].sort(), ...(personRoles ? { personRoles: [...personRoles].sort() } : {}),
    ...(!providerInput ? { inputSchema } : {}),
  }]);
}
