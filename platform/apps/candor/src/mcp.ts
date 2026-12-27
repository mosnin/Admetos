import { canonicalJson, floorRules, isIrreversibleEffect, ReceiptId, type PolicyRequest } from "@admetos/contracts";
import type { Principal } from "./auth.js";
import { listedTools, TOOLS, type ToolContext, type ToolServices } from "./tools.js";

/**
 * Candor's MCP endpoint (`POST /mcp`): stateless Streamable HTTP answered as
 * plain JSON (protocol 2025-06-18, which has no JSON-RPC batches), federated
 * by the gateway as `candor_<name>`. The gateway's own token never reaches
 * here: the verifier accepts Candor's audience alone, so a token for
 * `urn:admetos:mcp` is refused before this module runs (ADR 0078 decision 8).
 *
 * Govern decides every agent call before the gateway forwards it and names
 * its receipt in `admetos-receipt-id`. That header is not proof the call came
 * through the gateway: an agent holding a token for Candor's audience can
 * send any receipt-shaped value straight to this endpoint, and nothing here
 * can check it (Govern offers no lookup, and the gateway signs nothing it
 * forwards). So every agent call is held to the platform floor here
 * (`floorRules`), receipt or not: anything the floor would not simply allow,
 * such as an external or irreversible tool, is refused to agents. The
 * receipt is only recorded, never used to authorize (contracts `policy.ts`,
 * ADR 0078 decision 6). Until the gateway attests what it forwards, the
 * tools the floor holds are run by people alone.
 *
 * Candor never sets `com.admetos/untrusted-output` itself: the gateway sets it
 * from each tool's declared `output` (ADR 0040), and removes any value an app
 * puts there.
 */
export const PROTOCOL_VERSION = "2025-06-18";

type Rpc = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };

function reply(id: unknown, body: { result: unknown } | { error: { code: number; message: string } }) {
  return { jsonrpc: "2.0", id: id ?? null, ...body };
}

function toolError(code: string, message: string) {
  return { isError: true, content: [{ type: "text", text: message }], structuredContent: { error: code, message } };
}

/** The receipt header's value when it has a receipt's shape, else null. */
export function receiptOf(header: string | undefined | null): string | null {
  return header && ReceiptId.safeParse(header).success ? header : null;
}

async function sha256Ref(text: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return `sha256:${[...d].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** What the platform floor decides for an agent's call of `tool`, as Candor applies it to every agent call. */
export async function localFloor(caller: Principal, tool: (typeof TOOLS)[number], args: Record<string, unknown>) {
  const d = tool.declaration;
  // Only what the floor reads is filled in: the principal's kind and chain, the action's effect, irreversibility, areas and environment.
  const principal = { kind: "agent", id: caller.id, org: { id: caller.org, slug: "unknown" }, role: "agent", scopes: caller.scopes, delegation: [] } as unknown as PolicyRequest["principal"];
  const action = {
    app: "candor",
    tool: tool.name,
    effect: d.effect,
    irreversible: isIrreversibleEffect(d.effect) || d.irreversible === true,
    areas: d.areas ?? [],
    declared: true,
    argumentsHash: await sha256Ref(canonicalJson(args)),
    ...(typeof d.environment === "string" ? { environment: d.environment } : {}),
  } as PolicyRequest["action"];
  return floorRules({ principal, action });
}

/** Answer one JSON-RPC message, or null for a notification. */
export async function handleMcp(services: ToolServices, ctx: ToolContext, msg: Rpc): Promise<Record<string, unknown> | null> {
  if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return reply(msg.id, { error: { code: -32600, message: "invalid request" } });
  if (msg.id === undefined) return null;
  switch (msg.method) {
    case "initialize":
      return reply(msg.id, { result: { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: "admetos-candor", version: "0.1.0" } } });
    case "ping":
      return reply(msg.id, { result: {} });
    case "tools/list":
      return reply(msg.id, { result: { tools: listedTools(ctx.caller) } });
    case "tools/call": {
      const params = msg.params && typeof msg.params === "object" ? (msg.params as { name?: unknown; arguments?: unknown }) : {};
      const tool = TOOLS.find((t) => t.name === params.name);
      if (!tool) return reply(msg.id, { error: { code: -32602, message: "unknown tool" } });
      const args = params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments) ? (params.arguments as Record<string, unknown>) : {};
      // Every agent call, whatever receipt header it carries: a receipt is a reference, never an authority.
      if (ctx.caller.kind === "agent") {
        const floor = await localFloor(ctx.caller, tool, args);
        if (floor.decision !== "allow") return reply(msg.id, { result: toolError("forbidden", "Not run: an agent cannot make this call here; a person in the workspace makes it.") });
      }
      const out = await tool.run(services, ctx, args);
      if (!out.ok) return reply(msg.id, { result: toolError(out.code, out.message) });
      return reply(msg.id, { result: { content: [{ type: "text", text: JSON.stringify(out.value) }], structuredContent: out.value } });
    }
    default:
      return reply(msg.id, { error: { code: -32601, message: "method not found" } });
  }
}
