import {
  MandateId, POLICY_VERSION, ReceiptId, TAINT_MIN_WINDOW_SECONDS, floorRules, isTainted,
  type PolicyDecision, type PolicyRequest,
} from "./policy.js";
import { mcpApprovalImplies } from "./mcp-approval-coverage.js";
import { AgentId } from "./ids.js";
import { mandateActionProblems } from "./mandates.js";

/** Necessary conditions only. A named mandate is an unverified claim. */
export function mcpMandateCandidate({ principal, action, context }: PolicyRequest): boolean {
  return !!context.mandate && !context.approval && principal.kind === "agent" && principal.role === "agent" &&
    AgentId.safeParse(principal.id).success && MandateId.safeParse(context.mandate).success &&
    !mandateActionProblems(action).length;
}

/** Lower bound only. A real policy decision is still mandatory. Consider
 * the least restrictive values of facts only Govern can know. A mandate
 * must at least be named. Ownership can only matter for an undo. A label
 * inside the shortest allowed window is untrusted in every workspace.
 * The shared rules still forbid mandates on credential areas. */
export function mcpPolicyFloor(request: PolicyRequest) {
  return lowerBound(request, mcpMandateCandidate(request));
}

function lowerBound(request: PolicyRequest, mandate: boolean) {
  const { context } = request;
  return floorRules(request, {
    mandate,
    ownsAgent: !!context.compensates,
    tainted: isTainted(context, TAINT_MIN_WINDOW_SECONDS),
  });
}

/** Use only with authenticated, parsed decisions on a fresh trace.
 * A true result can be a denial or an approval requirement. Recheck
 * the original and current ballots separately before any delivery. */
export function mcpPolicyDecisionMatches(request: PolicyRequest, answer: PolicyDecision): boolean {
  if (request.version !== POLICY_VERSION || answer.version !== POLICY_VERSION ||
      (request.context.mandate && answer.maxAgeSeconds !== 0) ||
      answer.traceId !== request.context.traceId || !ReceiptId.safeParse(answer.receipt.id).success ||
      (answer.decision === "require_approval") !== (answer.obligations.length > 0) ||
      answer.obligations.some(o => o.argumentsHash !== request.action.argumentsHash)) return false;
  // ADR 0040. Only a consumed grant can lift a requirement. Never infer
  // coverage from free text, the caller's claim or an approval request.
  let applied = false, unusable = false;
  for (const r of answer.reasons) {
    if (r.code === "mandate.applied") {
      if (applied) return false;
      applied = true;
    }
    if (r.code === "mandate.unusable") unusable = true;
  }
  if (unusable && !request.context.mandate) return false;
  if (applied && (answer.decision !== "allow" || unusable || !mcpMandateCandidate(request))) return false;
  if (answer.decision === "deny") return true;
  const floor = lowerBound(request, applied);
  if (floor.decision === "deny") return false;
  if (answer.decision === "allow") return floor.decision === "allow";
  return answer.decision === "require_approval" && mcpApprovalImplies(answer.obligations, floor.obligations);
}
