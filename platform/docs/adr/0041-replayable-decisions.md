# 0041 Replayable decisions

Status: accepted (2026-12-08). Builds on ADR 0025 (the decision point) and ADR 0040 (mandates and taint, which a decision now depends on).

## Context

A Govern decision depends on more than the request: the floor's Cedar text, the org's policies at that moment, the tool's pinned declaration, the mandate's state and budget, the taint label and the time. Policies are edited, mandates are used up, floors change between releases. A signed receipt says what was decided, but nobody could check later that the decision followed from its inputs, or find out which input made the difference.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **Every decision stores a basis**: `{v: 1, floor, policies, org, declaration, mandate?, at}`, where each of `floor`, `policies`, `org`, `declaration` and `mandate` is `sha256:` of the canonical JSON of the text it names, and `at` is the decision time. The basis is on the receipt. | Hashes on a signed receipt make the inputs tamper-evident without putting policy text on every receipt. |
| 2 | **Texts are content-addressed and append-only** (`admetos_policy_texts`, keyed by hash and kind, never updated or deleted). Policies are stored without their counters (`agentsAffected`, `triggeredCount`, `updatedAt`), and in a fixed order, so the same policies are the same text. The mandate text is its state at decision time, budget used included. | A counter that changes on every call would make every decision a new text, and an order that varies would make the same policies hash differently. |
| 3 | **`replay(decisionId)`** loads the recorded request and basis, checks every hash against its text, and decides again with the recorded floor text, at the recorded time. It answers `identical` (verdict, reasons and obligations the same), the recorded and the replayed outcome, and whether the mandate applied. A decision recorded before this ADR, or whose texts are missing or do not match, answers `replayable: false` with the reason. Govern serves it at `GET /api/v1/decisions/<id>/replay`, scoped to the workspace. | Replay is how a disputed decision is explained, and how a floor change is tested against real history. |
| 4 | **Replaying never changes anything.** No budget is consumed, nothing is recorded, no event is published. | A check must not move what it checks. |
| 5 | **Replay is deterministic by test.** A property test (seed 20261208, 200 generated decisions over taint, mandates in every state, policies and declarations) records each decision and asserts replay is identical. | The property is the point of the feature; one example proves little. |

## Rejected

- **Storing the full texts on each decision.** The same policies would be copied onto every call.
- **Replaying against current texts.** That answers a different question (what would happen now) and is what a policy simulator is for.

## Consequences

- Govern: `decisionBasis`, `replayDecision`, columns `request`, `basis` and `mandate_id` on `admetos_policy_decisions`, and the `admetos_policy_texts` table.
- Receipts carry `basis` (and `mandateId` when one applied); verifiers that ignore unknown fields are unaffected.
