# 0057 Every policy change is a version, and Govern's events cannot be lost

Status: accepted (2026-12-08). Completes ADR 0048 (change proposals) in Govern. Builds on ADR 0031 and 0040 (mandates), ADR 0026 (agent assertions) and ADR 0018 (the bus).

## Context

ADR 0048 made a proposal, its replay and its acceptance the way a policy set changes, with a version chain that can be rolled back. Four gaps were left, and the first phase's report named them:

1. **Hand edits bypassed it.** Govern's policy editor wrote straight to `policies`. A person's edit made no version, so it could not be rolled back, and a later rollback restored a set that silently dropped it.
2. **Events could be lost.** A proposal's state change was committed, then its event was published best effort. A crash between the two, or a bus outage, lost the event for good. Mandate events had the same gap between the outbox insert and the `published_at` mark.
3. **`loadOrg` cost three round trips** (org, agents, policies) on the path every policy decision takes.
4. **No agent could accept**, though ADR 0048 allows an agent under a mandate to accept a purely stricter change.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **Every change to the live policy set is a version with a parent, made through a proposal.** No code path writes enabled policies except `applyProposal`. | One history, so a rollback restores exactly what it names and never silently drops a change. |
| 2 | **A hand edit is a proposal its editor accepts at once** (`editPolicies` in `src/lib/improvement/loop.ts`). Creating an active policy, enabling, disabling and removing go through it: a proposal by the person with their note, replayed (at most 100 recorded decisions), accepted by the same person in the same request. A disabled draft that does not change the live set is stored without a version. | One path for every change to the live set, so every change has a parent, a replay on record and a rollback. A person may accept their own proposal (ADR 0048 decision 5), so the editor sees no extra step. |
| 3 | **An outbox for Govern's proposal and mandate events.** The envelope is built before the write (`pendingOutboxRow`); the state change and the outbox row are one SQL statement (an `insert ... select` from the data-modifying CTE, so the event row exists only if the change happened) or one `sql.transaction`. A drain sends rows with retries; it runs on the existing cron and right after a change (`drainGovernOutboxSoon`). Envelope ids are deterministic per proposal transition, so a resend is one event at the bus. | A state change and its event commit together or not at all. Best effort after commit is exactly the window the first phase reported. |
| 4 | **`loadOrg` is one query**: the org row with its agents and enabled policies aggregated as JSON. Timestamps from `json_agg` are parsed back to `Date` before the policy mapper, so the result equals the three-query version. | One round trip on the hot path instead of three. |
| 5 | **Agents accept under a mandate**: `POST /api/v1/proposals/{id}/agent-accept`. The agent proves itself with its own signed assertion (Ed25519, audience the route URL, single use by `jti`). Then, in order: the agent is active and in the proposal's org; the proposal passes `acceptanceProblems` (offered, unexpired, a complete replay with nothing looser); a mandate for app `govern`, tool `accept_policy_proposal`, granted to this agent at its current version, within its budget; then the mandate's budget is spent by compare-and-set; then the proposal is accepted with decider `{kind: "agent", id, mandate}`. | Tightening may be delegated, loosening never (ADR 0048). The budget is spent only after every rule passes, so a refused accept costs nothing; compare-and-set makes two concurrent accepts under a budget of one a single acceptance. |

## Alternatives and failure modes

- **Hand edits as an unversioned side channel with an audit row.** Failure mode: a rollback restores a set without the edit, silently undoing a person's change.
- **Hand edits as proposals waiting for a second person.** Failure mode: a solo account can no longer edit its own policies.
- **Publish after commit with retries in memory.** Failure mode: a crash loses the event; the retry dies with the process.
- **Two-phase: insert the outbox row in a second statement after the change.** Failure mode: a crash between statements; or, the other way round, an event for a change that never committed.
- **A queue service.** Failure mode: a new vendor and a second system of record; Postgres already is one (ADR 0018).
- **`loadOrg` cached in memory.** Failure mode: a disabled policy keeps applying until the cache ages out. A cache can come later on top of one query.
- **Agent accepts with a person's token, or with the mandate alone.** Failure mode: person tokens refuse agents (ADR 0012); a mandate is authority, not identity.

