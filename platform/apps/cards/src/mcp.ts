import { z } from "zod";
import { mcpInputSchema } from "@admetos/sdk/mcp";
import { admitsTool, CARDS_PAY_SCOPE, CARD_TOOLS, PayArguments, PaymentId } from "@admetos/contracts";
import { agentGrants, cancelPayment, getPayment, pay, viewOwner, VaultError, type Vault } from "./vault.js";
import { currentTrace } from "@admetos/sdk/trace";

/**
 * The vault's MCP endpoint (Streamable HTTP, JSON answers), federated by the
 * org's gateway as `cards_<tool>` (ADR 0012). The gateway calls it with a
 * token exchanged for this audience, after its policy check: every agent's
 * `pay` is held there for approval before it reaches this file.
 *
 * Agents list the grants they hold, pay within them, read and cancel their
 * own payments. People (an owner or admin of the workspace) read and cancel
 * any payment in it, and list their own cards; only agents pay.
 */

export const PROTOCOL_VERSION = "2025-06-18";

export type Principal = { kind: "agent"; orgId: string; agentId: string } | { kind: "person"; orgId: string; userId: string; role: string };

const PaymentArgs = z.object({ paymentId: PaymentId }).strict();
const NoArgs = z.object({}).strict();

const DESCRIPTIONS: Record<string, string> = {
  list_cards: "The cards you may pay with, each as a grant: its limits and what is left this period. Display data only.",
  get_payment: "Where a payment stands.",
  pay: "Reserve a payment with a card you were granted. Answers a checkout URL and token: send the checkout your browser paused there, once, within 15 minutes.",
  cancel_payment: "Stop a payment before the card is used.",
};

const SCHEMAS: Record<string, z.ZodType> = { list_cards: NoArgs, get_payment: PaymentArgs, pay: PayArguments, cancel_payment: PaymentArgs };

const ANNOTATIONS: Record<string, { readOnlyHint: boolean; destructiveHint?: boolean; openWorldHint: boolean }> = {
  list_cards: { readOnlyHint: true, openWorldHint: false },
  get_payment: { readOnlyHint: true, openWorldHint: false },
  pay: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  cancel_payment: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
};

/** Omit the caller only for the reviewed union used in release checks. */
export function listTools(who?: Principal) {
  const tools = who ? CARD_TOOLS.filter(d =>
    admitsTool(d, [CARDS_PAY_SCOPE], who.kind, who.kind === "person" ? who.role : undefined)) : CARD_TOOLS;
  return {
    tools: tools.map((d) => ({
      name: d.name,
      description: DESCRIPTIONS[d.name],
      inputSchema: mcpInputSchema(SCHEMAS[d.name]!),
      annotations: ANNOTATIONS[d.name],
      _meta: { "com.admetos/scopes": [CARDS_PAY_SCOPE] },
    })),
  };
}

type Rpc = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: unknown };
type ToolResult = { content: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };

const ok = (data: Record<string, unknown>): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data });
const refused = (error: string, message: string): ToolResult => ({ isError: true, content: [{ type: "text", text: JSON.stringify({ error, message }) }], structuredContent: { error, message } });

const MANAGERS = new Set(["owner", "admin"]);

async function callTool(v: Vault, who: Principal, name: string, args: unknown): Promise<ToolResult> {
  const schema = SCHEMAS[name];
  if (!schema) return refused("unknown_tool", `No tool named ${name}`);
  if (name === "pay") {
    if (who.kind !== "agent") return refused("agents_only", "Only agents pay through the vault");
    return ok({ ...(await pay(v, who, args ?? {}, currentTrace()?.traceId ?? null)) });
  }
  const parsed = schema.safeParse(args ?? {});
  if (!parsed.success) return refused("invalid", parsed.error.issues.map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`).join("; "));
  if (name === "list_cards") {
    if (who.kind === "agent") return ok({ grants: await agentGrants(v, who.orgId, who.agentId) });
    const own = await viewOwner(v, { kind: "person", userId: who.userId });
    return ok({ cards: own.cards.map(({ id, brand, last4, expMonth, expYear, nickname }) => ({ id, brand, last4, expMonth, expYear, nickname })) });
  }
  const { paymentId } = parsed.data as { paymentId: string };
  // An agent reaches its own payments; a person, any in the workspace they manage.
  if (who.kind === "person" && !MANAGERS.has(who.role)) return refused("not_found", "No such payment");
  const agentId = who.kind === "agent" ? who.agentId : undefined;
  if (name === "get_payment") return ok({ ...(await getPayment(v, who.orgId, paymentId, agentId)) });
  const actor = who.kind === "agent" ? ({ type: "agent", id: who.agentId } as const) : ({ type: "person", id: who.userId } as const);
  return ok({ ...(await cancelPayment(v, who.orgId, paymentId, actor, agentId)) });
}

/** Answer one JSON-RPC message. Null for a notification, which gets 202 and no body. */
export async function handleRpc(v: Vault, who: Principal, msg: unknown): Promise<Record<string, unknown> | null> {
  const m = msg as Rpc;
  if (!m || typeof m !== "object" || m.jsonrpc !== "2.0" || typeof m.method !== "string") return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } };
  if (m.id === undefined) return null;
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id: m.id, result });
  switch (m.method) {
    case "initialize":
      return reply({ protocolVersion: PROTOCOL_VERSION, capabilities: { tools: { listChanged: false } }, serverInfo: { name: "admetos-cards", version: "0.1.0" } });
    case "ping":
      return reply({});
    case "tools/list":
      return reply(listTools(who));
    case "tools/call": {
      const p = (m.params ?? {}) as { name?: unknown; arguments?: unknown };
      if (typeof p.name !== "string") return { jsonrpc: "2.0", id: m.id, error: { code: -32602, message: "params.name is required" } };
      try {
        return reply(await callTool(v, who, p.name, p.arguments));
      } catch (err) {
        if (err instanceof VaultError) return reply(refused(err.code, err.message));
        throw err;
      }
    }
    default:
      return { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Method not found" } };
  }
}
