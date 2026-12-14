# 0048 Change proposals: replayed, offered, accepted, versioned

Status: accepted (2026-12-08). Builds on ADR 0047 (what opens a proposal), ADR 0041 (replay), ADR 0031 and 0040 (mandates), and Operate's screen and panel proposals (the consent shape).

## Context

Admetos can now say that something got worse (ADR 0047). The system must not then change itself. Every product that steers agents has something that could be changed in response: Govern's policy set, Operate's routing and panels, Podium's prompts and skills, Pipes' loops. Today those change by hand edit, in place, with no version, no record of why and no way back; and a change is judged by how it reads, not by what it would have done.

Operate already has the shape that works for people: a machine proposes, the proposal is previewed against real data, a person accepts or dismisses, the result is attributed, and nothing moves while you read.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **A proposal** (`@admetos/contracts` `ChangeProposal`) names its target `{kind, ref, from}` (kinds `policy`, `routing`, `prompt`, `skill`, `loop`), the candidate's content hash `to`, a summary computed by the owning product from the two versions, the reason (`regression` with both scorecards, `requested`, or `rollback`), the proposer (`system`, `agent` or `person`), the replay report, and its state (`offered`, `accepted`, `dismissed`, `superseded`, `expired`, `rolled_back`). Its URN is `urn:admetos:<app>:proposal:<id>` and its card is `work`. | One shape for every product, so a person reads every proposal the same way. No new universal kind: a proposal waits on a person, which is what `work` is. |
| 2 | **Never silent.** A proposal changes nothing. Only accepting it writes a version. A regression is proposed by the product that measured it (`system`), never by an agent. | The consent shape. An adaptive system that rearranges itself unasked cannot be learned or trusted. |
| 3 | **Replayed before it is offered.** Every offered proposal carries a `ReplayReport`: recorded decisions in the window (at most 500, newest first) decided again from their own basis (ADR 0041) under the version in force and under the candidate, counted as unchanged, stricter or looser by transition (`allow>require_approval` and so on), joined with the verdicts on the claims that name each decision, and how many could not be replayed. | A change is judged by what it would have done to real history, not by how it reads. Joined with verdicts it says whether it would have held back work that turned out wrong or work that turned out right. |
| 4 | **Accepting is a compare and set** on the version in force (`nextVersion`): a proposal made against a version that has since been replaced is stale (409) and is offered again against the new one. Each accepted change appends a `ChangeVersion` `{seq, hash, parent, proposal, restores?, by, at}`; the history is append-only. | What was replayed is what is applied, or nothing is. |
| 5 | **Who accepts** (`acceptanceProblems`): only an offered, unexpired proposal; never its own proposer unless a person; a person always; an agent only under a mandate the owning product checked, and only a change the replay shows is purely stricter (nothing looser, nothing unreplayable). Only a person dismisses. Proposals expire after 14 days. | Tightening autonomy can be delegated; loosening it is a person's call, always. |
| 6 | **Rollback is a proposal.** Restoring a version in the history, or the version the first one replaced, is replayed and offered like any change; accepting it appends a version with `restores`, and the proposal whose version was undone moves to `rolled_back`. | Undoing a change is a change to what governs agents, with the same evidence and the same consent. |
| 7 | **Events**: `com.admetos.<app>.proposal.{offered,accepted,dismissed,expired,rolled_back}`, subject the proposal's URN, data `{proposal, version?, object, links}`; `accepted` carries the version it made. The conformance kit checks them (`proposals.events-valid`, kit 0.5.0). | Other products, and a person's own agents, follow changes to what governs them through the bus they already read. |

## Alternatives and failure modes

- **Apply automatically above a confidence bar.** Rejected by decision 2: the first wrong automatic change costs the trust the loop depends on.
- **Simulate against synthetic requests.** Says nothing about this workspace's real traffic; the recorded basis exists precisely so history can be re-run.
- **Store diffs instead of whole versions.** Content hashes of whole versions make CAS and rollback trivial and texts are small and deduplicated (`admetos_policy_texts`).
- Failure modes: a policy hand-edited between offer and accept (409, offered again); two people accepting at once (one version, the other 409); a crash between the state change and the event (the change stands, the event is lost and logged; next gap below); decisions recorded before ADR 0041 (counted `unreplayable`, which blocks agent acceptance); a candidate that changes nothing (refused at offer).

