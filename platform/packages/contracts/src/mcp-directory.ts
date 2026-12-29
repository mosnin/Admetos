import { z } from "zod";
import { Slug } from "./ids.js";
import { MCP_STATELESS_VERSION, McpDestination } from "./mcp.js";
import { MCP_READ_LIST_APPS } from "./mcp-read-list.js";
import { MCP_DISCOVERY_WIDTH } from "./mcp-access.js";
import { PolicyEffect, type ToolPolicyDeclaration } from "./policy.js";

export const McpCatalogView = z.enum(["browse", ...PolicyEffect.options]);
export type McpCatalogView = z.infer<typeof McpCatalogView>;
export const MCP_CATALOG_VIEW_VERSION = 1;

/** A small indexed lookup. A versioned acknowledgement distinguishes
 * a complete selection from a pre-upgrade single-app directory reply. */
export const MCP_DIRECTORY_SELECTION_VERSION = 1;
const selection = (width: number) => z.array(Slug.refine(id => id !== "admetos"))
  .min(1).max(width).refine(ids => ids.every((id, i) => i === 0 || ids[i - 1]! < id));
export const McpDirectorySelection = selection(MCP_DISCOVERY_WIDTH);
export const MCP_TICKET_DIRECTORY_VERSION = 2;
/** Used only for authenticated budget request v2. Never accept a wider GET. */
export const McpTicketDirectorySelection = selection(MCP_READ_LIST_APPS);

/** A name and destination are enough to check operator routing for an app
 * picker. This shape has no grant, scopes or tool declarations. */
export const McpBrowseApp = z.strictObject({
  id: Slug.refine(id => id !== "admetos"),
  name: z.string().max(60),
  mcp: McpDestination,
  protocolVersion: z.literal(MCP_STATELESS_VERSION),
});
export type McpBrowseApp = z.infer<typeof McpBrowseApp>;

interface Entry {
  id: string;
  name: string;
  mcp: string;
  protocolVersion?: typeof MCP_STATELESS_VERSION;
  tools?: ToolPolicyDeclaration[];
}

/** Deployed enterprise endpoints require complete access declarations.
 * Only apply this predicate to validated, current directory entries. */
export function currentMcpProduct(app: Entry) {
  return app.protocolVersion === MCP_STATELESS_VERSION && !!app.tools?.length &&
    app.tools.every(t => !!t.access?.principals.length);
}

/** Project AFTER normal live authorization and pagination. Preserve every
 * visible position for validation, even if no app in this window matches.
 * A matching product must carry all its authorized declarations because
 * its complete grant will be used for token binding and cache isolation. */
export function projectMcpDirectory<T extends Entry>(apps: T[], view: McpCatalogView) {
  const entries = apps.map(app => {
    if (currentMcpProduct(app)) {
      if (view === "browse") {
        return { id: app.id, name: app.name, mcp: app.mcp, protocolVersion: MCP_STATELESS_VERSION } satisfies McpBrowseApp;
      }
      if (app.tools!.some(t => t.effect === view)) return app;
    }
    return { id: app.id };
  });
  // A dense effect window is already optimal in the existing full format.
  // Preserve that format for mixed deployments, even for an empty page.
  if (view !== "browse" && entries.every((entry, i) => entry === apps[i])) return { apps };
  return { projection: MCP_CATALOG_VIEW_VERSION, view, entries };
}
