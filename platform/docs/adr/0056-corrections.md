# 0056 Corrections: a person undoing an agent's work is a refuted claim

Status: accepted (2026-12-08). Builds on ADR 0030 (claims and verdicts), ADR 0047 (scorecards read verdicts), ADR 0024 (event safety) and ADR 0012 (person subjects). No new event type.

## Context

Scorecards (ADR 0047) grade an agent from the verdicts on its claims. Those verdicts came only from checks an agent opted into (`record_expectation`, outcome probes). The strongest signal any product has, a person looking at an agent's work and undoing it, was thrown away:

- Podium's decision log lets a person override an agent's decision and say what it should have been. The override stayed in Podium.
- Operate lets a person retract an agent's plan decision. The retraction stayed in Operate, and an agent's edit to a task could only be undone by typing the old values back in.

So an agent whose work people kept undoing had a clean record, and the self-improvement loop (ADR 0047, 0048) could not see the regressions that mattered most.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **A correction is a `claim.graded` with verdict `refuted`**, about the claim every agent write makes implicitly ("this stands"). Contract: `packages/contracts/src/corrections.ts` (`correctionClaim`). | Every consumer of verdicts (Govern's track records, scorecards, regressions) picks it up with no new type, subscription or reader. A new event type would need adoption in every consumer before it counted anywhere. |
| 2 | **What counts is defined once**, as three kinds: `override` (a person marks the output wrong and says what it should have been), `revert` (a person puts a record back to exactly what it was before the agent's change, and nothing changed it in between), `reject` (a person takes back a decision the agent made). Not corrections: an ordinary later edit, declining an action the agent asked permission for, dismissing a suggestion or proposal, anything about another person's work. | The line is error versus taste. An agent that asks first did the right thing even when the answer is no; a suggestion dismissed is preference. Counting those would teach agents to stop asking. |
| 3 | **Idempotent per correction**: the claim id is `urn:admetos:<app>:claim:correction.<kind>.<work kind>.<work id>`, derived from the kind and the work only. A product stamps the record's first correction (`corrected_at`, `correctedAt`, `revertCorrectedAt`) and publishes only on that stamp; the envelope id derives from the claim, so a redelivery or a race is one event at the bus. | Correcting the same work twice is still one judgment of that work. A second event would double count in every track record. |
| 4 | **Shape**: claimant the agent by its Admetos id; check `attest` by a person in role `reviewer`; made when the work was done, due 30 days later; verdict graded by the person (their Admetos subject when known, else the app's URN for them), `observed: false`, no delegation. Outside 30 days it is not a correction. | A person attests; nothing is measured. After a month the world has moved on and an edit says nothing about the original work. |
| 5 | **Nothing typed leaves.** The statement is generated from the kind ("The agent's decision stands"). The override text, the decision text, the task title and the values put back stay in the product. | Payload-free events (ADR 0018). |
| 6 | **The conformance kit checks it**: `claims.events-valid` runs `correctionsInClaimEvent` on every claim event whose id says it is a correction. A correction must be published graded only, refuted, by a person, attested by a person, with no delegation and a 30 day window. | A product cannot publish a "correction" that raises an agent's record or claims to be measured. |

## Alternatives and failure modes

- **A new `correction.made` event type.** Every consumer needs new code before it counts, and the scorecard has two inputs to reconcile. Failure mode: corrections published for months and counted nowhere.
- **Grade the agent's existing claims instead.** Most agent work makes no explicit claim, so most corrections would have nothing to attach to. Failure mode: the signal is lost exactly where it is most common.
- **Count every later edit as a correction.** Work moves on; a person refining an agent's draft is collaboration. Failure mode: agents punished for being useful starting points.
- **Publish every override, not the first.** Failure mode: one judgment counted many times, and a person editing their override inflates the agent's error rate.
- **Let the person's display name or the override text ride along for context.** Failure mode: typed text on the bus, in every subscriber's store.

Known failure modes of the chosen option: a correction made through a path that bypasses the stamp (a direct database edit) is not published, by design; a person who corrects an agent and then re-does the agent's change themselves still counts one correction; an agent with no Admetos id is corrected locally and never published.

## Invariants, as tests

- Contracts (`packages/contracts/test/corrections.test.ts`): a correction is a refuted verdict by the person on a claim made when the work was done and due 30 days later; the claim id depends on the kind and the work only (property, seed 20261208) and is null past 128 characters; another app's work, a correction older than the work, one past the window, and another app's capability are refused; every kind passes the claim rules and the correction rules as a `claim.graded` event; a "correction" published as `met` or as `made` is flagged and other event types are ignored; in a scorecard a refutation weighs twice a miss.
- Conformance (`packages/conformance`): `claims.events-valid` includes the correction rules.
- Podium (`apps/server/src/admetos-bus.test.ts`, SQLite and Postgres): a person overriding an Admetos agent's decision publishes one `claim.graded` refuted with the generated statement and none of the decision's input or the override's text; a second override publishes nothing new; a router decision, an agent Govern does not know, and a decision past the window publish nothing (the last is still stamped). `admetos-conformance.test.ts` runs `claims.events-valid` and `objects.events-name-their-record` on the correction envelope.
- Operate (`tests/admetos-corrections.test.ts`): retracting an Admetos agent's decision twice publishes one refuted claim the vendored kit accepts; a person's own decision and a plain agent's publish nothing; reverting an agent's task change restores the fields and publishes one claim however often the task is reverted; a revert is refused once anyone changed the task since, and a person's own edit is never revertible.

## Migration path

- Podium: `SCHEMA_V23` adds `decisions.corrected_at` and `decisions.corrected_by`; it runs on boot. Earlier overrides have no stamp and are never published, so nothing is backfilled and no old judgment surfaces as new.
- Operate: optional fields `planNodes.correctedAt`, `tasks.agentChange` and `tasks.revertCorrectedAt`; a schema deploy, no backfill. Agent task changes made before the deploy have no recorded `before`, so they cannot be reverted with one action.
- Govern: nothing. `claim.graded` is already consumed and already reaches scorecards.

## Security boundary

- Only a person corrects: Podium enqueues only for a user principal, Operate's mutations take the signed-in identity, and the kit refuses any other grader. An agent cannot correct another agent.
- A correction can only lower an agent's record, never raise it, so a hostile person's worst case is a worse record for an agent in their own org, which is already within their power (they can pause it).
- Access to the record is checked before the correction (`decision:correct` in Podium, `requireTaskAccess` and `requireProjectAccess` in Operate). The claim opens through each app's object route, access-checked; a forbidden or missing claim answers 404 or null.
- No typed text, names or addresses on the bus.

## Solo account

Zero steps. Overriding, retracting and reverting work exactly as before; for an agent Admetos knows, the record now reflects it.

## Product adoption

- **Podium**: `overrideDecision` stamps and enqueues in one transaction through the existing outbox; the manifest publishes `claim.graded`; `decision` and `claim` are object kinds that open on the agent rules page.
- **Operate**: `plans.retract` on an agent's decision publishes `reject`; `tasks.revertAgentChange` (new) puts back the agent's last change to a task's title, description, status, priority, dates and assignees and publishes `revert`; both through `emitEvent`, the existing `claim.graded` mapping and the claim object route.
- **Govern**: reads them as verdicts with no change.

## Owner steps

- Podium: deploy; `SCHEMA_V23` runs on boot. Publish the updated manifest (now declaring `claim.graded`) so the bus grants the type.
- Operate: `npx convex deploy` for the schema.
- None of the three needs a new environment variable or OAuth registration.

## Not yet

- Operate has no button for `revertAgentChange` yet; the mutation and its rules are in place and the task page is the obvious home. Until then it is reachable only through the API.
- Scalar and Pipes do not publish corrections yet.
- Scorecards weight a correction like any refuted verdict; weighting corrections apart from measured misses is a scorecard decision, left to ADR 0047's successors.
