# 0044 Team policy: rules that name a team, and approvals a team gives

Status: accepted (2026-12-08). Decisions 1 to 5 are built in the contracts, the gateway, Operate and Govern. In Govern a team obligation comes from an org policy's `approverTeam` rather than a Cedar annotation, because org policies are not Cedar text; the floor is, and sees team parents. Decision 6 (mandates approved by a team) is accepted and not yet built.

## Context

Govern holds approvals with obligations: so many approvers, of these kinds, distinct roles or not, the requester's chain excluded (`ApprovalObligation`, ADR 0026). Operate turns a held call into a task that `approvalsRequired` different people must approve. Nothing says which people. Any member of the workspace can approve a production database drop, and in practice the first person to see it does. With teams (ADR 0042) the workspace can say who: design approves design, finance approves refunds.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **An obligation can name a team** (`ApprovalObligation.team`, a team id). Then only votes from people the vote shows in that team count, never an agent's, and the requester's chain is still excluded. A refusal by someone outside the team does not end the request; a refusal by someone in it does. | The team is a narrowing of who counts, on top of the rules that exist. Nothing that counted before counts more. |
| 2 | **Team membership comes from the vote's principal**, which comes from the voter's token (`ApprovalVote.principal.teams`), never from the request. | The requester must not be able to name the people who can approve it. |
| 3 | **An obligation that cannot be met is known before it waits** (`obligationReachable(o, teamMembers, requester)`): with a team, enough distinct members besides the requester's chain must exist. Govern holds a call only on a reachable obligation; an unreachable one is refused at once, naming the team, rather than waiting until it expires. With unknown members it is unreachable. | A request no one can approve is a silent denial with a delay. Failing closed on unknown is the only safe reading. |
| 4 | **Products enforce what they show.** The gateway sends a person's teams on the policy principal. A product that turns a held call into its own approval (Operate) records the team (`tasks.approverTeamId`, from Govern's `data.approverTeam`) and refuses an approval, or a completion that would stand in for one, from anyone not in it, by the teams it mirrors from footings and tokens. An unreadable team on a held call refuses the whole request rather than open it to everyone. | A product that lets anyone click Approve would make the team rule decoration. |
| 5 | **Cedar names teams as parents** (proposed for Govern). Govern builds `Admetos::Team::"tem_…"` entities from the principal's `teams` and makes each a parent of the principal, so a rule reads `principal in Admetos::Team::"tem_…"`. A rule can hold a call for a team (`@obligation("team", "tem_…")`). Rules are per workspace, written by owners and admins. | `in` over parents is how Cedar expresses groups; it needs no new operator and policies stay analysable. |
| 6 | **A mandate can be granted to and approved by a team** (proposed for Govern). A mandate (ADR 0040) may name an approving team: granting it then needs the obligation of decision 1 with that team, and its use is attributed to it. A mandate is never granted to a team as the agent: agents act, teams approve. | Teams already own the call they approve; letting them pre-approve a budget for it is the same authority, spent ahead of time. |

## Rejected

- **Team membership read from the request.** The requester could name a team of one friendly person.
- **Counting agents in a team quorum.** An agent in a team is still an agent; separation of duties is about people agreeing.
- **Waiting on an unreachable quorum until expiry.** Looks like an approval queue, behaves like a denial.
- **A product deciding team membership by asking Accounts on each click.** There is no org read API, and a footing mirrored under the version rule is already exact.

## Invariants (as tests)

- `packages/contracts/test/teams.test.ts` ("a team's approval"): only distinct people shown in the team count; an outsider, an untagged person, a duplicate vote and an agent tagged with the team do not; the requester's chain never counts; only a team member's refusal ends it; reachability needs enough members besides the requester and is false on unknown members.
- `apps/mcp/test/gateway.test.ts`: a person's teams reach the decision point from their token; an agent's principal has none.
- Operate `tests/admetos-inbound.test.ts` ("Admetos teams"): a held call for a team becomes a task whose description names the team; a person outside it can neither approve nor complete it; a person in it approves and one `task.approved` goes out; a held call with an unreadable team creates no task.

## Migration path

Optional fields only. An obligation without `team` behaves exactly as before. Operate's tasks without `approverTeamId` behave as before. Govern adopts by emitting `data.approverTeam` on `call_approval.requested` when an obligation names a team.

## Security boundary

Team membership is read from the voter's token or a product's mirror of signed footings, never from the request or the requester. An unreadable team is refused, never treated as "anyone". The requester's chain is excluded whether or not it is in the team. Closing a gated task stays open to anyone who could before: a refusal never needs a quorum.

## Solo experience

A personal workspace has no teams, so no obligation there names one and nothing changes for a solo account.

## Product adoption

Existing contracts: the policy principal, `ApprovalObligation`, Govern's `call_approval.requested`, and Operate's held-call intake. Operate is the first product; Podium can gate an agent's floor request (ADR 0043) on a team the same way.

## Owner steps

- Govern: apply migration `20261225_admetos_teams` (workspace_members.admetos_teams, policies.approver_team), re-register Govern's manifest so its subscription to `member.teams_changed` is granted, and let the subscription cron (or a redeploy) create it. No screen sets a policy's `approverTeam` yet; set it in the database until one exists.
- Operate: none beyond ADR 0042's (manifest re-registration and subscriptions).

## Open risks

- A person removed from a team after voting keeps their vote on a request already decided; on a pending one both Govern (`recountVoter`, from the footing it mirrors) and Operate (`recountApprovals`) take it back. The two recount separately, from the same events, so they agree only once both have applied the footing.
- Reachability is checked once, when the call is held. If the team empties afterwards the call waits until it expires.
- Govern reads team members from the people it has mirrored (signed in at least once). A team whose members have never opened Govern is unreachable there, and the call is refused.
