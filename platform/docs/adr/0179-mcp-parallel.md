# 0179 Choose a concurrency limit for a reviewed plan

Branch decision, 29 December 2026. Keep one group at a time by default. A trusted host can explicitly raise the limit to two or three and set a cap on simultaneous reads. Compare [paired observations](../testing/mcp-evidence.md#read-wave-timings), [scheduling costs](0178-mcp-joint.md) and [cancellation behavior](0177-mcp-run.md#invariants).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D749 | Hold the six reads and three same-product pairs fixed within each comparison. | Changing membership changes listing costs. This experiment isolates the cost of overlap on these products. |
| D750 | Reuse a successful read-list check and build a new one-use preview for each measured run. | Include host planning and dispatch in latency. Keep initial setup and human deliberation out. |
| D751 | Test all six treatment orders, two kinds of principal, six workspaces and three processes. | Repeated requests share warm state and machine resources. No claim of independent draws or global latency follows. |
| D752 | Require unique receipts, the intended records, identical member data and label sources, exact policy requests, clean health counters and signed grant counts. | A fast denial, omitted record or weakened policy path is never a successful sample. Fresh timestamps and IDs may differ. |
| D753 | Report matched wins and nearest-rank quantiles separately. Retain integer measurements only. | A faster median can hide a slower tail. The sample maximum has little predictive value beyond this fixture. |
| D754 | Examine median, sum and worst time by process, caller and request order. | A future caller cannot select a favorable process or order. No one choice won all measured scenarios on any of these criteria. |
| D755 | Keep serial grouping as the default. Recommend local measurement before opting into overlapping requests. | More work can become irreversible at the issuer or product before the first refusal arrives. Group count alone cannot predict benefit. |
| D756 | Enforce correctness in CI and make performance comparisons reproducible without a wall-clock gate. | Host contention and service geography can change rankings. A controlled deployment needs its own acceptance thresholds. |
