import { MCP_TOOL_SCOPES_META, MESSAGING_TOOLS, SendRequest, type Sender } from "@admetos/contracts";
import { Refused, inbox, send, type Core } from "./service.js";

/**
 * The service's MCP endpoint (Streamable HTTP, JSON answers), which the org's
 * gateway federates as `messaging_<tool>` (ADR 0012, 0037). Only an agent
 * gets tools: a person texts from their phone, not through their own AI
 * client. Policy is the gateway's (ADR 0025): every call that reaches here
 * was allowed there; consent, opt-out, limits and quiet hours are applied
 * here on top of it.
 */
export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
const SERVER_INFO = { name: "admetos-messaging", version: "0.1.0" };

type Json = Record<string, unknown>;

export interface McpCaller {
  orgId: string;
  /** Null for a person: they see no tools. */
  agent: string | null;
  scopes: string[];
}

const INBOX_SCHEMA = { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 50 } }, additionalProperties: false };
const SCHEMAS: Record<(typeof MESSAGING_TOOLS)[number]["name"], Json> = {
  inbox: INBOX_SCHEMA,
  peek: INBOX_SCHEMA,
  send: {
    type: "object",
    properties: {
      person: { type: "string", description: "The person's Admetos id, usr_…" },
      text: { type: "string", maxLength: 1600 },
      idempotencyKey: { type: "string", minLength: 8, maxLength: 128, description: "The same key for every retry of one message." },
      replyTo: { type: "string", description: "The id of the message this answers, from inbox." },
    },
    required: ["person", "text", "idempotencyKey"],
    additionalProperties: false,
  },
};

const SCOPE: Record<(typeof MESSAGING_TOOLS)[number]["name"], string> = { peek: "messaging:read", inbox: "messaging:read", send: "messaging:send" };

export function listTools(caller: McpCaller): Json[] {
  if (!caller.agent) return [];
  return MESSAGING_TOOLS.filter((t) => caller.scopes.includes(SCOPE[t.name])).map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: SCHEMAS[t.name],
    annotations: { readOnlyHint: t.effect === "read", destructiveHint: false, openWorldHint: t.effect === "external" },
    _meta: { [MCP_TOOL_SCOPES_META]: [SCOPE[t.name]] },
  }));
}

/** One JSON-RPC message in, one answer out (null for a notification). */
export async function handleRpc(core: Core, caller: McpCaller, msg: unknown): Promise<Json | null> {
  if (!msg || typeof msg !== "object" || (msg as Json).jsonrpc !== "2.0" || typeof (msg as Json).method !== "string") {
    return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "invalid request" } };
  }
  const { id, method } = msg as { id?: unknown; method: string };
  const params = ((msg as Json).params ?? {}) as Json;
  if (id === undefined) return null;
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const error = (code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });
  const result = (body: Json, isError = false) => reply({ content: [{ type: "text", text: JSON.stringify(body) }], structuredContent: body, isError });

  switch (method) {
    case "initialize": {
      const asked = params.protocolVersion;
      const protocolVersion = (PROTOCOL_VERSIONS as readonly unknown[]).includes(asked) ? asked : PROTOCOL_VERSIONS[0];
      return reply({ protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO });
    }
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: listTools(caller) });
    case "tools/call": {
      const name = params.name;
      const tool = listTools(caller).find((t) => t.name === name);
      if (!caller.agent || !tool) return error(-32602, `unknown tool ${String(name)}`);
      const args = (params.arguments ?? {}) as Json;
      const sender: Sender = { kind: "agent", id: caller.agent };
      if (name === "inbox" || name === "peek") {
        const limit = args.limit === undefined ? 20 : args.limit;
        if (Object.keys(args).some((k) => k !== "limit") || typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 50) return error(-32602, "Expected only an optional limit from 1 to 50");
        return result({ messages: await inbox(core, caller.orgId, sender, { limit, markRead: name === "inbox" }) });
      }
      const parsed = SendRequest.safeParse(args);
      if (!parsed.success) return error(-32602, parsed.error.issues.map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`).join("; "));
      try {
        const r = await send(core, caller.orgId, sender, parsed.data);
        return result({ message: r }, r.status === "refused" || r.status === "failed");
      } catch (err) {
        if (err instanceof Refused) return result({ error: err.code }, true);
        throw err;
      }
    }
    default:
      return error(-32601, `method ${method} not found`);
  }
}
