# 0161 Persistent group charges and exact refill

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D502 | Keep one object per workspace and one per unauthenticated address bucket. | All gateway replicas share the authorization point. A very busy workspace can serialize there. |
| D503 | Keep the existing SQLite-backed `RateLimitCounter` class and namespace. | Eviction no longer restores full balances. The first upgrade cannot recover old process memory. |
| D504 | Charge one to eight units under all limits in one synchronous transaction. | There is one read and at most one multirow upsert. A denied principal cannot drain the organization balance with rejected groups. |
| D505 | Represent the theoretical arrival by an integer deadline and a fractional credit. | Exact refill works at large epoch values and arbitrary integer caps. A cap change can round an outstanding arrival later by less than one tick. |
| D506 | Persist only a digest per limit plus its deadline, credit and rate. | Address objects use a constant key. Principal digests are pseudonymous, still subject to data governance. |
| D507 | Clean up fully refilled rows through bounded indexed alarm passes. | Delays affect retention and cost. Admission recomputes live debt without waiting for cleanup. |
| D508 | Use a distinct versioned wire request and require the same unit count in the response. | A new client fails closed on an old counter. The new counter can also charge old single-unit clients against the same rows. |
| D509 | Bound the SDK deadline through reading the counter response. | The counter may have committed before a timeout. Enterprise fails closed and performs no automatic second charge. |
| D510 | Compare integer accounting to an arbitrary-precision reference and exercise real SQLite, failure, restart and replica contention. | These are separate claims. The emulator cannot establish hosted throughput or storage latency. |
| D511 | Keep SDK weighted support opt-in and preserve the ordinary single-unit wire for other services. | The MCP gateway can adopt its persistent counter independently. Other applications retain their own rate-limit behavior. |

See the [admission rule](../specs/mcp-gateway.md#rate-limits), [deployment procedure](../runbooks/mcp.md#rate-counter-rollout) and [evidence](../testing/mcp-evidence.md#persistent-quota).
