# 0042 Teams, and the rest of the org model

Status: accepted (2026-12-08) for teams (decisions 1 to 6, built). Decisions 7 to 10 (guests, delegation inside a team, moving work between workspaces, switching workspaces) are proposed. The members table is Ingot component 03.

## Context

A workspace today is a flat set of people with one of three roles (ADR 0002) and a set of agents Govern has bound to it (ADR 0011). That is enough for one person and for a small group. It breaks when a workspace holds more than one group of people. A design review should be approved by design, not by whoever in the company clicks first. A refund over a limit should be approved by finance. An agent working on support tickets should be visible to the support people, without a new workspace that cuts it off from everyone else. Every product has started to invent this for itself: Operate has `approvalsRequired` and no notion of who, Podium has channels, Pipes has none. Without one platform answer each product grows its own teams, and policy can never name a group, because Govern would need to read five different definitions of one.

Two products outside Admetos already show where this is going.

- **Buzz** (github.com/block/buzz, Apache-2.0, read 2026-12-08) puts people and agents in one room as equal members. Every act is a signed event from a per-member key, membership of the room is the only access check, an agent answers one prompt at a time per channel, and the room keeps a hash-chained log. It has no group inside a room, no delegation (an agent acts as itself or not at all), and its approval gate is declared but not wired to anything.
- **OpenAI** shipped group chats in ChatGPT (openai.com/index/group-chats-in-chatgpt; TechCrunch, 2025-11-20): up to 20 people and the model in one conversation, the model deciding when to reply, piloted first in a few regions and then made broadly available. Reports from April 2026 (reworked.co, the-decoder, enterprisedna; I could not reach openai.com from this environment to confirm) describe "workspace agents" in ChatGPT Business and Enterprise that a team shares, with admin controls over what they may touch. One source (archyde) describes a "ChatGPT Space" for shared projects; that is single-sourced and unverified. None of these define a group of people that a policy or an approval can name, and none carries one identity across products.

