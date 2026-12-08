# 0044 Team policy: rules that name a team, and approvals a team gives

Status: accepted (2026-12-08), amended 2026-12-08 (decisions 3a to 3d). Decisions 1 to 5 and the amendment are built in the contracts, the gateway, Operate and Govern. In Govern a team obligation comes from an org policy's `approverTeam` rather than a Cedar annotation, because org policies are not Cedar text; the floor is, and sees team parents. Decision 6 (mandates approved by a team) is accepted and not yet built.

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

Note on decision 6 (mandates by team), for when it is built: the grant is an ordinary held call whose obligation names the team, so it needs nothing new. It is reachable by footings (3a to 3c), escalates to the admins when the team empties before anyone grants it (3d), and the mandate records the team that granted it (`approvedByTeam`), never a person standing in for the team. A team later deleted or emptied does not revoke a granted mandate; the mandate's own expiry and budget bound it, as for one an admin granted.

## Amendment 1 (2026-12-08): members who never signed in

Decision 3 failed closed on a team whose people Govern had never seen. Govern knew a person's teams only from its own membership rows, which exist once someone signs in, so a team that approves from Operate and never opens Govern looked empty and every call held for it was refused as unreachable.

| # | Decision | Reason |
|---|---|---|
| 3a | **Govern keeps a footing for every member of a bound org**, keyed by the Admetos subject, from Accounts' member events (`member.role_changed`, `member.teams_changed`, `member.removed`, `person.erased`) and team names from `team.updated` and `team.deleted`. They arrive live, and are read back from the bus log (`GET /v1/events?type=…&after=…`) for everything before Govern subscribed: the same machine token and scope as a subscription (`events:subscribe`), bounded by the same grant, with a deadline and a `traceparent` on each read, incrementally by a cursor per type. | Accounts has no members read API, and adding one would be a second way to learn the same facts. The bus log already holds every footing in order, and the grant that lets Govern receive them is the authority to read them back. |
| 3b | **A footing only moves to a version at least its own**; a removal is a tombstone a later footing lifts; an erasure is final; an unstamped change never writes one. Footings are ordered independently of sign-in marks. | A read-back replays old events after newer ones; only the version keeps it from undoing them. |
| 3c | **Reachability counts every live footing in the team; a vote counts only for a person Govern has seen** (signed in, linked, not erased, a member of the bound workspace). An unseen member's approval from another product is recorded and not counted, and is counted the moment they sign in (Govern recounts that person's pending approvals from the sign-in). | A footing is Accounts' word about a subject; the sign-in is the person proving they are it. Counting a person toward who *could* approve needs only the first; counting their approval needs both. |
| 3d | **A held call whose team can no longer reach its quorum goes to the org's admins.** When a footing change, a removal or a read-back leaves a pending team obligation unreachable, Govern turns it into an admin obligation of the same count, writes an audit row (team, reason `team_unreachable`, members left, members needed, the event that caused it), publishes `com.admetos.govern.call_approval.escalated` (`team`, `reason`, the new `needs`) and counts the votes again, so an admin who already approved settles it at once. Once per (call, team), by compare-and-set. Operate drops the task's team on that event, so its admins can approve. | Decision 3 applies at hold time; this is the same rule later. A call nobody in the team can approve must not wait until it expires; the org's admins are the people who could have approved it without a team. |


- **Team membership read from the request.** The requester could name a team of one friendly person.
- **Counting agents in a team quorum.** An agent in a team is still an agent; separation of duties is about people agreeing.
- **Waiting on an unreachable quorum until expiry.** Looks like an approval queue, behaves like a denial.
- **A product deciding team membership by asking Accounts on each click.** There is no org read API, and a footing mirrored under the version rule is already exact.

## Invariants (as tests)

- `packages/contracts/test/teams.test.ts` ("a team's approval"): only distinct people shown in the team count; an outsider, an untagged person, a duplicate vote and an agent tagged with the team do not; the requester's chain never counts; only a team member's refusal ends it; reachability needs enough members besides the requester and is false on unknown members.
- `apps/mcp/test/gateway.test.ts`: a person's teams reach the decision point from their token; an agent's principal has none.
- Operate `tests/admetos-inbound.test.ts` ("Admetos teams"): a held call for a team becomes a task whose description names the team; a person outside it can neither approve nor complete it; a person in it approves and one `task.approved` goes out; a held call with an unreadable team creates no task; an escalation drops the task's team.
- Govern `src/lib/admetos/footings.test.ts`: footings order by version, a removal is lifted only by a newer footing, an erasure is final; the read-back uses the subscribe token, skips other orgs, resumes from its cursor and has a deadline. `src/lib/policy-plane/approvals.test.ts` ("an approving team"): an unseen member makes a team reachable, their vote counts only after sign-in; a team emptied after the hold escalates once to the admins, with the audit row and the event; an expired call never escalates.

## Migration path

Optional fields only. An obligation without `team` behaves exactly as before. Operate's tasks without `approverTeamId` behave as before. Govern adopts by emitting `data.approverTeam` on `call_approval.requested` when an obligation names a team.

## Security boundary

Team membership is read from the voter's token or a product's mirror of signed footings, never from the request or the requester. An unreadable team is refused, never treated as "anyone". The requester's chain is excluded whether or not it is in the team. Closing a gated task stays open to anyone who could before: a refusal never needs a quorum.

## Solo experience

A personal workspace has no teams, so no obligation there names one and nothing changes for a solo account.

## Product adoption

Existing contracts: the policy principal, `ApprovalObligation`, Govern's `call_approval.requested`, and Operate's held-call intake. Operate is the first product; Podium can gate an agent's floor request (ADR 0043) on a team the same way.

## Owner steps

- Govern: apply migrations `20261225_admetos_teams` and `20261226_admetos_footings` (footings, team names, read-back cursors, escalation audit rows), re-register Govern's manifest so its subscriptions to `member.teams_changed`, `team.updated` and `team.deleted` are granted and `call_approval.escalated` may be published, and let the cron create the subscriptions and read the footings back (every five minutes). The policy editor sets `approverTeam`.
- Operate: re-register the manifest so its subscription to `com.admetos.govern.call_approval.escalated` is granted.

## Open risks

- A person removed from a team after voting keeps their vote on a request already decided; on a pending one both Govern (`recountVoter`, from the footing it mirrors) and Operate (`recountApprovals`) take it back. The two recount separately, from the same events, so they agree only once both have applied the footing.
- Footings read back from the bus log are as complete as the log: a member whose last change predates the bus has no footing until Accounts publishes one for them (any role or team change does). Such a member is not counted toward reachability, so the error stays on the closed side.
- An escalation is to the admins, not back to the team: if the team regains members later, the call stays with the admins.
