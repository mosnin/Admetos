import { z } from "zod";
import { mcpDigest } from "./mcp-access.js";
import { MCP_NATIVE_OPERATION_KEY } from "./mcp.js";
import { canonicalMcpReadName, McpReadGuard } from "./mcp-read-check.js";
import { ReceiptId, TaintLabel } from "./policy.js";

/** One admission wave, matching the maximum simultaneous independent
 * reads in the SDK. Each member requires its own previous observation. */
export const MCP_READ_GROUP_LIMIT = 3;
export const MCP_READ_GROUP_VERSION = 1;
/** A host that consumes structuredContent can ask for status-only text. */
export const MCP_READ_GROUP_SUMMARY_META = "com.admetos/read-group-summary";
export const MCP_READ_GROUP_ROW_BYTES = 32 * 1024;
export const MCP_READ_GROUP_ARGUMENT_BYTES = 64 * 1024;
const name = z.string().max(192).refine(value => !!canonicalMcpReadName(value));
const label = TaintLabel.strict();
const encoder = new TextEncoder();

// The wire decoder establishes finite, bounded JSON before this schema.
// Preserve keys and values exactly, including unusual product fields.
function fits(value: unknown, bytes: number) {
  try { return encoder.encode(JSON.stringify(value)).byteLength <= bytes; }
  catch { return false; }
}

// Leave space for both envelopes when embedding product data. Reject
// deep or non-JSON values before any later request digest or response.
function validJson(value: unknown, depth: number): boolean {
  if (value === null || typeof value === "boolean" || typeof value === "string") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || depth >= 48) return false;
  for (const key of Object.keys(value)) {
    if (!validJson((value as Record<string, unknown>)[key], depth + 1)) return false;
  }
  return true;
}
const object = z.custom<Record<string, unknown>>(v =>
  !!v && typeof v === "object" && !Array.isArray(v) && validJson(v, 0));
const args = object.refine(v =>
  ![MCP_NATIVE_OPERATION_KEY, "idempotencyKey", "ifReadMatches"].some(k => Object.hasOwn(v, k)) &&
  fits(v, MCP_READ_GROUP_ARGUMENT_BYTES));
const member = z.strictObject({ name, ifReadMatches: McpReadGuard, arguments: args.optional() });
export const McpReadGroupRequest = z.strictObject({
  // An all-or-none debit at the issuer. Record delivery remains independent.
  requireAllTickets: z.literal(true).optional(),
  reads: z.array(member).min(2).max(MCP_READ_GROUP_LIMIT),
  untrustedInput: label.optional(),
}).refine(({ reads }) => new Set(reads.map(r => r.name)).size === reads.length &&
  new Set(reads.map(r => r.ifReadMatches)).size === reads.length);
export type McpReadGroupRequest = z.infer<typeof McpReadGroupRequest>;

/** A consistency check over the complete application-level request.
 * It conveys no authority and is independent of transport retries or ids. */
export function mcpReadGroupDigest(request: McpReadGroupRequest) {
  return mcpDigest({ readGroup: MCP_READ_GROUP_VERSION, request });
}

const identity = { name, receipt: ReceiptId };
const returned = z.strictObject({
  ...identity, state: z.literal("success"), text: z.array(z.string()).max(256),
  structuredContent: object.optional(), untrustedOutput: label.optional(),
}).refine(row => {
  if (!row.text.length && row.structuredContent === undefined) return false;
  const source = canonicalMcpReadName(row.name);
  return !row.untrustedOutput || (row.untrustedOutput.app === source?.appId && row.untrustedOutput.tool === source.tool);
});
const missing = z.strictObject({
  ...identity, state: z.enum(["tool_error", "omitted", "unconfirmed"]),
});
export const McpReadGroupOutcome = z.union([returned, missing])
  .refine(row => fits(row, MCP_READ_GROUP_ROW_BYTES));
export type McpReadGroupOutcome = z.infer<typeof McpReadGroupOutcome>;

const envelope = { readGroup: z.literal(MCP_READ_GROUP_VERSION), request: McpReadGuard };
export const McpReadGroup = z.discriminatedUnion("status", [
  z.strictObject({
    ...envelope, status: z.literal("refused"), complete: z.literal(false),
    reason: z.enum(["confirmation", "provenance", "policy", "tickets"]),
  }),
  z.strictObject({
    ...envelope, status: z.literal("returned"), complete: z.boolean(),
    outcomes: z.array(McpReadGroupOutcome).min(2).max(MCP_READ_GROUP_LIMIT),
  }),
]).refine(r => r.status === "refused" || (
  r.complete === r.outcomes.every(row => row.state === "success") &&
  new Set(r.outcomes.map(row => row.name)).size === r.outcomes.length &&
  new Set(r.outcomes.map(row => row.receipt)).size === r.outcomes.length
));
export type McpReadGroup = z.infer<typeof McpReadGroup>;

/** Summarize provenance for an ordinary MCP host. Every delivered
 * untrusted member also carries its exact label for inspecting clients. */
export function mcpReadGroupLabel(outcomes: readonly McpReadGroupOutcome[]): z.infer<typeof label> | undefined {
  let latest: z.infer<typeof label> | undefined;
  for (const item of outcomes) {
    if (item.state !== "success" || !item.untrustedOutput) continue;
    if (!latest || Date.parse(item.untrustedOutput.since) > Date.parse(latest.since)) latest = item.untrustedOutput;
  }
  return latest;
}
