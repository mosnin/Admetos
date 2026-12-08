# 0030 Claims and verdicts: one shape for "did it work", graded by someone else

Status: accepted (2026-12-08)

## Context

Five products already check whether work did what it said, each in its own shape, and none of the answers reaches the policy point.

- **Operate calibration** (`convex/calibration.ts`): a decision carries a claim stated as a panel query, a direction and a horizon; the baseline is measured at attach time; a cron grades it `met`, `missed` or `unevaluable`.
- **Operate outcome checks** (`convex/outcomeAssurance.ts`): a completed task can carry a check that is run later.
- **Symbolic ShipTruth**: evidence moves `proposed`, `approved`, `observed`, `verified`, `failed`, `unknown`, and an agent key's own verdict is refused.
- **Govern registry commitments**: commitments scored only when a counterparty in another org attests, with a 180 day half-life.
- **agent-starter** "done with proof": the proof is a free string nobody grades. **Podium** decide overrides are corrections of a model's judgment that become an eval set, never a record.

So "this agent's work holds up" is known in five places and usable in none. Policy (ADR 0025) can say who acted and what the tool is, never whether the actor's past work was right. The graph (ADR 0015) links records but has no edge for "this claimed that, and it turned out so". An agent's track record, the thing that would let a person stop reviewing every call, cannot be computed because there is nothing common to compute it from.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **A claim is a contract type** (`Claim` in `@admetos/contracts` `claims.ts`, `version: 1`): `id` (`urn:admetos:<app>:claim:<id>`), `subject` (the URN the claim is about: a task, a deploy, a contact, an outreach batch; never the claim itself), `claimant` (`{kind: "agent", id, version?}`), `delegation` (the chain the agent acted for, as the call's policy request recorded it), `statement` (one line, at most 200 characters), `check` (decision 2), `madeAt` and `dueAt` (after `madeAt`, at most 365 days later), and the `traceId` and `receiptId` of the call that produced the work when there was one. | One shape is what lets Govern count, the graph link and the console show what five products already do. The receipt ties a claim to the exact policy decision that let the work happen. |
| 2 | **A check says how the claim will be graded, in one of three kinds**: `measure` (a query the owning app names and runs, a direction `down`, `up`, `at_most`, `at_least` or `unchanged`, a `threshold` exactly for `at_most` and `at_least`, and the `baseline`; Operate's calibration vocabulary, generalised), `probe` (a named, versioned deterministic check the owning product runs, such as ShipTruth's verification or Scalar's enrichment re-match, passing or failing), and `attest` (a person, an agent in another role, or a counterparty, named by id or by role). Every claim has one. Work that carries no check is not a claim; it is unverified work, and publishes none. | Products already grade in these three ways. Saying which one up front is what makes a later verdict mean something. A check kind that checks nothing would let a product publish "claims" that can only ever be counted as noise. |
| 3 | **The baseline is measured when the claim is made, by the product that owns the check, and never supplied or backfilled.** A `measure` claim without one does not parse. A claim cannot be attached to work after the work changed what the check reads. | Operate learned this: a baseline read afterwards already contains the effect, so the claim compares the world to itself and can never be wrong. |
| 4 | **A verdict is a separate record** (`Verdict`): `claim`, `outcome` (`met`, `missed`, `refuted`, `unevaluable`), `grader` (`{kind: person, agent, probe or counterparty, id, version?}`), `observed` (the measured value or the probe's pass, never payload content), `evidence` (refs to records in any app), `at`. A verdict other than `unevaluable` shows what it saw: `observed`, evidence, or both. `refuted` means the work was wrong (Symbolic `failed`, an enrichment that named the wrong person, a counterparty saying no); `missed` means it did not achieve the stated effect; `unevaluable` means the check could not run and counts as neither. | Missing an effect and being wrong are different failures with different costs; a record that merges them cannot tell a timid agent from a careless one. |
| 5 | **The claimant never grades its own claim.** `verdictProblems` refuses a verdict whose grader is the claimant or anyone in the chain it acted for (client hops excepted: they are software, not parties), older than the claim, or not the grader the check names: a probe claim is graded by its probe, an attestation by its attester (a person may stand in for an agent attester), a measure by the owning product's measurement (a probe) or a person. Govern also refuses an agent grader in the claimant's own role, which only Govern knows. | Symbolic already refuses an agent key's own verdict; the rule has to hold everywhere or the cheapest grader wins. |
| 6 | **Two events carry them**: `com.admetos.<app>.claim.made` (`data.claim`) and `com.admetos.<app>.claim.graded` (`data.claim` as made and `data.verdict`), published by the product that owns the claim, with `subject` the claim's URN and ADR 0024 lineage (`causationid` of `claim.graded` is the `claim.made` event). Both carry the claim whole, so a reader checks the grader without calling back. They carry identifiers and numbers: the claim's statement, the check's query or probe name and baseline, the outcome and the grader; never a query's rows, a probe's input or the work itself. `claimEventProblems` checks one. | The bus already carries lineage and idempotency; a new transport would duplicate it. Keeping content out matches every other event (ADR 0015, 0020). |
| 7 | **A claim is its own kind in the shared model, `claim`, the eleventh.** Its card is `{is: "claim", title: statement, state: "open" or "graded", due?, outcome?}`, the outcome present exactly when graded, linked `about` its subject. The noun is `claim` and only `claim`: a manifest declares `{kind: "claim", is: "claim"}`, no other noun may be a claim, and publishing claim events needs the declaration. The graph indexes `claim.graded` so `admetos_related` on any record answers "what was claimed about this, and how did it turn out". | A variant of `document` would hide the one thing a reader needs, the outcome, behind a field only claim-aware readers look for; a kind of its own is drawn, filtered and counted by every reader. One fixed noun means a reader recognises a claim from its URN alone. |
| 8 | **Existing machines map onto it without changing their own rules.** Operate calibration: `met`, `missed`, `unevaluable` as is. Operate outcome checks: pass is `met`, fail is `missed`. Symbolic: `verified` is `met`, `failed` is `refuted`, `unknown` is `unevaluable`; `proposed` to `observed` are pre-claim states and publish nothing. Govern commitments: a counterparty attestation is a verdict from a `counterparty` grader. agent-starter: a proof string publishes nothing until a product attaches a real check. Podium: an overridden model decision is a `refuted` verdict on the claim of the agent that relied on it, graded by the person who overrode it. | Adoption is a mapping per product, not a rewrite. Each product keeps the state machine its users know. |
| 9 | **Govern consumes `claim.graded` and keeps a record per (agent, agent version, capability)**: counts by outcome, with the 180 day half-life Govern already uses. The record is not used in any policy decision by this ADR; using it is a later ADR. It is shown on the agent's page. | Collecting before acting lets the numbers be checked against reality before anything depends on them. |
| 10 | **People are never graded.** A claimant is an agent, always: a claim naming a person does not parse, including a person acting through an MCP client. Only agents get track records. | Operate's own rule is that nothing scores people, and a platform that could would be used to. |

## Rejected

- **A free-form "proof" field on every event.** Unchecked text is what agent-starter has; nothing can count it.
- **A check kind `none`.** It would make "a claim" mean nothing in particular, and the honest count of unverified work is the share of agent work that carries no claim at all, which needs no record.
- **A claim as a `document` card variant.** Considered as a way to avoid an eleventh kind; rejected in decision 7.
- **Grading by the model that did the work, or by "an LLM judge" by default.** A judge is allowed only as a `probe` a product owns and versions, so its failures are attributable and its changes are visible.
- **A central grader service in the platform.** The owning product knows how to measure its own records; the platform needs only the shape, the independence rule and the count.

## Consequences

- Contracts: `Claim`, `Verdict`, `ClaimCheck`, `verdictProblems`, `ClaimMadeData`, `ClaimGradedData`, `claimEventType`, `claimEventProblems`; `claim` in `UNIVERSAL_KINDS` with its card; `VerdictOutcome` in the shared model. `manifestProblems` holds the noun to the kind.
- Conformance kit 0.4.0: `claims.events-valid`, with the adapter `claimEvents`, required for a manifest that publishes claim events. A verdict whose grader is the claimant or in its chain fails; a `measure` claim without a baseline fails to parse.
- Four products publish two new event types each; Operate's and Symbolic's are mappings of state they already store. Govern gets a consumer and a table.
- The first number this produces is time to detect wrong work: today a wrong enrichment or a failed deploy is found when someone notices; with probes on a schedule it is found at `dueAt`.
- Agents will shape claims they can win. Mitigations are structural, not promised: independent graders, `refuted` weighs more than `met`, records are kept per capability so a safe capability cannot launder a risky one.

## Open risks

- Products may under-declare claims. The console shows, per app, the share of agent work carrying a claim; that share is the metric to push, not the success rate.
- A probe is code that can be wrong. Probes are versioned; a verdict names the probe version, so a bad probe's verdicts can be discounted later.

## Open question

Whether Govern's record is visible to the agent itself (it helps it learn; it also helps it game). Until decided, it is shown to people only.
