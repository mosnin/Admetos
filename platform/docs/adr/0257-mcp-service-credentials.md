# 0257 Isolate concurrent gateway credential refresh

31 December 2026. Extends [the policy receiver](0256-mcp-policy-receiver.md).

A decision and an approval can need the same service grant at the same time. The decision has a shorter deadline. Passing its cancellation signal to the issuer would also interrupt the approval. Issuing a grant per caller would move that burst directly to Accounts.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1955 | Share at most one current refresh per credential instance. Keep policy answers independent. | The same deployed client, issuer and audience share work without merging different decisions. Replicas have independent caches. |
| D1956 | Use an independent cancellation signal for Accounts and one removable listener per waiting caller. | Only the departing caller loses its place. Retained state is linear in the number of live waiters. |
| D1957 | Register the first waiter before starting the issuer request. | Synchronous cancellation or reentry cannot leave the initiating caller unregistered. |
| D1958 | Cancel on last departure, explicit invalidation or a three-second refresh deadline. | A stalled issuer cannot hold the shared slot indefinitely. Each caller also retains its own deadline. |
| D1959 | Keep the initiating Worker event alive until settlement with `waitUntil`. | Other requests can still depend on that event's I/O. Release the lifetime extension even if the fetch ignores cancellation. |
| D1960 | Accept a completion only for the exact current refresh object. | A late network reply from a retired request cannot populate the cache or clear its successor. |
| D1961 | Check the status, token type, bounded credential, lifetime and returned scope. Reject duplicate fields or an accompanying error. | A malformed grant fails before it reaches Govern. The receiver remains responsible for verifying the signed token. |
| D1962 | Measure expiry from the start of the exchange, preserve the 30-second refresh margin and avoid reuse after clock rollback. | This trades some usable lifetime for a conservative bound independent of response latency. |
| D1963 | Evict only the bearer that received a 401 or 403. Never replay the operation. | A late refusal cannot evict a different, newer credential. Future requests can refresh without duplicating a debit, hold or report. |
| D1964 | Retain a closed set of OAuth refusal codes internally and discard unused response bodies. | Raw transport and issuer messages may contain sensitive details. No error body is needed to decide whether a grant can be used. |

## Concurrency argument

A waiter belongs to exactly one current batch. Registration, removal and retirement have no asynchronous gap. Each cancellation first removes its own waiter. When that makes the set empty, retirement clears the current reference before aborting I/O. Completion only operates on the batch that still owns that reference. Its remaining waiters settle once, and resources are released on either path. A retired fetch can still consume network capacity until its transport stops it.

In the absence of retries, the number of grants started for any overlap of callers joining the same batch is one. Work to finish a batch with `w` waiters is `O(w)` and reusable credential storage is constant. There is no global consensus over caches, and revocation remains a service responsibility. See [lifecycle checks](../testing/mcp-evidence.md#policy-receiver-and-credential-lifecycle).
