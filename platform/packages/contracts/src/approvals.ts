import { z } from "zod";
import { ApprovalObligation, PolicyRequest, Sha256Ref, TraceId, canonicalJson, type PolicyPrincipal } from "./policy.js";
import { TeamIds, inTeam } from "./teams.js";

/**
 * The approval waitpoint (ADR 0026). When the decision point answers
 * `require_approval`, the gateway holds the exact call (its arguments,
 * canonical and hashed, under a size cap) behind a handle, and Govern keeps
 * the approval: who must agree (the decision's obligations), who has, and
 * whether it was refused or lapsed. Approvals arrive from people as an
 * ordinary `work` card in Operate's Inbox, over the bus. On approval the
 * caller polls the handle, the gateway asks the decision point again, and the
 * stored arguments run once. Spec: specs/mcp-gateway.md, "Approvals".
 */

/** How long a held call waits for its approvals before it lapses for good. */
export const HELD_CALL_TTL_SECONDS = 24 * 60 * 60;
/** The most argument bytes (canonical JSON) a held call keeps. A larger call is not held. */
export const MAX_HELD_ARGUMENTS_BYTES = 64 * 1024;
/** The most result bytes kept for a caller who polls again after the call ran. */
export const MAX_HELD_RESULT_BYTES = 256 * 1024;

/** `apr_` and 26 lowercase base32 characters: the held call's handle and the approval's id at Govern. */
export const ApprovalHandle = z.string().regex(/^apr_[0-9a-z]{26}$/);
export type ApprovalHandle = z.infer<typeof ApprovalHandle>;

/** One principal's answer, as Govern recorded it. */
export const ApprovalVote = z.object({
  principal: z.object({
    kind: z.enum(["person", "agent"]),
    id: z.string().min(1).max(200),
    /** A person's org role (owner, admin, member); an agent's role at Govern. */
    role: z.string().min(1).max(64),
    /** A person's teams when they voted, from their token (ADR 0042). Needed only where an obligation names a team. */
    teams: TeamIds.optional(),
  }),
  decision: z.enum(["approve", "deny"]),
  at: z.string().datetime(),
});
export type ApprovalVote = z.infer<typeof ApprovalVote>;

/**
 * Where an approval stands. `pending` until the votes satisfy every
 * obligation (`approved`), anyone eligible refuses (`denied`) or it lapses
 * (`expired`). After approval the gateway reports what happened: the call ran
 * (`executed`), ran and failed (`failed`), or was not run because the policy
 * no longer allowed it (`refused`). Only `approved` ever leads to a run.
 */
export const APPROVAL_STATUSES = ["pending", "approved", "denied", "expired", "executed", "failed", "refused"] as const;
export const ApprovalStatus = z.enum(APPROVAL_STATUSES);
export type ApprovalStatus = z.infer<typeof ApprovalStatus>;

/** The gateway opens an approval at Govern: the policy request (no arguments), the decision's obligations and receipt. */
export const ApprovalOpen = z.object({
  handle: ApprovalHandle,
  request: PolicyRequest,
  obligations: z.array(ApprovalObligation).min(1).max(10),
  receipt: z.object({ id: z.string().min(1).max(100), at: z.string().datetime() }),
  expiresAt: z.string().datetime(),
});
export type ApprovalOpen = z.infer<typeof ApprovalOpen>;

export const ApprovalState = z.object({
  handle: ApprovalHandle,
  orgId: z.string().min(1).max(200),
  status: ApprovalStatus,
  obligations: z.array(ApprovalObligation).min(1).max(10),
  argumentsHash: Sha256Ref,
  votes: z.array(ApprovalVote).max(50),
  expiresAt: z.string().datetime(),
  decidedAt: z.string().datetime().optional(),
});
export type ApprovalState = z.infer<typeof ApprovalState>;

