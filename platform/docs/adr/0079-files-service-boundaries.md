# 0079 Files service boundaries and recovery

Accepted on 2026-12-31. Extends [0053](0053-admetos-drive.md) and [0073](0073-a-files-room.md). Applies to the Files service in `apps/drive`, including the scheduled entry point.

## Context

A save crosses three systems. D1 can atomically change the file, the quota ledger and the event outbox. R2 can finish a write after the caller times out. A scanner can return after a different worker has taken over the same transfer. An update that looks correct in a single request can consequently publish the wrong version, reclaim live bytes or leave a reservation behind.

The former [Drive module](../../apps/drive/src/drive.ts) had 5,113 lines. Its runtime import cycle included 21 modules. Even a small access change could require loading preview, sharing and maintenance code. Supporting two role projections, signed links and linked products made that coupling especially costly. We need to know who may authorize a read, which request owns publication and what evidence survives a crash.

## Decision

Keep one Files Worker, one D1 database per deployment and one private R2 binding. Keep the existing Web panel, `DriveStore` binding, product SDK, MCP names, routes and identifiers. Separate the following responsibilities within the Worker.

| Owner | Decision | Consequence |
| --- | --- | --- |
| [Entry points](../../apps/drive/src/index.ts) | Construct ports for each invocation. Verify callers at the appropriate transport. | HTTP, service bindings and scheduled work can exercise the same operations with different credentials. |
| [Core](../../apps/drive/src/core/) | Own the service context, port types, identity, row shapes and journal statements. | Tests can substitute storage, the clock and inspection without starting a Worker. Core cannot import a feature. |
| [Access](../../apps/drive/src/access/) | Resolve current authority separately from delivery restrictions. Carry a member or explicit recipient as the audience. | A link issuer can be recorded in the audit trail without donating a session exception to the recipient. An archive keeper has explicit rights outside the active team hierarchy. |
| [Uploads](../../apps/drive/src/uploads/) | Enter publication through inspected completion. Require the current claim in the transaction that changes state. | A stale inspection cannot publish, block, hold or cancel the newer attempt. A successful response and the outbox use the version selected by that transaction. |
| [Storage](../../apps/drive/src/storage/) and [jobs](../../apps/drive/src/jobs/) | Write durable intent before relying on asynchronous cleanup. Limit fresh work and retries separately. | A provider outage can delay physical cleanup. Logical ownership and quota remain in D1. The next scheduler can resume interrupted work. |

The compatibility module is an explicit list of exports for existing consumers. Production modules import the owner directly. The [dependency tests](../../apps/drive/test/architecture.test.ts) check the local graph including type-only references and literal dynamic imports. They also guard the callers allowed to reach publication and raw delivery rules.

## Consistency model

- Each mutation has a D1 decision point. Use a conditional statement or a guard in the same batch as all dependent metadata, audit and event writes. An earlier permission check improves the error message. It cannot settle a concurrent write.
- For a multipart start, D1 records a provisional R2 handle. A reservation and recovery compete for that one record. A lost D1 reply is ambiguous. Check the exact generated ticket before inferring failure.
- Publication verifies the ordered part receipts, stored size, inspection result, source proofs and current destination. The resulting file snapshot goes back to that invocation. A later explicit lookup can return a newer version.
- Deletion is at least once. Never reuse the key of a superseded single-part attempt. A receipt for a deleted object cannot acknowledge a newer request for the same key. Search, previews and physical reclamation can lag a committed write.
- An R2 handle can exist before the first D1 statement. A bucket lifecycle rule for incomplete uploads covers that interval. Recovery also depends on the scheduler, private inspection services and access to both stores.

### What the checks establish

The [publication model](../../specs/tla/README.md#files-publication) checks the ordering of claims, callbacks, publication and cancellation. The [reclamation model](../../specs/tla/README.md#files-reclamation) records a necessary timing assumption. Cancellation and replacement try an eager delete. An unconfirmed single-part PUT keeps a second pass on the schedule for one ticket lifetime. The first response cannot acknowledge the later pass. If a provider applies the write after both deletes and the original Worker is gone, use [inventory reconciliation](../runbooks/files-recovery.md#reconcile-the-private-bucket). No later version reuses that key.

Run the [bounded models and their controls](../testing/files.md#check-transfer-interleavings) when changing either protocol. Pair them with the transaction tests. Ordering checks alone cannot validate D1 statements, cloud bindings or actual provider delays.

## Alternatives considered

| Option | Trade-off |
| --- | --- |
| Split the Worker into independently deployed services | Adds a network boundary to authority decisions and complicates atomic quota, audit and publication writes. Revisit if the work needs separate data ownership or independent scaling. |
| Expose a generic repository for all D1 reads and writes | Hides query-specific transaction guards and D1 limits. Small statement builders keep the transaction visible where its invariant is established. |
| Send all cleanup inline or solely through `waitUntil` | A lost Worker invocation loses unfinished work. Persisting intent adds D1 writes and makes recovery observable. |
| Trust the last callback to finish | A delayed scanner or part writer could supersede the current owner. Conditional writes, unique object keys and a metadata probe add work per save and make retries safe. |

## Release and evolution

Apply [0090](../../apps/drive/migrations/0090_cleanup_retry.sql), [0091](../../apps/drive/migrations/0091_multipart_cleanup.sql) and [0092](../../apps/drive/migrations/0092_recovery_age.sql) in order before this Worker. Keep a compatible scheduler through rollback. See the [release instructions](../runbooks/files.md#updating-storage-and-search) and [operational signals](../runbooks/files-recovery.md#investigate-a-cleanup-backlog).

Use the [service map](../design/files.md) to locate an operation, the [transfer protocol](../design/files-uploads.md) to reason about races, and the [focused tests](../testing/files.md#service-boundaries-and-recovery) to reproduce failures. Revisit the decision if D1 can no longer hold the consistency boundary or if queue lag exceeds the recovery window after tuning the scheduled work.