The strongest ideas to keep: membership is the access check (Buzz), every act is attributable to a principal (Buzz), and a shared agent belongs to a group rather than to its maker (OpenAI). What neither has, and what Admetos can do because it is the issuer for every product: a group that is part of a person's footing, carried in their token, ordered with their role, and readable by policy everywhere at once.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **A team is a named set of a workspace's members, kept by Accounts** (`orgTeam`, `orgTeamMember`, migration 0013). Id `tem_` and 26 base-36 characters. Names unique in the workspace ignoring case, 1 to 80 characters, no address, no markup. At most 200 teams per workspace, 32 per person. Only owners and admins change teams. | One definition, at the issuer, so every product and Govern read the same groups. The caps bound the token claim. |
| 2 | **Teams are part of the person's footing, like their role.** Every team change moves the membership version forward (ADR 0012's counter, unchanged), and `member.teams_changed` carries the whole footing (role and teams) at that version, read after the version moved. `member.role_changed` now carries `teams` too. | A delta event can be applied out of order into a wrong state; a snapshot under a version cannot. Concurrent changes each read after their own bump, so the highest version always holds the latest truth. Products already order role changes this way (`membershipChangeApplies`), so they learn nothing new. |
| 3 | **A person's token names their teams** (`org.teams`), read after `org.membershipVersion`, so the two are one footing. Absent when none. The gateway's token exchange and Accounts' MCP stamp it from the database, never from what the caller sent. Agent tokens carry no teams. | A product can decide on a team without a call back to Accounts, and the version tells it whether the claim is older than what it already applied. |
| 4 | **The team's name is published, nothing else about it.** `team.updated` (`org, teamId, name, by`) on create and rename; `team.deleted` after each member's footing. Products have no org read API, so the name has to travel. Payloads still never carry a person's name or address. | Products need a label to show ("Only people in Design can approve this"). A team name is what an admin called a group, not personal data. |
| 5 | **Writes that hold an invariant are single conditional statements.** Adding a member is one `insert ... select ... where` that checks the team is in the workspace, the person is a member, and they are under the cap. Creating a team checks the per-workspace cap the same way, and the unique index refuses a duplicate name. | Two requests can never both pass a check that only one should. |
| 6 | **A personal workspace has no teams.** Every team write refuses one, its page never mentions teams, and its tokens never carry the claim. | A solo account is first-class with zero extra steps: nothing about teams appears until a second person does. |
| 7 | **Guests (proposed).** A guest is a member with a fourth footing, `guest`, scoped to named teams: their token carries `role: "guest"` and the teams they may see, and every product treats a guest as seeing only what is shared with those teams. Invited like a member, by address, with an expiry. Contracts change: `MemberRole` gains `guest`, which every product must handle (an unknown role is refused today, so an old product fails closed). | The external collaborator is the most common reason teams are created in the first place. Failing closed is the property that makes adding a role safe. |
| 8 | **A person's agent inside a team (proposed).** An agent a person owns acts in a workspace under that person's footing, narrowed: its token carries the RFC 8693 `act` chain (ADR 0012 already exchanges person tokens) with the person as the subject, and Govern sees `principal.delegation` with the person's teams. It can never approve (decision 3 of ADR 0044) and is never counted in a team quorum. A shared agent is one Govern binds to the workspace and assigns to a team; it carries no person's footing. | Delegation is what Buzz lacks. Keeping it a chain, not a new principal type, reuses the requester-chain exclusion every approval rule already applies. |
| 9 | **Moving work between workspaces (proposed).** Work is never copied silently. A person moves records from their personal workspace into a team workspace (and back, for records they authored) through a consent grant: Accounts issues a one-time `transfer` grant naming the source and target workspace, the record URNs and the person; each product that owns a URN moves it and publishes `object.moved` with the old and new URN, linked `from`. A product that cannot move a kind says so and the record stays. | A copy forks and stops tracking. A URN-level move keeps every link and event chain intact, which is the point of shared URNs. |
| 10 | **Switching workspaces (proposed).** One person in many workspaces switches through Accounts (`/select-org`, already the token's org picker) and every product honours the token's `org` as the current workspace. A product shows the switcher by linking to Accounts, never by keeping its own list. | One answer to "which workspace am I in", owned by the issuer that signs it. |

## Rejected

- **Better Auth's built-in teams.** It keeps teams but does not version them with the membership and has no lifecycle events, so products would still read a delta stream in any order. The tables are named `orgTeam` so the plugin's own `team` table is never collided with.
- **A delta event (`member.added_to_team`).** Applied out of order it leaves a person in a team they left, and a product cannot tell. The snapshot is a few more bytes.
- **Teams carried only by Govern.** Products would have to call Govern to label an approval or filter a list, and a person's footing would live in two places.
- **Nested teams.** Every evaluation would need the tree; nothing asks for it yet. A team can be added later as a member of a team if it is ever needed, as a new claim.
- **Putting team names in the token.** Names change without a version bump and would make tokens stale for a label. Ids are stable; names travel on events.

## Invariants (as tests)

- `apps/accounts/test/teams.test.ts`: the event sequence and footing of an add; a member cannot manage teams (403); a personal workspace refuses teams and its page does not mention them; name uniqueness ignoring case; a non-member and a foreign team refused; the per-person cap; an idempotent add publishes nothing; the token carries sorted team ids at the new version; removal empties a person's teams and publishes only `member.removed`; a role change carries teams; a deletion publishes footings before `team.deleted`; concurrent changes converge to the database.
- `packages/contracts/test/teams.test.ts`: claim parsing (sorted, distinct, bounded, legacy tokens parse), payloads registered and free of a person's name, and a fast-check property that a product replacing the footing under `membershipChangeApplies` ends on the newest footing for any delivery order with redeliveries.
- Conformance kit 0.5.0, `lifecycle.team-footing-out-of-order`: late and duplicate footings mixed with a newer role change end on the newest role and teams, replaced rather than merged; a stranger's footing adds no member. The fake product's `mergesTeams` and `membershipArrivalOrder` flaws fail it.
- Operate, `tests/admetos-inbound.test.ts` ("Admetos teams"): footings in any order, a stranger never added, an unreadable list refused whole, a rename after a deletion ignored, a stamped token states teams (none when absent) and an unstamped one leaves them.

## Migration path

Migration 0013 only adds tables; nothing existing changes. Tokens and events gain optional fields, so every product that does not read them is unaffected. Products adopt by subscribing to `member.teams_changed`, `team.updated` and `team.deleted` and reading `org.teams`; Operate is the first.

## Security boundary

Only owners and admins change teams, checked on every post. A person's teams in a token come from Accounts' database at mint or exchange time, never from the caller. Team membership never widens a role: it only narrows who counts for an approval. Leaving or removal takes the person out of every team before `member.removed` is published. Products refuse an unreadable teams list whole rather than read it as "no teams".

## Product adoption

Existing contracts only: the membership version, the outbox, the manifest's `events.subscribes`, and the `org` claim. Operate mirrors teams on its memberships, keeps the names, and gates team approvals (ADR 0044). Podium can map a team to a channel's audience; Pipes and Symbolic can scope a workflow or a run to a team the same way.

## Owner steps

- Apply D1 migration `0013_teams.sql` to the Accounts database before deploying.
- Re-register Operate's manifest (it now subscribes to the three new types) and re-run `admetosSubscriptions:ensureAll` so the subscriptions exist.

## Open risks

- A person in more than 32 teams is refused; large organisations may need more. The cap bounds the token, and raising it is a contracts change.
- Team names are visible to every member of the workspace and to every installed app that subscribes. An admin who names a team after a person publishes that name.
- Decisions 7 to 10 are designed, not built. Guests in particular change `MemberRole`, which every product reads.
