import { z } from "zod";
import { Slug } from "./ids.js";
import { MCP_CATALOG_PAGE_SIZE } from "./mcp-access.js";
import { PolicyEffect, ToolName } from "./policy.js";

/** Explicit host negotiation. The normal search menu and result are unchanged. */
export const MCP_TOOL_INVENTORY_META = "com.admetos/tool-inventory";
export const MCP_INVENTORY_REPLY_BYTES = 2 * 1024 * 1024;
export const MCP_INVENTORY_TOTAL_BYTES = 8 * 1024 * 1024;
export const MCP_INVENTORY_MAX_TOOLS = 32_768;

/** Public pagination position. The scope marker rejects mixed walks.
 * It is neither an authenticator nor an authorization decision. */
export function inventoryPosition(cursor: unknown) {
  if (typeof cursor !== "string" || cursor.length > 110) return;
  const match = /^ti1\.([0-9a-f]{64})\.([a-z0-9-]+)$/.exec(cursor);
  if (!match || !Slug.safeParse(match[2]).success || match[2] === "admetos") return;
  return { scope: match[1]!, after: match[2]! };
}

const position = z.string().max(110).refine(c => !!inventoryPosition(c));
export const McpInventoryRequest = z.strictObject({
  effect: PolicyEffect.optional(),
  cursor: position.optional(),
});

/** Each entry is [product, [[local canonical name, declared effect], ...]].
 * This frame deliberately carries no tool description, alias or schema. */
export type McpInventoryEntry = [string, [string, PolicyEffect][]];
export type McpInventoryPage = {
  version: 1;
  effect: PolicyEffect | null;
  cursor: string | null;
  next: string | null;
  count: number;
  entries: McpInventoryEntry[];
};

/** Bound every array before visiting its children. This validator only
 * handles JSON. Even a wide page from an older issuer is bounded. */
export function isMcpInventoryPage(value: unknown): value is McpInventoryPage {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 6) return false;
  const v = value as Partial<McpInventoryPage>;
  if (v.version !== 1 || (v.effect !== null && !PolicyEffect.safeParse(v.effect).success) ||
      !Array.isArray(v.entries) || v.entries.length > MCP_CATALOG_PAGE_SIZE ||
      typeof v.count !== "number" || !Number.isSafeInteger(v.count) || v.count < 0 || v.count > MCP_CATALOG_PAGE_SIZE * 500) return false;
  const start = inventoryPosition(v.cursor);
  const end = inventoryPosition(v.next);
  if ((v.cursor !== null && !start) || (v.next !== null && !end) ||
      (start && end && (start.scope !== end.scope || start.after >= end.after))) return false;
  let previous = start?.after ?? "";
  let count = 0;
  for (const row of v.entries) {
    if (!Array.isArray(row) || row.length !== 2) return false;
    const [id, items] = row;
    if (!Slug.safeParse(id).success || id === "admetos" || id <= previous || (end && id > end.after) ||
        !Array.isArray(items) || items.length < 1 || items.length > 500) return false;
    let last = "";
    for (const pair of items) {
      if (!Array.isArray(pair) || pair.length !== 2 || !ToolName.safeParse(pair[0]).success || pair[0] <= last ||
          !PolicyEffect.safeParse(pair[1]).success || (v.effect !== null && pair[1] !== v.effect)) return false;
      last = pair[0];
    }
    previous = id;
    count += items.length;
  }
  return count === v.count;
}

export function inventorySummary(page: McpInventoryPage) {
  return { inventory: 1, effect: page.effect, count: page.count, more: page.next !== null };
}
