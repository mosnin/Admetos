import {
  McpApprovalWitness, PolicyDecision, approvalCoverage, canonicalJson, latestVotes, mcpApprovalImplies, mcpDigest, requesterIds,
  type ApprovalObligation, type ApprovalVote, type McpApprovalMinimum, type PolicyPrincipal,
} from "@admetos/contracts";
import type { HeldCall } from "./waitpoint.js";

/** Existing Govern obligations keep their meaning, including agent
 * roles, teams, vetoes and requester exclusion. Never replace them with
 * a count. An administrator can also satisfy the people minimum. */
function rules(minimum: McpApprovalMinimum, argumentsHash: string) {
  const rule = (count: number, admin = false): ApprovalObligation => ({
    type: "approval", reason: "policy.requires_approval", count, approvers: ["person"],
    ...(admin && { role: "admin" as const }), distinctRoles: false, excludeRequester: true, argumentsHash,
  });
  const extra: ApprovalObligation[] = [];
  if (minimum.admins < minimum.people) extra.push(rule(minimum.people));
  if (minimum.admins) extra.push(rule(minimum.admins, true));
  return extra;
}

/** Keep the policy service receipt intact. The receipt identifies the
 * remote decision only. The gateway logs its additional requirement and
 * sends the combined list to the approval service. */
export function withChangeApproval(remote: PolicyDecision, minimum: McpApprovalMinimum | undefined, argumentsHash: string) {
  if (!minimum || remote.decision === "deny") return remote;
  const checked = PolicyDecision.safeParse(remote);
  if (!checked.success || canonicalJson(checked.data.obligations) !== canonicalJson(remote.obligations) ||
      remote.obligations.some(o => o.argumentsHash !== argumentsHash)) return;
  const extra = rules(minimum, argumentsHash);
  // Consider at most four subsets in order of size. Keep every remote
  // obligation. A higher count alone cannot replace a wider veto.
  const options = [[], ...extra.map(rule => [rule]), ...(extra.length === 2 ? [extra] : [])];
  const obligations = options.map(add => [...remote.obligations, ...add])
    .find(rows => mcpApprovalImplies(rows, extra));
  if (!obligations) return;
  const combined = PolicyDecision.safeParse({
    ...remote, decision: "require_approval", maxAgeSeconds: 0,
    reasons: [...remote.reasons, { code: "policy.requires_approval", policy: "admetos.mcp.changeApproval",
      message: `Accounts minimum for this action is ${minimum.people} independent person(s), including ${minimum.admins} administrator(s).` }],
    obligations,
  });
  return combined.success ? combined.data : undefined;
}

/** Use only after matching the original evidence and the new decision.
 * Keep the smallest exact set. A voter is credited as an administrator
 * only with that role on the ballot and at live issuance in Accounts. */
export async function changeApprovalWitness(
  minimum: McpApprovalMinimum, held: HeldCall, votes: readonly ApprovalVote[], principal: PolicyPrincipal, now: number,
) {
  const expiresAt = Math.floor(Date.parse(held.expiresAt) / 1000);
  if (now >= expiresAt * 1000 || !held.authority?.review || !held.idempotencyKey) return;
  const excluded = requesterIds(held.request.principal);
  for (const id of requesterIds(principal)) excluded.add(id);
  if (!approvalCoverage(rules(minimum, held.argumentsHash), votes, excluded).satisfied) return;
  const people: string[] = [], privileged: string[] = [];
  for (const { decision, principal: voter } of latestVotes(votes)) {
    if (decision !== "approve" || voter.kind !== "person" || excluded.has(voter.id)) continue;
    if (voter.role === "admin" || voter.role === "owner") privileged.push(voter.id);
    else if (voter.role !== "member") continue;
    people.push(voter.id);
  }
  if (privileged.length < minimum.admins || people.length < minimum.people) return;
  const selected = privileged.sort().slice(0, minimum.admins);
  const others = people.filter(id => !selected.includes(id)).sort().slice(0, minimum.people - minimum.admins);
  return McpApprovalWitness.safeParse({
    reference: await mcpDigest(["admetos.approved-change/v1", held.handle, held.receipt.id, held.authority.review.pin,
      held.argumentsHash, held.orgId, held.app, held.tool]),
    expiresAt, admins: minimum.admins, people: [...selected, ...others],
  }).data;
}