/** The gateway reports what became of an approved call. Never the arguments or the result, only a hash of the result. */
export const ApprovalOutcome = z.object({
  outcome: z.enum(["executed", "failed", "refused"]),
  /** For `refused`: why the re-check would not run it. For `failed`: `interrupted` when the call left and no usable answer came, so it may have run (ADR 0038). */
  reason: z.string().max(64).optional(),
  resultHash: Sha256Ref.optional(),
  /** The decision point's receipt for the re-check at run time. */
  receipt: z.object({ id: z.string().min(1).max(100), at: z.string().datetime() }).optional(),
  traceId: TraceId,
});
export type ApprovalOutcome = z.infer<typeof ApprovalOutcome>;

/** Who asked, for the requester rule: the principal and everyone in the chain it acts through. */
export function requesterIds(principal: Pick<PolicyPrincipal, "id" | "delegation">): Set<string> {
  return new Set([principal.id, ...principal.delegation.map((h) => h.id)]);
}

function eligible(o: ApprovalObligation, v: ApprovalVote, requester: Set<string>): boolean {
  if (requester.has(v.principal.id)) return false;
  // A person may stand in for an agent; an agent never for a person.
  const kinds = o.approvers.includes("agent") ? ["agent", "person"] : ["person"];
  if (!kinds.includes(v.principal.kind)) return false;
  if (o.role === "admin" && !(v.principal.kind === "person" && (v.principal.role === "admin" || v.principal.role === "owner"))) return false;
  // A team's approval is its people's (ADR 0044): only a person the vote shows in the team counts, never an agent.
  if (o.team && !(v.principal.kind === "person" && inTeam(v.principal.teams, o.team))) return false;
  return true;
}

/**
 * Whether an obligation can still be met by the people who may answer it
 * (ADR 0044): for a team, its members other than the requester and its
 * chain must number at least `count`. Govern refuses to open an approval
 * nobody can satisfy, and says why, instead of holding a call for 24 hours.
 */
export function obligationReachable(o: ApprovalObligation, teamMembers: readonly string[] | undefined, requester: Set<string>): boolean {
  if (!o.team) return true;
  if (!teamMembers) return false;
  return new Set(teamMembers.filter((id) => !requester.has(id))).size >= o.count;
}

/** How much a vote can grant: a refusal least, then an agent's, a person's, an admin's. */
function grants(v: ApprovalVote): number {
  if (v.decision !== "approve") return 0;
  if (v.principal.kind === "agent") return 1;
  return v.principal.role === "admin" || v.principal.role === "owner" ? 3 : 2;
}

/** Whether `a` stands for its principal instead of `b`: the later vote; at the same moment, the one that grants less. */
function supersedes(a: ApprovalVote, b: ApprovalVote): boolean {
  const at = Date.parse(a.at) - Date.parse(b.at);
  if (at !== 0) return at > 0;
  const g = grants(a) - grants(b);
  if (g !== 0) return g < 0;
  return `${a.principal.kind}\u0000${a.principal.role}` < `${b.principal.kind}\u0000${b.principal.role}`;
}

/**
 * One vote per principal: its latest, so neither the order Govern lists votes
 * in nor a principal voting again in another role can change a verdict.
 */
export function latestVotes(votes: readonly ApprovalVote[]): ApprovalVote[] {
  const by = new Map<string, ApprovalVote>();
  for (const v of votes) {
    const cur = by.get(v.principal.id);
    if (!cur || supersedes(v, cur)) by.set(v.principal.id, v);
  }
  return [...by.values()];
}

/**
 * Whether the approving votes satisfy one obligation: `count` distinct
 * eligible principals, none of them the requester or in its chain, and with
 * `distinctRoles` no two agents in the same role. Each principal counts by its
 * latest vote (`latestVotes`), so the verdict does not depend on vote order.
 */
export function obligationSatisfied(o: ApprovalObligation, votes: readonly ApprovalVote[], requester: Set<string>): boolean {
  return credited(o, latestVotes(votes), requester) >= o.count;
}

