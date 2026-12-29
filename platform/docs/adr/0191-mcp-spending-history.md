# 0191 Check concurrent mandate debits against the primary

29 December 2026. See [the procedure](../testing/mcp-policy-service.md#verify-a-spending-history), [checker](../../packages/conformance/src/mcp-mandate-history.ts) and [reference tests](../../packages/conformance/test/mcp-mandate-history.test.ts).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D935 | Check one stable grant between two drained primary readings. | Counter resets, outside users, policy changes and simultaneous revocation need a different model. |
| D936 | Capture the invocation and completion order, each debit vector and observed outcome. | Totals cannot reveal an unjustified early refusal. Consecutive unique ticks remove clock ambiguity. |
| D937 | Require one call per debit and default neither record nor recipient cost. | A zero count is a real observation. Undetermined cardinality cannot stand in for zero. |
| D938 | Bound a capture at 65,536 operations and enforce the contracts' integer and allocation limits. | Unmetered dimensions can still exceed 32 bits. Keep counters and arithmetic in the safe integer range. |
| D939 | For fully observed outcomes use the earliest possible debits and latest possible refusals. | One maximum-spending witness works for every refusal simultaneously. |
| D940 | Keep omitted caps unbounded while still checking reported usage. | Budget limits and accounting dimensions are separate. Credits are unsupported in this version. |
| D941 | Model a lost reply as at most one optional debit. | The service could also have ignored or declined it. Neither conclusion permits a new attempt. |
| D942 | Limit exact missing-response diagnosis to 16 unknowns. | There are at most 65,536 subsets. Larger gaps block acceptance without costly analysis. |
| D943 | Count debit assignments once regardless of the number of possible orders. | Distinguish a unique reconstruction from multiple explanations without suggesting which call to retry. |
| D944 | Index the incompatible combinations by started unknowns and remaining calls. | A binary search and a suffix maximum test both cardinality thresholds without scanning a large capture for each subset. |
| D945 | Hold every incomplete history even if exactly one assignment survives. | Accounting consistency does not establish product delivery or the authority to replay. |
| D946 | Have the CLI verify exact canonical bytes against an independently held SHA-256 digest. | A file and digest supplied together by the same untrusted party do not establish provenance. |
| D947 | Limit the command to local regular files up to 8 MiB and emit aggregate results only. | Avoid network reads and disclosure of arguments, subjects, balances or service replies. |
| D948 | Exercise a fresh mixed-cost grant in the service test. | Eighteen requests in three groups check the call ceiling as well as record and recipient limits, without assuming the interleaving. |
| D949 | Compare with exhaustive serial replay and an independent projection of visible replies. | The finite grid catches implementation differences. It cannot certify the owner's database or every possible deployment. |

## Why the check is exact

Let `u` be the starting usage vector and `B` the three limits, with infinity in every unlimited dimension. Each applied call adds `(1, records, recipients)` componentwise. All entries are nonnegative. A debit is allowed exactly when the resulting usage is at most `B` in every dimension. A refusal must exceed at least one limit.

Fix a candidate set of debits. The final usage must equal `u` plus the sum of exactly those debits and must be within budget. Every partial sum is then within budget. Put all debits at their invocation ticks and all refusals at their completion ticks. For any refusal this includes every debit that could possibly precede it, since no call can take effect before its invocation. If the refusal would fit there, it would also fit in every legal order. Otherwise it is justified. Those chosen instants all lie inside the observed intervals and respect every nonoverlap. The same construction witnesses all answers. Two passes over a density-checked tick array require linear time and space.

For missing replies, choose a subset to include. Each other missing request can be omitted. At a refusal, subtract its cost and known prior debits from the initial headroom. If any coordinate is negative, the refusal is already justified. Otherwise the partial sum of selected missing debits must exceed at least one of those three thresholds. Group refusals by the number of missing requests started so far. Within each group, bucket by the maximum missing call count that still fits. For a selected prefix with `k` debits, consider only buckets with thresholds at least `k`. In each, sort the record thresholds and store the running maximum recipient threshold from the right. A contradiction exists exactly when the suffix starting at the first sufficiently large record threshold contains a sufficiently large recipient threshold.

For `n` observations and `m` missing replies, indexing and search take at most `O(n log(n + 1) + 2^m (m + 1) log(n + 1))` time and `O(n + m)` space. Pruning by the exact remaining debit count or a surpassed closing total cannot discard a possible solution. This argument relies on constant limits, complete observations except for explicitly marked gaps, known costs and monotone counters with no external spending.
