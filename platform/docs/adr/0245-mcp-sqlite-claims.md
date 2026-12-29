# 0245 Bound simultaneous SQLite ticket claims

29 December 2026. The [Python SQLite adapter](../../integrations/mcp/python/src/admetos_mcp/redemptions.py) can serve ASGI replicas sharing one durable local file. The [PostgreSQL adapter](0244-mcp-postgres-python.md) has its own pool and concurrency model.

## Problem

Under contention, opening many independent SQLite writers consumed executor threads and occasionally exhausted the one-second busy window. The service correctly withheld those records, but lost useful work. In a diagnostic run, 10 of 1,165 distinct requests hit a lock timeout. SQLite serializes writes to this file. The adapter can share the cost of committing simultaneous insertions.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1816 | Scope one queue to an event loop and resolved primary file. | Independently constructed handles on that loop can cooperate. Never move futures between loops or mix databases. |
| D1817 | Retain no idle connection or durable state in the queue. | Weak registry entries disappear with the last active handle or callback. A restart can recover from the existing table. |
| D1818 | Start on the next loop turn without a timer. | Several ready requests can submit together without waiting for an artificial batch window. |
| D1819 | Keep individual claims on the autocommit path. | The single statement completes on exhaustion. A separate explicit transaction added cost in a preliminary run. |
| D1820 | Limit each transaction to 32 ready claims in FIFO order. | Bound lock holding and the number affected by an abort. This is an engineering choice for the tested bursts. |
| D1821 | Limit pending and active entries together to 512. | The local queue fits at most 16 full groups at once. Reject overload before work starts. Global quotas and tenant fairness still belong upstream. |
| D1822 | Run only fixed SQL, fingerprints and expiry values on the worker. | User records, arguments and credentials stay out of the queue. The worker cannot publish an ASGI response. |
| D1823 | Use one conditional insert per item. Require completion of the entire commit and exactly one position per item. | The first eligible duplicate can win. An aggregate insertion count cannot identify the winner. |
| D1824 | Drop cancelled entries before submission. Let submitted work finish independently. | A lost acknowledgement or cancellation may spend a ticket. Never retry automatically or interrupt another caller's transaction. |
| D1825 | Check time at entry, before dispatch, at the primary and after delivery back to the loop. | Database or executor queues can exceed the remaining lifetime. The product repeats its own liveness check before execution. |
| D1826 | On rollback or uncertain commit, return no positive decisions from that group. | The next group may proceed. An application cannot depend on exactly one successful response. |
| D1827 | Keep the primary's unique key, expiry check and cleanup trigger unchanged. | Independent loops, processes and runtimes can still race. Correctness must not depend on a shared Python object. |
| D1828 | Test live files, a bounded model and paired timing trials separately. | The model explores interleavings. Executable tests cover SQLite and cancellation. Timing depends on the storage stack and is never an approval gate. |

## Bounds and verification

With `N` valid simultaneous submissions admitted before the first dispatch, no cancellations or expiry and a maximum transaction width `B`, every implementation respecting that width needs at least `ceil(N / B)` write groups. The queue fills every group except possibly the last, so it meets that bound. Widely separated arrivals can require `N` groups. A group with no new eligible ticket may have no durable row change. The bound says nothing about minimum latency or the best choice of `B`.

The [state model](../../specs/tla/README.md#mcpwriter) assumes serialized durable commits and one outcome per new fingerprint before expiry. It does not model operating-system scheduling or storage recovery. [Test evidence](../testing/mcp-evidence.md#sqlite-writer-queue) includes the independent search, the observations used by the performance report and the rollout boundary.

## Operations

Watch per-product statement duration, queue pressure and refusals in aggregate. Avoid recording ticket ids and inputs. Keep work bounded at ingress. The [service guide](../../integrations/mcp/python/README.md#handle-sqlite-bursts) covers rollout and the [recovery procedure](../runbooks/mcp.md#single-use-read-rollout) applies after a primary failure. No schema change or reload of the ledger is needed. A deployment needing multiple writable hosts should use the PostgreSQL adapter with a shared durable primary.
