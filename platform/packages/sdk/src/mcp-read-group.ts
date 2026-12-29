import {
  MCP_READ_GROUP_LIMIT, MCP_RECEIPT_META, RETURNS_CREDENTIAL_META, UNTRUSTED_OUTPUT_META,
  McpReadGroup, McpReadGroupRequest, canonicalJson, mcpReadGroupDigest, mcpReadGroupLabel,
} from "@admetos/contracts";
import type { GatewayReply } from "./mcp-client.js";
import { snapshotReads, type GatewayPreparedBatch } from "./mcp-reads.js";
import { argumentNamesMatch, portableSchema, record } from "./mcp-wire.js";

/** One guarded dispatch. Use readPrepared for caller-managed scheduling. */
export type GatewayReadGroup = Omit<GatewayPreparedBatch, "concurrency"> & {
  /** Require a single all-or-none issuer debit. Product delivery may still be partial. */
  requireAllTickets?: true;
};
type Local = Omit<GatewayReadGroup, "token">;

/** Freeze the argument values and validate every member before OAuth
 * refresh or any other I/O. No partial conversion to ordinary reads. */
function inspect(input: Local) {
  const invalid = () => new TypeError("Supply two or three independent reads and their full ordered inspection");
  if ("ifReadMatches" in input || !Array.isArray(input.reads) || input.reads.length < 2 || input.reads.length > MCP_READ_GROUP_LIMIT ||
      Object.keys(input).some(k => !["token", "signal", "reads", "prepared", "untrustedInput", "requireAllTickets"].includes(k))) throw invalid();
  const tickets = "requireAllTickets" in input;
  if (tickets && (!Object.hasOwn(input, "requireAllTickets") || input.requireAllTickets !== true)) throw invalid();
  const reservation = tickets ? { requireAllTickets: true as const } : {};
  const { signal, prepared, reads, untrustedInput } = snapshotReads({
    signal: input.signal, prepared: input.prepared, reads: input.reads, untrustedInput: input.untrustedInput,
  }, true);
  for (const [i, row] of prepared.reads.entries()) {
    if (row.state !== "listed" || !portableSchema(row.details.inputSchema) ||
        !argumentNamesMatch(row.details.inputSchema, reads[i]!.arguments)) throw invalid();
  }
  const checked = McpReadGroupRequest.safeParse({
    ...reservation,
    reads: reads.map((r, i) => {
      const row = prepared.reads[i]!;
      if (row.state !== "listed") throw new TypeError("Incomplete inspection");
      return { ...r, ifReadMatches: row.ifReadMatches };
    }),
    ...(untrustedInput ? { untrustedInput } : {}),
  });
  if (!checked.success) throw invalid();
  return { snapshot: { ...reservation, signal, prepared, reads, ...(untrustedInput ? { untrustedInput } : {}) }, args: checked.data };
}

export function snapshotReadGroup(input: Local): Local {
  return inspect(input).snapshot;
}

export async function sendGroup(input: GatewayReadGroup, send: (args: McpReadGroupRequest) => Promise<GatewayReply>): Promise<McpReadGroup> {
  const { snapshot: { signal, prepared, reads }, args } = inspect(input);
  const digest = await mcpReadGroupDigest(args);
  signal.throwIfAborted();
  const { status, receipt, result, error } = await send(args);
  const invalid = () => new Error(`Unconfirmed read group (HTTP ${status}). Check outcomes before retrying.`);
  if (status !== 200 || error || receipt || !result || !record(result._meta) ||
      Object.hasOwn(result._meta, MCP_RECEIPT_META) || Object.hasOwn(result._meta, RETURNS_CREDENTIAL_META)) throw invalid();
  const parsed = McpReadGroup.safeParse(result.structuredContent);
  if (!parsed.success || parsed.data.request !== digest ||
      (parsed.data.complete ? result.isError !== undefined && result.isError !== false : result.isError !== true)) throw invalid();
  const group = parsed.data;
  if (group.status === "refused" && group.reason === "tickets" && !args.requireAllTickets) throw invalid();
  const members = group.status === "returned" ? group.outcomes : [];
  const label = mcpReadGroupLabel(members);
  if (label ? canonicalJson(label) !== canonicalJson(result._meta[UNTRUSTED_OUTPUT_META])
    : Object.hasOwn(result._meta, UNTRUSTED_OUTPUT_META)) throw invalid();
  if (group.status === "returned" && members.length !== reads.length) throw invalid();
  for (const [i, member] of members.entries()) {
    const row = prepared.reads[i]!;
    if (row.state !== "listed" || row.name !== member.name || (member.state === "success" &&
        (row.details.output === "untrusted") !== !!member.untrustedOutput)) throw invalid();
  }
  return group;
}