Known failure modes of the chosen option: the drain is at-least-once (the bus dedupes on the envelope id); an outbox row whose org has uninstalled Govern is dropped after its retries and logged; a person who edits while a proposal is offered makes that proposal stale, and accepting it is refused with 409, as ADR 0048 already does.

## Invariants, as tests

- `src/lib/improvement/hand-edits.test.ts`: a policy added in the editor is a version accepted by the person at once, with its offered and accepted events; disabling then enabling are two versions and the second restores the first set's hash; an edit that changes nothing writes nothing; the same edit twice at the same instant is one proposal; the note names what was done, never the policy's condition.
- `src/lib/improvement/store.test.ts`, against the real Neon driver's request bodies: a proposal and its offered event are one statement, the event selected from the insert; a move writes its event only from the moved row, so a refused compare-and-set writes none; with the bus off the change still happens and no event is written; acceptance is one transaction with the accepted event, and with a rollback's undone proposal and its own event.
- `src/lib/policy-plane/load-org.test.ts`: `loadOrg` loads the workspace, its agents and its enabled policies in one round trip (three before), and answers null for an unknown org in one round trip. Measured on a counting fake: 3 round trips at 97 ms before, 1 at 30 ms after (logged, not asserted, so a slow machine cannot fail it).
- `src/lib/improvement/agent-accept.test.ts`: a purely stricter change is accepted with the agent and its mandate recorded and one call spent; a change that loosens anything is refused and spends nothing; no proof of the agent's key, a replayed proof, or a paused agent is refused; a mandate for another tool, another agent, a changed agent version, or one revoked or spent is refused; two acceptances under a budget of one: one wins and the other is refused before the set changes.
- The earlier improvement and mandate tests pass unchanged, with the in-memory store emitting inside the same calls.
- Checked once by hand on PGlite with the real SQL (not committed: PGlite is not a Govern dependency): an edit, a refused re-accept and an accepted rollback each leave exactly their events in the outbox; `loadOrg` returns the same org in one round trip.

## Migration path

- Govern: no table changes. The outbox and `admetos_agent_assertions` tables already exist. Policies created before this change are the live set; the first hand edit after deploy records its parent as the set in force.
- Events: drained by the existing cron. Proposal and mandate events already published are not republished.

## Security boundary

- The agent route takes no person session. It accepts only the agent's own assertion for that exact URL, once.
- An agent can only make policies stricter, and only under a mandate an admin granted for exactly this tool; it cannot dismiss, roll back or loosen.
- Outbox rows hold the payload-free envelope only; the drain's token mint and publish carry a deadline and a `traceparent`. No secret is stored with a row or logged.

## Solo account

Zero steps. Editing a policy looks and behaves as before; the history and rollback simply include it now.

## Product adoption

- **Govern**: the editor actions (`createPolicyAction`, `setPolicyEnabledAction`, `deletePolicyAction`) go through `editLivePolicies`; proposals and mandates publish through the outbox; `loadOrg` is one query; the agent accept route is live where Govern's database is configured.
- Agents reach the route with the assertion they already sign for Govern's agent API; the tool name `accept_policy_proposal` is what an admin grants in a mandate.

## Owner steps

- Deploy Govern. No migration, no new environment variable.
- To let an agent accept stricter changes: an admin grants it a mandate for app `govern`, tool `accept_policy_proposal`, with a budget.

## Not yet

- The `accept_policy_proposal` tool is not yet in Govern's MCP catalog; agents call the REST route.
- A disabled draft is still inserted and deleted directly: it is not part of the live set, so it needs no version. Enabling it is the versioned change.
