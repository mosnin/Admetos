import {
  POLICY_VERSION, ReceiptId, TAINT_MIN_WINDOW_SECONDS, floorRules, isTainted,
  type PolicyDecision, type PolicyRequest,
} from "./policy.js";
import { mcpApprovalImplies } from "./mcp-approval-coverage.js";

/** Lower bound only. A real policy decision is still mandatory. Consider
 * the least restrictive values of facts only Govern can know. A mandate
 * must at least be named. Ownership can only matter for an undo. A label
 * inside the shortest allowed window is untrusted in every workspace.
 * The shared rules still forbid mandates on credential areas. */
export function mcpPolicyFloor(request: PolicyRequest) {
  const { context } = request;
  return floorRules(request, {
    mandate: !!context.mandate,
    ownsAgent: !!context.compensates,
    tainted: isTainted(context, TAINT_MIN_WINDOW_SECONDS),
  });
}

/** Use only with authenticated, parsed decisions on a fresh trace.
 * A true result can be a denial or an approval requirement. Recheck
 * the original and current ballots separately before any delivery. */
export function mcpPolicyDecisionMatches(request: PolicyRequest, answer: PolicyDecision): boolean {
  if (request.version !== POLICY_VERSION || answer.version !== POLICY_VERSION ||
      answer.traceId !== request.context.traceId || !ReceiptId.safeParse(answer.receipt.id).success ||
      (answer.decision === "require_approval") !== (answer.obligations.length > 0) ||
      answer.obligations.some(o => o.argumentsHash !== request.action.argumentsHash)) return false;
  if (answer.decision === "deny") return true;
  const floor = mcpPolicyFloor(request);
  if (floor.decision === "deny") return false;
  if (answer.decision === "allow") return floor.decision === "allow";
  return answer.decision === "require_approval" && mcpApprovalImplies(answer.obligations, floor.obligations);
}
