# 0227 Evaluating the ticket inspection

29 December 2026. Accepted for [measurement and release decisions](../testing/mcp-evidence.md#one-ticket-decision). Applies to [the plan protocol](0226-mcp-ticket-snapshot.md).

A cheap inspection is useful only if a host knows exactly what it measured. It might save a network round trip while adding issuer queries. It can return a positive result immediately before another caller spends a ticket. These need different tests.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1539 | Compare two capped checks to one plan for the same named reads and connection. | Both can inspect per-tool tickets for those reads. A shared pool over six has no equivalent two-check baseline. |
| D1540 | Measure issuer calls, SQL prepares, product listings and application bytes separately from latency. | A shorter request sequence could still increase service work or payload size. No billing estimate follows. |
| D1541 | Keep the disjoint two-product case as a named workload. Test other partitions independently. | It exercises the combined path and avoids attributing a product fan-out change to ledger inspection. |
| D1542 | Rotate workspaces, roles and seven- or twelve-name selections. Alternate which method runs first. | Warmup and order effects can favor either implementation. Each comparison needs the same limits and live policy. |
| D1543 | Preserve three complete workerd runs with six measured pairs per workspace and condition. | Validate identity, order, count and units before aggregation. Remove warmup from the recorded observations. |
| D1544 | Record the median of paired differences and count positive workspace medians. Report marginal tails separately. | Subtracting independent percentiles does not give a paired saving. Within-workspace calls can share a cache, ledger and timing noise. |
| D1545 | Treat observed order and process as unknown deployment conditions when comparing methods. | A single faster median does not certify uniform improvement. Surface reversals. |
| D1546 | Keep operational rollout conditional on workload evidence and reconciled failures. | An issuer speedup cannot establish a service-level objective, a bound on database lag or safe concurrency in another region. |
| D1547 | Model two competitors with overlapping groups, withdrawal and missing replies. | An inspection and a later spend are distinct events. Restrict conclusions to the specified [transition system](../../specs/tla/McpTickets.tla). |
| D1548 | Disable each safety guard separately and require the expected invariant violation. Demand witnesses for valid edge cases too. | A model that forbids useful success or failure paths can pass safety tests vacuously. |
| D1549 | Independently enumerate reachable states, edges and indistinguishable observations in the private replay. | Check the small model by a second representation and make uncertainty explicit to operators. Both share assumptions. |
| D1550 | Treat issuer commitment, product redemption and payload delivery separately. | A receipt can establish spend. A host still needs a new human decision before retrying an uncertain operation. |

## Recheck

Repeat the [ticket benchmarks](../testing/mcp-evidence.md#ticket-inspection-latency) in an idle environment. Retain failed trials and the reason for any exclusion alongside candidate reports. Start a new comparison series after a code or workload change. Run the model, guard controls, storage races and product tests when expanding an issuance boundary. A timing regression can stop a rollout even when the proof holds.
