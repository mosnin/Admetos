import { z } from "zod";
import { ApprovalHandle } from "./approvals.js";
import { mcpDigest } from "./mcp-digest.js";
import { canonicalMcpProductName } from "./mcp-read-check.js";
import { type ApprovalObligation } from "./policy.js";
import type { McpChangeRequest } from "./mcp-change.js";

/** Opt-in, private host continuation of one reviewed change. Neither
 * comparison grants authority. A live approval and fresh policy still
 * govern execution. Earlier gateways reject both new modes. */
export const MCP_APPROVAL_TTL_MS = 60_000;
export const MCP_HELD_MATCH = /^h1\.[0-9a-f]{64}$/;
export const MCP_APPROVAL_MATCH = /^a1\.[1-9][0-9]{12}\.[0-9a-f]{64}$/;
export const MCP_APPROVAL_RESPONSE_META = "com.admetos/approval-response";
const comparison = z.string().length(81).regex(MCP_APPROVAL_MATCH);
const core = {
  id: ApprovalHandle, ifHeldMatches: z.string().length(67).regex(MCP_HELD_MATCH),
  checkNonce: z.uuidv4().length(36),
};
export const McpApprovalInspect = z.strictObject({ mode: z.literal("inspect"), ...core });
export const McpApprovalResume = z.strictObject({ mode: z.literal("resume"), ...core, ifApprovalMatches: comparison });
export const McpApprovalFollow = z.discriminatedUnion("mode", [McpApprovalInspect, McpApprovalResume]);
export type McpApprovalInspect = z.infer<typeof McpApprovalInspect>;
export type McpApprovalResume = z.infer<typeof McpApprovalResume>;
export type McpApprovalFollow = z.infer<typeof McpApprovalFollow>;

export const McpApprovalProgress = z.strictObject({
  given: z.int().min(0).max(50),
  needed: z.array(z.strictObject({
    count: z.int().min(1).max(5), credited: z.int().min(0).max(50),
    approvers: z.array(z.enum(["person", "agent"])).min(1), role: z.literal("admin").optional(),
  })).min(1).max(10),
}).refine(p => p.needed.every(row => row.credited <= p.given) &&
  // Multiple agents in one role may be eligible but earn one credit.
  (p.given > 0) === p.needed.some(row => row.credited > 0));
export type McpApprovalProgress = z.infer<typeof McpApprovalProgress>;

export const McpApprovalObservation = z.strictObject({
  approvalCheck: z.literal(1), id: ApprovalHandle, tool: z.string().max(192).refine(v => !!canonicalMcpProductName(v)),
  expiresAt: z.string().datetime(),
  status: z.enum(["approved", "pending", "running", "executed", "failed", "interrupted",
    "denied", "expired", "policy_denied", "policy_changed", "app_unavailable", "approval_unconfirmed",
    "ended", "unknown", "mismatch", "unavailable"]),
  approvals: McpApprovalProgress.optional(),
  ifApprovalMatches: comparison.optional(),
}).refine(v => (v.status === "approved") === !!v.ifApprovalMatches &&
    (v.status === "approved" || v.status === "pending") === !!v.approvals &&
    (!v.ifApprovalMatches || (v.approvals?.needed.every(row => row.credited >= row.count) &&
      MCP_APPROVAL_MATCH.test(v.ifApprovalMatches) && Number(v.ifApprovalMatches.slice(3, 16)) <= Date.parse(v.expiresAt))));
export type McpApprovalObservation = z.infer<typeof McpApprovalObservation>;

export function mcpApprovalDeadline(guard: string) {
  return Number(comparison.parse(guard).slice(3, 16));
}
export function currentMcpApproval(guard: string, now: number) {
  const left = mcpApprovalDeadline(guard) - now;
  return left > 0 && left <= MCP_APPROVAL_TTL_MS + 5000;
}

/** Separate domain from the public reply marker. A client with just
 * the visible intent id or pending handle cannot reconstruct this. */
export function mcpApprovalBinding(change: McpChangeRequest) {
  if (!change.privateNonce || !change.requireApprovalCheck) throw TypeError("Expected a guarded private change");
  return mcpDigest(["admetos.private-hold/v1", change]);
}
export interface McpApprovalIdentity {
  id: string; expiresAt: string; tool: string; argumentsHash: string; obligations: ApprovalObligation[];
  traceId: string; receipt: { id: string; at: string };
}
export async function mcpHeldMatch(binding: string, identity: McpApprovalIdentity) {
  const { id, tool, expiresAt, argumentsHash, obligations, traceId, receipt } = identity;
  const digest = await mcpDigest(["admetos.held-match/v1", binding, id, tool, expiresAt, argumentsHash, obligations, traceId, receipt]);
  return "h1." + digest.slice(7);
}
export function mcpApprovalInspectionId(request: McpApprovalInspect, observation: McpApprovalObservation) {
  return mcpDigest(["admetos.approval-observed/v1", request, observation]);
}
export function mcpApprovalDeliveryId(request: McpApprovalResume) {
  return mcpDigest(["admetos.approval-delivery/v1", request]);
}
