# 0246 Compare saved permissions without encoding both records

31 December 2026. Follow-up to [0119](0119-mcp-permission-comparison.md). The same comparison runs when a person previews a change, verifies a receipt or compares two offline settings. A pause can conceal changes that would become effective when the workspace resumes.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1829 | Require validated boundaries for the same target and retain the two directions of comparison. | The size of a set cannot detect a swap. The result describes a potential change and conveys no authorization. |
| D1830 | Compare the settings beneath a safety restriction only when either record has such a restriction. | The common path avoids copying two objects. Pauses, required previews, approval levels, input limits and agent credential limits still carry a separate report. |
| D1831 | Use structural equality on those validated settings. | Arrays retain order. Object fields ignore order and missing optional fields compare equal to explicit `undefined`. Strict schemas bound depth and exclude non-JSON objects. Serialization and signing retain their existing canonical representation. |
| D1832 | Skip the two underlying subset checks only when the underlying records are identical. | Identical validated choices have equal ceilings in both directions. A visible equality during a pause says nothing about the stored choices. |
| D1833 | Exploit distinct names and client identifiers. | A larger selection cannot fit a smaller one. A common prefix proves coverage for that prefix. For a mismatch check membership against the entire original list. |
| D1834 | Use direct membership for lists of up to eight names and a temporary set on the long path. | The constant bounds small comparisons. A per-call index avoids a quadratic scan without retaining tenant policy in a process cache. |
| D1835 | Separate correctness from timing. | Keep all 520,000 ordered comparisons under a dedicated test deadline. Report elapsed time from a separate compiled harness. A busy runner must never reduce the checked domain. |

## Invariants

For lists `A` and `B` that each contain distinct strings, every member of `B` belongs to `A` exactly when each prefix match belongs and the remaining strings belong. Each skipped prefix entry occurs at the same index in `A`. If `|B| > |A|`, at least one member cannot belong. No ordering assumption applies beyond the tested prefix.

A checked record contains dense arrays, known fields and finite primitive values. Structural equality compares primitive values directly. For an array it compares length and each index. For a record it compares each field and rejects any additional defined field on the other side. Induction over these bounded shapes gives equality under the existing omission and ordering rules. Adding another kind of value requires rechecking that correspondence.

Structural equality takes linear time in the inspected representation, including string comparisons. Name inclusion takes expected linear time in the two lists and uses at most one temporary set for that comparison. The eight-name cutoff is a tuning choice. No guarantee about adversarial hash-table behavior or end-to-end network latency follows.

## Verification

Run the [comparison tests](../../packages/contracts/test/mcp-comparison.test.ts) and the [compiled benchmark](../../packages/contracts/bench/mcp-comparison.mjs). The [measurement guide](../testing/mcp-evidence.md#permission-review-cost) separates this local cost from authorization, signing, storage and rendering. To revert, restore the two contract implementations together and rerun receipt, permissions and offline client checks. No stored data migration is required.
