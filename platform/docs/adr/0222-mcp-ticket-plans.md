# 0222 Ticketed read plans

29 December 2026. Accepted for the TypeScript client and its hosted OAuth session.

A host could already inspect one ticket budget and require a complete debit on one read group. The larger planner accepted a guarded read list but did not carry this debit condition. Users need to see exactly where a group can stop and which earlier groups could already have spent tickets.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1449 | Add `prepareTicketList` as a separate inspection method. | A caller can detect missing support. Existing `prepareReadList` callers keep the original guarded contract. |
| D1450 | Parse the entire list and require the independently selected principal before the first check. | Invalid inputs cannot trigger a partial inspection or an OAuth renewal. OAuth accepts only personal lists. |
| D1451 | Require 2–12 distinct reads for this planner. | Groups start at two. Current one-per-tool grants support twelve. Use individual checks for a singleton. |
| D1452 | Keep the existing optimal partition of at most six names per check. Replace the guard option with `includeReadBudget`. | Version 3 carries both guards and the projected balance. The report records the actual queries. |
| D1453 | Inspect sequentially. Stop on missing visibility, changed scope, malformed data, mismatched caller, duplicated guard, missing balance or insufficient tickets. | A prefix cannot become a runnable plan. A later inspection may see a different instant. |
| D1454 | Refuse a shared counter requiring multiple inspections. | Capped partial counts cannot identify the remaining total even on an idle issuer. Shorter explicit proposals can be checked in full. |
| D1455 | Permit multiple fitting per-tool observations with distinct names. | Each selected name has a distinct slot. Issuance still checks every input, slot and current authority. |
| D1456 | Reject a change of mode and reject ordinary unlimited credentials. | A host requiring a conditional debit must not silently run on a broader grant. |
| D1457 | Bind every preview to the original complete immutable report on the same connection. | A copy, another session or a stopped report cannot authorize local dispatch. A raw client must keep the intended credential. |
| D1458 | Derive `requireAllTickets: true` from the ticket report. An explicit true option also rejects an ordinary report. | The private preview and every group carry the requirement, even when the host omits the option. The wire digest includes the flag. |
| D1459 | Restrict `selectPreparedReads` to ordinary reports. | Manual selection could drop the condition. Use the planner or independently review one group. |
| D1460 | Reuse the scheduling frontier, wave ceilings, cancellation and receipt checks. | The host can trade requests for latency within declared limits. Parallel work increases exposure to partial completion. |
| D1461 | Consume each plan before sending. Settle all started siblings and stop on a refusal, an ambiguous result or a failed member. | Issuance is atomic per group. Delivery and several groups remain separate. Reconciliation replaces automatic retries. |
| D1462 | Retain the OAuth consent ledger across session refresh and further sign-ins on the same client. | Another session can spend a slot before dispatch. The session boundary for local previews is narrower than the scope of the balance. |
| D1463 | Test the budget cases, actual issuer, both gateway replicas and disposable record Workers separately. | A combinatorial result cannot establish product delivery, deployment status or production latency. |

## Bounds

For a shared balance `b` and inspection width `w` the projection is `min(b,w)`. Let `n` exceed six. For any sequence of checks of width at most six, balances six and `n` give the same projection on every check. Only the second balance suffices for `n` reads. No decision based solely on those counts can safely accept all sufficient shared balances. A complete inspection of at most six resolves the ambiguity for that request.

For one ticket per name, disjoint groups partition the selected set. At a fixed instant the intersection between the selected set and the spent set is empty exactly when each group intersection is empty. The implementation checks the groups at distinct instants. This establishes an observation per group. Concurrent spending, revoked access, changed inputs and product decisions can still stop delivery.

For `n` inspected names and `q` scheduled groups a successful plan uses `ceil(n/6) + q` host calls after capability discovery. The first term is minimal under the current six-name wire bound. Groups contain at most three reads, so `q ≥ ceil(n/3)`. With twelve independent reads, four permitted mixed triples and two concurrent groups the bounds are attained in six calls, including two checks. Token renewal, transport retries outside the SDK and internal exchanges have separate costs.

[Host example](../../packages/sdk/README.md#review-a-ticketed-plan) · [Operator guide](../specs/mcp-permissions.md#review-several-ticketed-groups) · [Evidence](../testing/mcp-evidence.md#ticketed-read-plans)
