import { z } from "zod";
import { AppId } from "./ids.js";
import { WEB_APP } from "./manifest.js";
import { Sha256Ref, ToolName, argumentsHash } from "./policy.js";

/** Experimental MCP capability and per-request metadata. Never a grant or a policy pin. */
export const MCP_CATALOG_META = "com.admetos/catalog";
const selection = {
  catalogVersion: z.literal(1),
  appId: AppId.refine((id) => id !== WEB_APP),
  names: z.array(ToolName).min(1).max(25).refine((items) => items.every((name, i) => !i || items[i - 1]! < name),
    "Use distinct local names in ascending ASCII order"),
};

/** The first item is the local name of the tool being described. */
export const CatalogSelection = z.strictObject(selection);
export type CatalogSelection = z.infer<typeof CatalogSelection>;

/** One scope-filtered downstream tools/list page, possibly cached. */
export const CatalogObservation = z.strictObject({ ...selection, digest: Sha256Ref });
export type CatalogObservation = z.infer<typeof CatalogObservation>;

/**
 * From JSON tool descriptors as listed by one product, including every extension.
 * Callers must establish common page membership and select the requested entries.
 * All tool names here are local. There is no federated name or gateway wrapper.
 */
export async function catalogPageDigest<T extends { readonly name: string }>(appId: string, selected: readonly T[]): Promise<string> {
  if (!Array.isArray(selected) || selected.length < 1 || selected.length > 25) throw new TypeError("Invalid catalog selection");
  const tools = [...selected];
  let nodes = 0;
  function inspect(value: unknown, depth: number) {
    if (depth > 48 || ++nodes > 100_000) throw new TypeError("Catalog too large");
    if (value === null || typeof value === "string" || typeof value === "boolean" || Number.isFinite(value)) return;
    if (typeof value !== "object") throw new TypeError("Expected catalog JSON");
    const proto = Object.getPrototypeOf(value);
    if (Array.isArray(value) ? proto !== Array.prototype || Object.keys(value).length !== value.length :
        proto !== Object.prototype && proto !== null) throw new TypeError("Expected catalog JSON");
    for (const v of Object.values(value)) inspect(v, depth + 1);
  }
  inspect(tools, 0);
  for (const tool of tools) {
    if (!tool || typeof tool !== "object" || Array.isArray(tool) || !("inputSchema" in tool) ||
        !tool.inputSchema || typeof tool.inputSchema !== "object" || Array.isArray(tool.inputSchema) ||
        typeof tool.name !== "string") throw new TypeError("Expected a tool description");
  }
  tools.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  CatalogSelection.parse({ catalogVersion: 1, appId, names: tools.map((tool) => tool.name) });
  if (new TextEncoder().encode(JSON.stringify(tools)).length > 1024 * 1024) throw new TypeError("Catalog too large");
  return argumentsHash({ protocol: "admetos.mcp.catalog.v1", appId, tools });
}