## Invariants, as tests

- Contracts (`test/improvement.test.ts`): a proposal must change something; its replay must be of its own candidate against its own `from`; a rollback restores exactly what it names; `decidedBy` exactly when decided; lifetime at most 14 days; for any replay with something looser, no agent under any mandate may accept (property, seed 20261208); versions are a CAS chain (property); restoring the parent of the first version works; proposal events are checked for subject, app, state per verb, version on accept and acceptance rules.
- Conformance (`proposals.events-valid`): required when an app publishes proposal event types.
- Govern (`src/lib/improvement/improvement.test.ts`, `events.test.ts`): a regression opens one proposal and changes nothing; replay counts stricter decisions and joins verdicts (4 of 6 held back were refuted); a person accepts and the version records its parent; a set edited since is refused with 409; an agent without a mandate is refused, and with a mandate only on a complete, purely stricter replay; only a person dismisses; offers expire; rollback by proposal restores the original set and marks the undone proposal `rolled_back`; every event the loop publishes names its declared record. Run through kit 0.5.0 (built from this commit) as Govern's `proposalEvents` adapter, `proposals.events-valid` passes.

## Migration path

Additive: new contract module, new event types, new Govern tables (`admetos_proposals`, `admetos_policy_versions`, `admetos_score_states`). Policies a proposal removes are disabled, not deleted, so their rows survive a rollback. Hand edits keep working; they are not yet recorded as versions (next gap below), which makes a pending proposal stale, the safe direction.

## Security boundary

- Accepting through Govern's API is for an owner or admin person of the workspace, with their own Admetos access token; an API key is refused.
- The acceptance is one database transaction whose first statement re-checks the policy set's fingerprint and whose second re-checks the proposal is still offered (`admetos_assert` raises), so no interleaving applies a change that was not the one replayed.
- Candidate policy ids include the workspace, and the upsert only updates a row in the same workspace: a proposal cannot touch another tenant's policy.
- Events carry ids, hashes, counts and policy names; never a decision's request, a claim's content or a person's name.

## Solo account

Zero extra steps. A person with one workspace sees a proposal only when their own agent regressed, accepts or dismisses it with one call, and can roll it back with one more.

## Product adoption

Govern: the policy set as the target (`urn:admetos:govern:policy_set:<workspace>`), proposals opened by ADR 0047 regressions with a candidate that holds that agent's writes through that capability for a person, replayed against `admetos_policy_decisions`, served at `GET /api/v1/proposals`, `POST /api/v1/proposals/<id>/accept|dismiss`, `GET|POST /api/v1/policy-versions`, published on the bus, swept hourly by the existing cron. `proposal` declared in Govern's manifest as an object (`work`) and the five event types as published.

## Not yet (honest boundary)

- No Govern UI for proposals: they are API and bus only. The card in Operate's inbox (a `work` card with `about` the policy set) is how a person sees one today.
- No agent-facing accept route: the rule allows an agent under a mandate, and no route issues that yet.
- Govern's vendored kit stays at 0.4.2 for now: 0.5.0 also carries `lifecycle.role-change-out-of-order` (membership versions), which Govern does not apply yet. When it does, re-vendor and add the `proposalEvents` adapter (`proposalEnvelopes` in `src/test/improvement-memory.ts`).
- Hand edits to policies are not yet versions; Podium prompts, Operate routing and Pipes loops are not yet targets.

## Amendments

- ADR 0077: residents propose skills (target kind `skill`, ref the resident's URN, hashes of its skill set) with a replay report that samples nothing, because a skill has no recorded decisions to be replayed against. Decision 5 gains a rule: a change to a `skill` or a `prompt` (`PERSON_ONLY_TARGETS`) is accepted only by a person, never by an agent under any mandate, since nothing can show it only tightens what an agent does. The agent layer (`agents`) publishes `proposal.offered`, `accepted`, `dismissed` and `expired` for them.

## Owner steps

- Apply Govern migration `20261223_admetos_improvement_loop.sql`. No new environment variables; the sweep runs inside the existing `admetos-events` cron (CRON_SECRET as today).
