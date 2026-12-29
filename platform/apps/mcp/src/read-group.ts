import {
  MCP_TICKET_PLAN_MIN, MCP_TICKET_PLAN_LIMIT, MCP_READ_GROUP_LIMIT, MCP_RECEIPT_META, McpReadGroupOutcome,
  UNTRUSTED_OUTPUT_META, type ToolOutput,
} from "@admetos/contracts";
import { record, TooLarge, type RpcMessage } from "@admetos/sdk/mcp-wire";

export const groupTool = {
  name: "admetos_read_group",
  title: "Read independent products together",
  description: "Run two or three independent authorized reads after a complete readCheck 2 or fitting readCheck 3. Copy each canonical name and condition in order. All conditions and policy decisions must pass before dispatch. Results can be private, untrusted or partial. Check complete and every outcome. Never retry automatically.",
  inputSchema: {
    type: "object",
    properties: {
      requireAllTickets: { type: "boolean", enum: [true],
        description: "Set true for a requiredGroup. Require enough tickets for the entire group at grant issuance. No partial debit or individual fallback. Product results can still be partial." },
      reads: { type: "array", minItems: 2, maxItems: MCP_READ_GROUP_LIMIT, items: {
        type: "object", properties: {
          name: { type: "string", maxLength: 192 },
          ifReadMatches: { type: "string", pattern: "^sha256:[0-9a-f]{64}$" },
          arguments: { type: "object", additionalProperties: true },
        },
        required: ["name", "ifReadMatches"], additionalProperties: false,
      } },
      untrustedInput: { type: "object", properties: { since: { type: "string" }, app: { type: "string" }, tool: { type: "string" } },
        required: ["since", "app", "tool"], additionalProperties: false,
        description: "Provenance shared by every input. Keep distinct or dependent inputs in separate requests." },
    },
    required: ["reads"], additionalProperties: false,
  },
  annotations: { title: "Read independent products together", readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
} as const;

// Keep the unconfigured deployment's public schema stable. The
// gateway can still return an explicit refusal to a stricter client.
const { reads, untrustedInput } = groupTool.inputSchema.properties;
export const ordinaryGroupTool = {
  ...groupTool,
  inputSchema: { ...groupTool.inputSchema, properties: { reads, untrustedInput } },
} as const;

/** Price a wide inspection as two windows and a group by members.
 * Malformed widths cost one unit and cannot pass the independent schema. */
export function groupCharge(m: RpcMessage): number {
  const p = m.params;
  if (m.method !== "tools/call" || !record(p) || !record(p.arguments)) return 1;
  if (p.name === "admetos_search") {
    const plan = p.arguments.ticketReads;
    return Array.isArray(plan) && plan.length >= MCP_TICKET_PLAN_MIN && plan.length <= MCP_TICKET_PLAN_LIMIT ? 2 : 1;
  }
  if (p.name !== groupTool.name) return 1;
  const reads = p.arguments.reads;
  return Array.isArray(reads) && reads.length >= 2 && reads.length <= MCP_READ_GROUP_LIMIT ? reads.length : 1;
}

/** Separate per-member budgets are deterministic even if a sibling
 * finishes first. Stop a large response before decoding or parsing. */
export function groupDelivery() {
  let left = 128 * 1024;
  return {
    charge(bytes: number) {
      left -= bytes;
      if (left < 0) throw new TooLarge("Read exceeds the grouped response limit");
    },
    exceeded: () => left < 0,
  };
}

/** Only text and structured values enter the group as data. Never
 * promote product metadata, resource links, UI instructions or errors
 * into controls. Successful members require gateway-owned evidence. */
export function groupMemberResult(
  name: string, receipt: string, output: ToolOutput, result: unknown, exceeded: boolean,
): McpReadGroupOutcome {
  const omitted = { name, receipt, state: "omitted" } as const;
  const uncertain = { name, receipt, state: "unconfirmed" } as const;
  if (exceeded) return omitted;
  if (!record(result) || !record(result._meta) || result._meta[MCP_RECEIPT_META] !== receipt) return uncertain;
  const untrustedOutput = result._meta[UNTRUSTED_OUTPUT_META];
  if ((output === "untrusted") !== (untrustedOutput !== undefined)) return uncertain;
  if (result.isError === true) return { name, receipt, state: "tool_error" };
  if (result.isError !== undefined && result.isError !== false) return uncertain;
  if (!Array.isArray(result.content) || result.content.length > 256) return omitted;
  const text: string[] = [];
  for (const entry of result.content) {
    if (!record(entry) || entry.type !== "text" || typeof entry.text !== "string") return omitted;
    text.push(entry.text);
  }
  const row = McpReadGroupOutcome.safeParse({
    name, receipt, state: "success", text,
    ...(result.structuredContent === undefined ? {} : { structuredContent: result.structuredContent }),
    ...(untrustedOutput === undefined ? {} : { untrustedOutput }),
  });
  return row.success ? row.data : omitted;
}