function credited(o: ApprovalObligation, latest: readonly ApprovalVote[], requester: Set<string>, given?: Set<string>) {
  const agentRoles = new Set<string>();
  let count = 0;
  for (const v of latest) {
    if (v.decision !== "approve" || !eligible(o, v, requester)) continue;
    given?.add(v.principal.id);
    if (o.distinctRoles && v.principal.kind === "agent") {
      if (agentRoles.has(v.principal.role)) continue;
      agentRoles.add(v.principal.role);
    }
    count++;
  }
  return count;
}

/** Every obligation is satisfied. An approval with none is never satisfied: there is nothing to approve. */
export function approvalSatisfied(obligations: readonly ApprovalObligation[], votes: readonly ApprovalVote[], requester: Set<string>): boolean {
  const latest = latestVotes(votes);
  return obligations.length > 0 && obligations.every((o) => credited(o, latest, requester) >= o.count);
}

/** A refusal by any principal who could have approved it ends the approval. */
export function approvalRefused(obligations: readonly ApprovalObligation[], votes: readonly ApprovalVote[], requester: Set<string>): boolean {
  return votes.some((v) => v.decision === "deny" && obligations.some((o) => eligible(o, v, requester)));
}

/** One latest answer per principal for positive credit. A denial by
 * anyone eligible at the time of that vote remains a veto. Report each
 * obligation separately, without revealing voter identities. */
export function approvalCoverage(obligations: readonly ApprovalObligation[], votes: readonly ApprovalVote[], requester: Set<string>) {
  const refused = approvalRefused(obligations, votes, requester);
  // Two different answers in the same millisecond for one voter do
  // not establish an order. Suppress positive credit on ambiguity.
  const observed = new Map<string, ApprovalVote>();
  for (const vote of votes) {
    const key = Date.parse(vote.at) + "/" + vote.principal.id;
    const earlier = observed.get(key);
    if (earlier && (earlier.decision !== vote.decision || canonicalJson(earlier.principal) !== canonicalJson(vote.principal))) {
      return { given: 0, counts: obligations.map(() => 0), refused, ambiguous: true, satisfied: false };
    }
    observed.set(key, vote);
  }
  const latest = latestVotes(votes);
  const given = new Set<string>();
  const counts = obligations.map(o => credited(o, latest, requester, given));
  return {
    given: given.size, counts, refused, ambiguous: false,
    satisfied: !refused && obligations.length > 0 && obligations.every((o, i) => counts[i]! >= o.count),
  };
}

/** The bus events Govern publishes about an approval (`com.admetos.govern.call_approval.*`), subject `callApprovalUrn(handle)`. */
export const CALL_APPROVAL_EVENT_TYPES = {
  requested: "com.admetos.govern.call_approval.requested",
  decided: "com.admetos.govern.call_approval.decided",
  executed: "com.admetos.govern.call_approval.executed",
  /** A team obligation no longer reachable went to the org's admins (ADR 0044 decision 3d): `data.team`, `data.reason`, `data.needs`. */
  escalated: "com.admetos.govern.call_approval.escalated",
} as const;

/** The only app whose `call_approval.*` events the platform acts on. */
export const CALL_APPROVAL_PUBLISHER = "govern";

/**
 * Who hears that a held call waits on them (specs/collab.md, "Approval notifications"): the bus hands each
 * of Govern's `call_approval.*` events to Accounts over a service binding, once per event, retried until
 * it returns. Accounts knows who may decide and notifies them through collab.
 */
export interface CallApprovalReactor {
  apply(orgId: string, event: { id: string; type: string; subject?: string | undefined; data?: unknown }): Promise<void>;
}

export function callApprovalUrn(handle: string): string {
  return `urn:admetos:govern:call_approval:${handle}`;
}

/**
 * The service token the gateway presents at the decision point (ADR 0026):
 * client credentials from Accounts for the gateway's own first-party client,
 * with this audience and scope, no org, and a short life. No person's or
 * app's token carries this audience, so none is ever accepted there.
 */
export const POLICY_AUDIENCE = "urn:admetos:policy";
export const POLICY_SCOPE = "policy:decide";
/** The most a policy service token may live (seconds). */
export const POLICY_TOKEN_MAX_TTL_SECONDS = 300;
