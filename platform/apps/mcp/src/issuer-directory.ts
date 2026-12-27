import {
  MCP_ACCESS_VERSION, MCP_CATALOG_PAGE_SIZE, MCP_CATALOG_VIEW_VERSION, MCP_STATELESS_VERSION,
  McpBrowseApp, McpDestination, Slug, ToolPolicyDeclaration, currentMcpProduct, type McpCatalogView,
} from "@admetos/contracts";
import { TokenRequestError } from "@admetos/sdk/auth";
import { record } from "@admetos/sdk/mcp-wire";
import type { CatalogApp } from "./gateway.js";

export interface PageRequest { after?: string; view?: McpCatalogView }

function invalid(): never {
  throw new TokenRequestError("invalid_catalog", "Invalid directory page");
}

/** A new issuer returns one entry per authorized page position. An older
 * issuer ignores the optional view and sends the full page. Never accept
 * partial projections as input to a different operation. */
export function decodeDirectory(body: unknown, requireAccessVersion: boolean, page?: PageRequest) {
  if (!record(body) || (requireAccessVersion || body.accessVersion !== undefined) && body.accessVersion !== MCP_ACCESS_VERSION) {
    throw new TokenRequestError("invalid_catalog", "Unsupported catalog");
  }
  const projected = body.projection !== undefined || body.entries !== undefined || body.view !== undefined;
  if (projected && (!page?.view || body.projection !== MCP_CATALOG_VIEW_VERSION ||
      body.view !== page.view || body.apps !== undefined)) invalid();
  const rows = projected ? body.entries : body.apps;
  if (!Array.isArray(rows) || (page && (body.page !== 1 || rows.length > MCP_CATALOG_PAGE_SIZE))) invalid();
  const apps: CatalogApp[] = [];
  const names: McpBrowseApp[] = [];
  let last: string | undefined;
  for (const row of rows) {
    if (page) {
      if (!record(row) || typeof row.id !== "string" || row.id <= (last ?? page.after ?? "")) invalid();
      last = row.id;
      if (projected && Object.keys(row).length === 1) {
        if (!Slug.safeParse(row.id).success || row.id === "admetos") invalid();
        continue;
      }
      if (projected && page.view === "browse") {
        const visible = McpBrowseApp.safeParse(row);
        if (!visible.success) invalid();
        names.push(visible.data);
        continue;
      }
    }
    if (!isCatalogApp(row)) {
      if (page) invalid();
      continue;
    }
    const tools = toolDeclarations(row.tools);
    const app = { ...row, tools };
    if (projected && (tools.length !== row.tools?.length || !currentMcpProduct(app) ||
        !tools.some(t => t.effect === page?.view))) invalid();
    if (page?.view !== "browse") apps.push(app);
    else if (currentMcpProduct(app)) {
      names.push({ id: app.id, name: app.name, mcp: app.mcp, protocolVersion: MCP_STATELESS_VERSION });
    }
  }
  if (page && body.next !== undefined && (last === undefined || body.next !== last)) invalid();
  return { apps, names, next: typeof body.next === "string" ? body.next : undefined };
}

function isCatalogApp(v: unknown): v is CatalogApp {
  if (!v || typeof v !== "object") return false;
  const a = v as Record<string, unknown>;
  return (
    Slug.safeParse(a.id).success && a.id !== "admetos" &&
    (a.restricted === undefined || a.restricted === true) &&
    typeof a.name === "string" && a.name.length <= 60 &&
    McpDestination.safeParse(a.mcp).success &&
    (a.protocolVersion === undefined || a.protocolVersion === MCP_STATELESS_VERSION) &&
    Array.isArray(a.scopes) &&
    a.scopes.every((s) => typeof s === "string")
  );
}

/**
 * The manifest's tool declarations as Accounts sent them. One that does not
 * parse is dropped, so its tool counts as undeclared: the strictest reading.
 */
function toolDeclarations(raw: unknown): ToolPolicyDeclaration[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((t) => {
    const parsed = ToolPolicyDeclaration.safeParse(t);
    return parsed.success ? [parsed.data] : [];
  });
}
