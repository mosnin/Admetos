import { z } from "zod";
import { Slug } from "./ids.js";
import { McpDestination } from "./mcp.js";
import { mcpDigest } from "./mcp-access.js";
import { McpReadTicket, ToolName } from "./policy.js";

/** A second, operator-owned ceiling on metadata delivered to agents.
 * This is a comparison with a reviewed artifact. It grants no authority. */
export const McpToolDefinition = z.strictObject({
  name: ToolName,
  readTicket: McpReadTicket.optional(),
  digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  // Opt-in per local name. The provider owns just the input schema.
  providerInput: z.literal(true).optional(),
});
export type McpToolDefinition = z.infer<typeof McpToolDefinition>;

export const McpProductDefinitions = z.strictObject({
  app: Slug.refine(s => s !== "admetos"),
  url: McpDestination,
  tools: z.array(McpToolDefinition).min(1).max(500)
    .refine(rows => new Set(rows.map(row => row.name)).size === rows.length),
});
export type McpProductDefinitions = z.infer<typeof McpProductDefinitions>;

/** A portable metadata proposal cannot choose a network path. Only this
 * separate deployment record can activate the product or allow egress. */
export const McpDeploymentProduct = McpProductDefinitions.extend({
  transport: z.enum(["service", "public", "disabled"]),
});
export type McpDeploymentProduct = z.infer<typeof McpDeploymentProduct>;

export const McpDefinitionPolicy = z.strictObject({
  format: z.literal("admetos.mcp-definitions/v2"),
  products: z.array(McpDeploymentProduct).max(2048)
    .refine(rows => new Set(rows.map(row => row.app)).size === rows.length)
    .refine(rows => {
      const active = rows.filter(row => row.transport !== "disabled");
      return new Set(active.map(row => row.url)).size === active.length;
    }),
});
export type McpDefinitionPolicy = z.infer<typeof McpDefinitionPolicy>;

/** Select the reviewed deployment table without copying it into an
 * environment variable. A small explicit route list can narrow this set. */
export const MCP_REVIEWED_ROUTES = "reviewed";

export function mcpServiceRoute(app: string, url: string) {
  return { app, url, binding: "MCP_PRODUCT_" + app.toUpperCase().replaceAll("-", "_") };
}
export type McpProductRoute = ReturnType<typeof mcpServiceRoute> | { app: string; url: string; public: true };

export function mcpDeploymentRoutes(policy: McpDefinitionPolicy): McpProductRoute[] {
  const active: McpProductRoute[] = [];
  for (const { app, url, transport } of policy.products) {
    if (transport === "service") active.push(mcpServiceRoute(app, url));
    if (transport === "public") active.push({ app, url, public: true });
  }
  return active;
}

/** Canonicalize the whole wire definition including normally discarded
 * vendor extensions. A distinct domain avoids interpreting a static digest
 * as permission to vary the input. Object-key order has no significance. */
export function mcpDefinitionDigest(tool: Record<string, unknown>, providerInput = false): Promise<string> {
  if (!providerInput) return mcpDigest(tool);
  const { inputSchema: _, ...other } = tool;
  return mcpDigest(["admetos.mcp-provider-input/v1", other]);
}
