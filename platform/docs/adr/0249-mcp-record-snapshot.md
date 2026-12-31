# 0249 Check a record at the release snapshot

31 December 2026. Extends [0248](0248-mcp-postgres-starter.md) and [0226](0226-mcp-ticket-snapshot.md). A service can authorize the right caller, consume a ticket once and still release a record under a superseded grant.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1856 | Fix one valid request, a shared ticket key and two independent replicas. | This isolates contention after signature, audience, exact input, tenant and tool checks. Those checks require separate tests. |
| D1857 | Record the authority revision at admission. | An active link can be withdrawn and restored between statements. An equality check on the visible assignment alone cannot distinguish that history. |
| D1858 | Permit one transaction to replace the assignment or two transactions to remove and later restore it. | Both histories occur on a primary. Each must invalidate earlier admissions. |
| D1859 | Represent an independent product closure. | Ownership and visibility can change without an assignment edit. Projects that also need to reject temporary changes must version all such sources. |
| D1860 | Separate committed insertion from successful acknowledgement. | After a connection failure the ticket may have been spent. Withholding loses one read but preserves the one-use ceiling. |
| D1861 | Make projection the last authorization snapshot. | The record, current access and revision come from one statement. A subsequent withdrawal cannot recall a completed response. |
| D1862 | Test each of the four safeguards independently. | A weakened configuration must break the named invariant. A tooling failure cannot satisfy this test. |
| D1863 | Require reachable cases for the unchanged model. | Always denying would pass safety checks. A race with a winner, loss, intervening replacement, current closure and a fresh admission must each be possible. |

## Argument and limits

At admission, store the exact record tuple and revision. A committed primary insert belongs to at most one attempt. Only its successful acknowledgement can authorize projection. Let `rA` denote the admission revision and `rP` the revision at projection. A visible result requires a receipt, a currently eligible assignment, a current product record and `rA = rP`. Every intervening assignment change strictly advances the revision, including two changes committed together. Under those assumptions an interrupted admission cannot satisfy the last condition, even when every other field matches.

An independent product check in the final statement handles a closure still in force. A product rule that can be removed and restored invisibly requires its own monotone revision in the same transaction if such interruptions must also invalidate admission. The starter does not infer history from current data.

The model fixes one primary with durable uniqueness, fresh snapshots, one grant lineage, a single replacement and an irreversible product closure. It excludes arbitrary failures, retries by new principals, failover, caches, expiry, key rotation, host behavior, lost acknowledged rows and eventual progress. A service using a lagging replica or a writer that can erase a live claim violates the assumptions.

## Verification and response

See the [model and controls](../../specs/tla/README.md#mcprecord), [evidence](../testing/mcp-evidence.md#record-snapshot-safety) and [PostgreSQL test](../../packages/conformance/test/mcp-postgres-read.test.ts). If an invariant fails or a required trace disappears, pause the affected rollout. Compare the changed check to the SQL statement and both service implementations before changing the model. Preserve grants and the ticket ledger through rollback.
