import type { Principal } from "./auth.js";
import { TOOLS } from "./tools.js";

/**
 * Candor's MCP endpoint (`POST /mcp`): stateless Streamable HTTP answered as
 * plain JSON, federated by the gateway as `candor_<name>`. The gateway's own
 * token never reaches here (the verifier accepts Candor's audience alone);
 * no tool returns document bytes or signed URLs (ADR 0078 decision 8).
 */
export const PROTOCOL_VERSION = "2025-06-18";

type Rpc = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };

function reply(id: unknown, body: { result: unknown } | { error: { code: number; message: string } }) {
  return { jsonrpc: "2.0", id: id ?? null, ...body };
}

/** Answer one JSON-RPC message, or null for a notification. */
export async function handleMcp(caller: Principal, msg: Rpc): Promise<Record<string, unknown> | null> {
  if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return reply(msg.id, { error: { code: -32600, message: "invalid request" } });
  if (msg.id === undefined) return null;
  switch (msg.method) {
    case "initialize":
      return reply(msg.id, { result: { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: "admetos-candor", version: "0.1.0" } } });
    case "ping":
      return reply(msg.id, { result: {} });
    case "tools/list":
      return reply(msg.id, { result: { tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations })) } });
    case "tools/call": {
      const params = msg.params && typeof msg.params === "object" ? (msg.params as { name?: unknown; arguments?: unknown }) : {};
      const tool = TOOLS.find((t) => t.name === params.name);
      if (!tool) return reply(msg.id, { error: { code: -32602, message: "unknown tool" } });
      const args = params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments) ? (params.arguments as Record<string, unknown>) : {};
      const out = await tool.run(caller, args);
      if (!out.ok) return reply(msg.id, { result: { isError: true, content: [{ type: "text", text: out.message }], structuredContent: { error: out.code, message: out.message } } });
      return reply(msg.id, { result: { content: [{ type: "text", text: JSON.stringify(out.value) }], structuredContent: out.value } });
    }
    default:
      return reply(msg.id, { error: { code: -32601, message: "method not found" } });
  }
}
