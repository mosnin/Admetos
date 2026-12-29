import {
  MCP_INVENTORY_MAX_TOOLS, MCP_INVENTORY_TOTAL_BYTES, MCP_TOOL_INVENTORY_META,
  PolicyEffect, federatedToolName, inventorySummary, isMcpInventoryPage,
} from "@admetos/contracts";
import { record, TooLarge } from "./mcp-wire.js";
import type { GatewayReply } from "./mcp-client.js";

export type GatewayInventory = {
  token: string;
  signal: AbortSignal;
  effect?: PolicyEffect;
  /** Hard budgets. Exceeding either fails the walk without returning a prefix. */
  maxWindows?: number;
  maxTools?: number;
};

export type GatewayInventoryTool = Readonly<{ app: string; name: string; effect: PolicyEffect }>;
export type GatewayInventoryResult = Readonly<{
  /** Complete traversal of the responding services. No snapshot or permission to call. */
  complete: true;
  windows: number;
  bytes: number;
  tools: readonly GatewayInventoryTool[];
}>;

export class GatewayInventoryError extends Error {
  constructor(readonly code: "budget" | "unconfirmed" | "unavailable") {
    super(code === "budget" ? "Inventory exceeds the client budget. Narrow by effect."
      : code === "unavailable" ? "A current inventory could not be obtained."
      : "The gateway did not confirm a complete inventory page.");
    this.name = "GatewayInventoryError";
  }
}

type Filter = Omit<GatewayInventory, "token">;
export function inventoryFilter(input: Filter, withToken = false): Required<Pick<Filter, "maxWindows" | "maxTools">> & Filter {
  const { effect, signal, maxTools = 16_384, maxWindows = 32 } = input;
  if (Object.keys(input).some(k => !(withToken && k === "token") && !["effect", "signal", "maxTools", "maxWindows"].includes(k)) ||
      !Number.isSafeInteger(maxWindows) || maxWindows < 1 || maxWindows > 64 ||
      !Number.isSafeInteger(maxTools) || maxTools < 1 || maxTools > MCP_INVENTORY_MAX_TOOLS ||
      (effect !== undefined && !PolicyEffect.safeParse(effect).success)) throw new TypeError("Invalid inventory request");
  signal.throwIfAborted();
  return { effect, signal, maxTools, maxWindows };
}

type Request = (input: { token: string; signal: AbortSignal; id: number; method: "tools/call"; params: Record<string, unknown> },
  charge: (n: number) => void) => Promise<GatewayReply>;

/** Never continue on ordinary search replies, metadata loss, unknown
 * extensions, missing services or incomplete windows. No side effects. */
export async function collectInventory(input: GatewayInventory, request: Request): Promise<GatewayInventoryResult> {
  const { effect, signal, maxTools, maxWindows } = inventoryFilter(input, true);
  const { token } = input;
  if (typeof token !== "string" || !token || /\s/.test(token)) throw new TypeError("Invalid gateway request");
  const budget = () => new GatewayInventoryError("budget");
  const unconfirmed = () => new GatewayInventoryError("unconfirmed");
  const tools: GatewayInventoryTool[] = [];
  let bytes = 0;
  const charge = (size: number) => {
    bytes += size;
    if (bytes > MCP_INVENTORY_TOTAL_BYTES) throw budget();
  };
  let cursor: string | null = null;
  for (let id = 1; id <= maxWindows; id++) {
    signal.throwIfAborted();
    const { status, result, receipt }: GatewayReply = await request({
      token, signal, id, method: "tools/call",
      params: { name: "admetos_search", arguments: { effect, cursor: cursor ?? undefined },
        _meta: { [MCP_TOOL_INVENTORY_META]: 1 } },
    }, charge).catch((error: unknown) => {
      signal.throwIfAborted();
      if (error instanceof TooLarge || bytes > MCP_INVENTORY_TOTAL_BYTES) throw budget();
      throw unconfirmed();
    });
    signal.throwIfAborted();
    if (status !== 200 || result?.isError === true) throw new GatewayInventoryError("unavailable");
    if (!result || receipt || !record(result._meta) ||
        Object.keys(result._meta).some(k => k !== MCP_TOOL_INVENTORY_META && k !== "io.modelcontextprotocol/serverInfo") ||
        Object.keys(result).some(k => !["resultType", "_meta", "structuredContent", "content"].includes(k))) throw unconfirmed();
    const page: unknown = result._meta[MCP_TOOL_INVENTORY_META];
    if (!isMcpInventoryPage(page) || page.cursor !== cursor || page.effect !== (effect ?? null)) throw unconfirmed();
    const summary = inventorySummary(page);
    const data = result.structuredContent;
    const text = result.content;
    if (!record(data) || Object.keys(data).length !== 4 || data.inventory !== 1 || data.count !== summary.count ||
        data.effect !== summary.effect || data.more !== summary.more ||
        !Array.isArray(text) || text.length !== 1 || !record(text[0]) || Object.keys(text[0]).length !== 2 ||
        text[0].type !== "text" || text[0].text !== JSON.stringify(summary)) throw unconfirmed();
    if (tools.length + page.count > maxTools) throw budget();
    for (const [app, rows] of page.entries) {
      for (const [local, effect] of rows) tools.push(Object.freeze({ app, name: federatedToolName(app, local), effect }));
    }
    if (page.next === null) return Object.freeze({ complete: true, windows: id, bytes, tools: Object.freeze(tools) });
    if (bytes >= MCP_INVENTORY_TOTAL_BYTES) throw budget();
    cursor = page.next;
  }
  throw budget();
}
