import {
  ApprovalState, approvalCoverage, canonicalJson, requesterIds, type ApprovalObligation, type ApprovalVote,
  type PolicyPrincipal,
} from "@admetos/contracts";
import type { HeldCall } from "./waitpoint.js";

const skew = 5_000;

// Only order is irrelevant. A changed team, reason, count, requester
// exclusion, approver kind, hash, role or multiplicity changes the set.
function requirements(values: readonly ApprovalObligation[]) {
  return canonicalJson(values.map(o => canonicalJson({ ...o, approvers: [...o.approvers].sort() })).sort());
}

function answers(votes: readonly ApprovalVote[], created: number, expires: number, now: number, decided?: number) {
  for (const vote of votes) {
    const at = Date.parse(vote.at);
    if (at < created - skew || at >= expires || at > now + skew || (decided !== undefined && at > decided + skew)) return false;
  }
  return true;
}

export function coversCurrentApproval(
  held: HeldCall, obligations: readonly ApprovalObligation[], votes: readonly ApprovalVote[], principal: PolicyPrincipal,
) {
  if (!obligations.length || obligations.some(o => o.argumentsHash !== held.argumentsHash)) return false;
  // A change to the chain cannot turn an earlier requester into a voter.
  const exclude = requesterIds(held.request.principal);
  for (const id of requesterIds(principal)) exclude.add(id);
  return approvalCoverage(obligations, votes, exclude).satisfied;
}

/** The approval service supplies the votes. Independently match the
 * stored request and recompute the original policy on every active poll,
 * including when today's policy would allow the call without a vote. */
export function approvalEvidence(held: HeldCall, value: unknown, now: number) {
  const parsed = ApprovalState.safeParse(value);
  if (!parsed.success || canonicalJson(value) !== canonicalJson(parsed.data)) return;
  const state = parsed.data;
  const created = Date.parse(held.createdAt), expires = Date.parse(held.expiresAt);
  const { action, principal } = held.request;
  if (!(created < expires && Number.isSafeInteger(now)) ||
      held.orgId !== principal.org.id || held.principal.id !== principal.id || held.principal.kind !== principal.kind ||
      held.app !== action.app || held.tool !== action.tool || held.argumentsHash !== action.argumentsHash ||
      state.orgId !== held.orgId || state.handle !== held.handle || state.argumentsHash !== held.argumentsHash ||
      Date.parse(state.expiresAt) !== expires || requirements(state.obligations) !== requirements(held.obligations) ||
      held.obligations.some(o => o.argumentsHash !== held.argumentsHash)) return;
  const decided = state.decidedAt === undefined ? undefined : Date.parse(state.decidedAt);
  if (state.status === "approved" || state.status === "pending") {
    if (now >= expires || now < created - skew ||
        (decided !== undefined && (decided < created - skew || decided >= expires || decided > now + skew || state.status === "pending")) ||
        !answers(state.votes, created, expires, now, decided)) return;
    const coverage = approvalCoverage(held.obligations, state.votes, requesterIds(principal));
    if (coverage.refused || coverage.ambiguous || (state.status === "approved" && !coverage.satisfied)) return;
  }
  return state;
}

export function approvalProgress(state: ApprovalState, held: HeldCall) {
  const { counts, given } = approvalCoverage(held.obligations, state.votes, requesterIds(held.request.principal));
  return {
    needed: held.obligations.map((o, i) => ({ count: o.count, credited: counts[i]!, approvers: o.approvers, ...(o.role && { role: o.role }) })),
    given,
  };
}
