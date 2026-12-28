# 0176 Minimize waves for independent groups under two caps

Branch decision, 28 December 2026. Extends [0165](0165-mcp-group-plans.md) for one **fixed** partition. Scheduling assumes all groups are independently authorized, small, freely reorderable and unrelated by data dependencies.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D711 | Take only the number of reads in each group. Accept pairs and triples totaling at most 64. | Neither arguments, products, identities nor bearer values are needed. The scheduling proof depends on two possible widths. |
| D712 | Limit concurrent groups to 1–3 and concurrent reads to 2–9. Default to one group. | Group admission can schedule three reads at once. Explicit configuration is needed for more. |
| D713 | Preserve all group memberships. Return no solution when an existing group cannot fit. | Splitting a group changes what was reviewed and when receipts must exist. |
| D714 | First minimize the number of waves, then peak simultaneous reads, then peak simultaneous groups. | Host round trips have cost. At equal depth avoid unnecessary concurrent exposure. This optimizes discrete counts with no assumptions about timing. |
| D715 | Balance the number of groups in each wave. Within those counts fill available triple slots from the end. | Balanced counts maximize capacity. Earlier waves do less work when there is slack. |
| D716 | Use index references to original groups, preserving serial order and stable order within each width. | Keep review and receipt correlation deterministic. Show the final ordering before starting work. |
| D717 | Reject malformed caps, accessor options and sparse groups. | Ignoring a typo could inadvertently relax a resource limit. |
| D718 | Keep local concurrency ceilings separate from issuer budgets, product grants and gateway quotas. | The caller is still subject to every live decision. Parallel independent requests can have different outcomes. |
| D719 | Verify every feasible width distribution against a shortest-path solver. Include impossible inputs and different permutations. | A total volume bound alone misses some constraints. This is an exhaustive result for these counts and widths. |

## Proof

Let `n` be the number of groups, `t` the number of triples and `N = 2n + t`. Fix a candidate number `w` of nonempty waves, maximum `K` groups per wave and peak `B` reads. A wave containing `s` groups can have any whole number of triples between zero and

`F(s) = min(s, B − 2s)`

when `1 ≤ s ≤ min(K, floor(B/2))`. The slopes of this piecewise linear function decrease. Moving one group from a larger wave to a smaller one when their counts differ by at least two cannot decrease the sum of their capacities. Repetition terminates in balanced counts. Consequently, with `q = floor(n/w)` and `r = n mod w`, a schedule exists exactly when the balanced sizes obey the two caps and

`t ≤ (w − r) F(q) + r F(q + 1)`.

The term multiplied by zero is ignored. Necessity follows by balancing. For sufficiency distribute triples greedily into these bounded integer slots, using pairs elsewhere. Every required count up to the sum is attainable because each interval starts at zero. Balanced counts also attain the lower bound `ceil(n/w)` on simultaneous groups.

The [implementation](../../packages/contracts/src/mcp-read-schedule.ts) starts at `max(ceil(n/K), ceil(N/Bmax))` and checks increasing `w`. At each height it checks increasing `B` up to the read cap. The first feasible choice attains all three objectives. There are at most eight read caps per height and at most three group indexes per wave. Runtime and output space are linear in the number of groups. A serial solution exists whenever every original group fits.

This proof covers the selected groups. It does not assert an optimum over partitions that change the products, mix, number of requests or admission unit. Simultaneous reads here count logical members of a wave. Their timing, product fanout, application retries and post-cancellation effects have separate limits.
