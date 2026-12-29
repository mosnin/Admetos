import {
  MCP_APPROVAL_TTL_MS, McpApprovalObservation, canonicalJson, currentMcpApproval, federatedToolName,
  mcpApprovalDeadline, mcpDigest, mcpHeldMatch,
  type ApprovalState, type McpApprovalFollow,
} from "@admetos/contracts";
import { record } from "@admetos/sdk/mcp-wire";
import type { HeldCall } from "./waitpoint.js";

/** State limited to one gateway invocation. No instance-local authority
 * is shared across requests, hosts or isolates. */
export interface CheckedFollow {
  request: McpApprovalFollow;
  guard?: string;
  delivered?: true;
}

export async function matchesHeldChange(held: HeldCall, request: McpApprovalFollow) {
  const lock = held.authority?.review?.approval;
  if (!lock?.binding || !lock.salt || !held.idempotencyKey || held.request.context.compensates) return false;
  const expected = await mcpHeldMatch(lock.binding, {
    id: held.handle, expiresAt: held.expiresAt, tool: federatedToolName(held.app, held.tool),
    argumentsHash: held.argumentsHash, obligations: held.obligations, traceId: held.traceId, receipt: held.receipt,
  });
  return request.id === held.handle && request.ifHeldMatches === expected;
}

/** A private random salt per hold avoids exposing a dictionary of
 * possible voter sets. All ballots, including superseded ones, count
 * towards equality. The approval service can reorder the same history. */
export async function approvedComparison(held: HeldCall, state: ApprovalState, follow: CheckedFollow, now: number) {
  const { request } = follow;
  const lock = held.authority?.review?.approval;
  if (!lock || state.status !== "approved" || !Number.isSafeInteger(now)) return false;
  const end = Date.parse(held.expiresAt);
  const until = request.mode === "inspect" ? Math.min(end, now + MCP_APPROVAL_TTL_MS) :
    mcpApprovalDeadline(request.ifApprovalMatches);
  if (!(until > now && until <= end) || (request.mode === "resume" && !currentMcpApproval(request.ifApprovalMatches, now))) return false;
  const digest = await mcpDigest(["admetos.approval-match/v1", lock.salt, held.authority!.connection,
    request.id, request.ifHeldMatches, request.checkNonce, until, held.request, state.decidedAt ?? null,
    state.votes.map(v => canonicalJson(v)).sort()]);
  const guard = `a1.${until}.${digest.slice(7)}`;
  if (request.mode === "resume") return guard === request.ifApprovalMatches;
  follow.guard = guard;
  return true;
}

export function inspectHeldView(value: unknown, follow: CheckedFollow) {
  if (!record(value) || value.id !== follow.request.id || follow.request.mode !== "inspect") return;
  // No raw product data, notes, arguments, receipts, trace ids or hashes.
  // An outage can report pending but supplies no live credit counts.
  return McpApprovalObservation.safeParse({
    approvalCheck: 1, id: value.id, tool: value.tool, status: value.status, expiresAt: value.expiresAt,
    ...(value.approvals !== undefined && { approvals: value.approvals }),
    ...(follow.guard && { ifApprovalMatches: follow.guard }),
  }).data;
}
