# Move a writer to two hosts

[Architecture](README.md) · [Local division](owners.md) · [Placement](ranges.md) · [Check a transfer](transfer-checks.md)

One busy writer may have enough disk for its data and no room for two more local files. Use **writer transfer v1** to divide it between two independent destinations. It keeps the same record addresses, receipts, access state and event ids. This optional Node adapter belongs on the private maintenance path. Applications, people and agents keep using their existing tools.

Start with one writer. Change [admission groups](geometry.md) first if the problem is concurrency. Use [the local split](owners.md) when all three files can commit together. A transfer needs durable files, an outage for this writer, coordination between hosts and recovery procedures. A single very hot record still has one writer.

## Try a restart

In a fresh [developer kit](kit.md), run the following on Linux with Node 22.13+ or 24. The exercise creates temporary files and interrupts only the test processes it starts.

```sh
node verify.mjs
(cd field-notes && npm ci --offline --ignore-scripts --no-audit --no-fund && npm test)
node checks/sdk-transfer-guide.mjs field-notes
node checks/sdk-transfer-crash.mjs field-notes
```

The first check compiles the examples on this page and runs both kinds of split with temporary files. In the process check, look for 19 exits, two canceled promises, two refusals while the source is unreachable, eight matching receipts and eight preserved events. Each participant has a separate process and a local SQLite file. The coordinator uses private child channels. This demonstrates restart behavior on one computer. A deployment supplies its own transport.

## Choose the boundary

| Choice | Placement | Use it when |
|---|---|---|
| Omit `cut` | Append one home bit. A side may have no records. | One prefix needs two writers and still has bits to divide. |
| Supply `cut.at.home` | Place that home and later ones on the right within this span. | Whole homes can give an acceptable balance. |
| Supply a complete `cut.at` | Include `home`, `orgId` and `subject`. That exact key starts the right side. | Distinct records at the same home need separate writers. |

An interval always needs a new cut. Check the [range proposal](ranges.md) and name both positive distinct record counts. A tombstone counts. Several installation lifetimes of the same record count once for the cut. Check row, shared row and byte ceilings separately. For a cut, writes between planning and stopping can change the counts or remove the exact pivot. If the review no longer matches, stop and reassess.

## Reserve the two files

The examples below are parts of one TypeScript module. The host invokes each function beside the file it owns. Use a dedicated SQLite connection per participant with the SDK schema, UTF-8, `journal_mode=DELETE` and `synchronous=FULL` or `EXTRA`. Use local storage with reliable sync and locking. Per-file atomicity and one authoritative instance of each file are required. Never provision a missing participant during recovery.

```ts
import type { SQLiteConnection as DB } from "@admetos/sdk/storage";
import type { RangeCut, WriterBinding } from "@admetos/sdk/owners";
import {
  activateTransfer, cancelTransfer, commitTransfer, copyTransfer,
  inspectTransfer, planTransfer, receiveTransfer,
  reserveTransferTarget, stopTransfer,
  type StoppedTransfer, type TransferExchange, type TransferPlan,
  type TransferSide,
} from "@admetos/sdk/writer-transfer";

export function reserve(empty: DB) {
  return reserveTransferTarget(empty);
}

export function prepare(
  parent: WriterBinding, left: string, right: string,
  reference: string, cut?: RangeCut,
) {
  return planTransfer(parent, {
    left, right, ...(cut ? { cut } : {}),
    review: { reference, maxRows: 300_000, maxSharedRows: 16 },
    maxBytes: 200_000_000,
  });
}
```

Reserve once on each **new, blank** file. A retry recovers the same slot while the file is still reserved. Retain each returned UUID and the one file and host it identifies in the authenticated inventory. The two UUIDs become the child writer ids. These numbers illustrate a single operator decision. Choose limits and a fresh reference from the real inventory. Count UTF-8 keys, values and queue names once at source, excluding the binding. Allow separately for duplicates, schedules, indexes, journals, backups and wire encoding.

## Connect the private transport

Authenticate the operator and both ends of each exchange. Protect confidentiality, integrity and the link from each slot to exactly one persistent file. On each destination, install the reviewed session and local slot from that trusted inventory before accepting frames. A message may only select among approved work. It may never introduce a file, change a review or grant itself authority.

```ts
type Session = TransferPlan | StoppedTransfer;

export function destination(
  db: DB, pinnedSlot: string, approved: Session,
) {
  return (request: unknown) =>
    receiveTransfer(db, pinnedSlot, approved, request);
}

export function copySome(
  db: DB, session: Session, side: TransferSide, send: TransferExchange,
) {
  return copyTransfer(db, session, side, send, {
    maxPages: 8, rowsPerPage: 512, strategy: "reuse",
  });
}
```

Implement `send(slot, request)` as a private request and response. Reject unexpected peers and slots. Bound each frame **before parsing** to 2 MiB per request and 64 KiB per reply, with independent deadlines and queue limits. Use UTF-8 JSON with unique member names. Return the decoded reply. Reject a missing answer. Resolve uncertainty by resuming the approved operation. Do not put product rows, sessions or fingerprints in public logs. There is no transport call inside a local SQL transaction.

Call `copySome` for each side. Run at most one copy loop per slot. While `complete` is false, schedule another bounded turn with the same arguments after checking the operator budget. On a lost progress reply, the next call reads the durable destination cursor. Each invocation includes a position request. A turn can remove obsolete rows without advancing the cursor. A changed window can take two exchanges. `maxPages` limits turns within a call, independent of elapsed time.

## Stop, decide and open

1. **Optional pre-copy.** Install the plan and call `copySome` with that plan while the parent still serves. The image can be stale or partial. Respect the same privacy and erasure obligations for every copy. Never publish a destination at this point.
2. **Stop all changes at this writer.** Close ingress. Stop publishers, access updates, cleanup and schedulers. Drain claims, reconcile outstanding deliveries and take a tested consistent backup of the tree. Check the complete [movable row set](owners.md) and space on all hosts. Call `pause` on the source. A successful local commit fences even cached product handles. Retain the exact returned stop including its fresh attempt UUID.
3. **Replace the approved session** on both destinations with this stop. Restart `copySome` on each side with the stop. Cover the full source even after a completed pre-copy. Comparing every key interval also removes data that disappeared before the stop.
4. **Decide once.** After both stopped passes complete, call `retire` on the source. It requests durable seals, rechecks the source under its local writer lock, retires the parent and records both the ordinary split and the private stopped image description in that commit. No subsequent cancellation is allowed.
5. **Open independently.** On each destination call `accept` with its pinned slot, the same stop and a trusted read from the original parent. Each destination checks the permanent decision and its own sealed image. A repeated activation of the same live binding preserves later writes.

```ts
export function pause(db: DB, plan: TransferPlan) {
  return stopTransfer(db, plan);
}

export function retire(db: DB, stop: StoppedTransfer, send: TransferExchange) {
  return commitTransfer(db, stop, send);
}

export function inspect(db: DB, parent: WriterBinding) {
  return inspectTransfer(db, parent);
}

export function accept(
  db: DB, localSlot: string, stop: StoppedTransfer,
  readSource: (parent: WriterBinding) => Promise<unknown>,
) {
  return activateTransfer(db, localSlot, stop, readSource);
}

export function cancel(db: DB, stop: StoppedTransfer) {
  cancelTransfer(db, stop);
}
```

Connect `readSource` to `inspect` at the authoritative parent. Both the caller and handler must bind the expected parent in the local inventory. Only an exact, permanent `committed` response can release a destination. Never infer it from a receipt, copied data, a routing update or an elapsed deadline.

**Before serving**, reconstruct the current placement and check all participating files. Reconcile membership, installation lifetimes, agent grants, outstanding erasures and event schedules on affected leaves. A move does not renew an observation. Restore admission and workers only after the checks pass. Retain the source decision for future recovery. Use `writerChange` and `recoverWriters` with the actual files or [replay an independently collected inventory](contraction.md) and confirm the current leaves at their hosts. A later join still needs the files together on one host.

## Recover after an interruption

Reopen the same local files. Let SQLite recover its journal. Inspect the original source with its previous binding. The observation belongs to that exact parent.

| Observation | Safe next step |
|---|---|
| `active` | Only the original parent may serve. Check a lost cancellation here. Isolate old reservations and confirm access state before resuming. |
| `stopped`, matching stop | Continue from destination cursors or explicitly cancel this attempt at the source. Keep destinations dormant even if one or both acknowledged a seal. A retry of the identical plan can recover the stop. |
| `committed`, matching stop | The source can never serve again. Retry activation at the approved destinations. Follow subsequent splits or joins through history if the children have themselves retired. |
| `retired` or another attempt | Resolve the independent decision or newer maintenance operation. This attempt has no authority to open a file. |
| Unreachable, inconsistent, missing or uncertain | Keep the affected service closed. Recover authoritative durable files and the authenticated inventory. Never promote a staged copy on a timer. |

A stop is cancellable only while that exact stop is current. The source serializes a racing cancellation and retirement. Read back the outcome before discarding anything. Use fresh target files and a fresh review after cancellation. Quarantine and retire unneeded copies under the product's retention rules. Deleted SQLite rows, rollback journals and backups can leave sensitive bytes on disk.

## Decide how much to copy

For five profiles, start cold. For a large source with spare pre-copy capacity, `reuse` can reduce traffic while writes are stopped. When nearly everything changes, `replace` avoids the comparison round trip. `compare` reuses a whole equal window and resends the entire destination window on a difference. All three finish with the same readback checks.

A page defaults to 512 source rows. Choose 1 through 1,024 after reviewing memory and latency. Each physical SQL fetch is at most 32 rows. Intervals can end earlier for byte limits. `scanned`, `rows` and `bytes` report cumulative progress at this destination. `sentRows`, `sentBytes`, `reusedRows`, `reusedBytes`, `trims` and `pages` count only the current successful call. The byte fields give logical row sizes. Include initial copying, comparison traffic, protocol overhead, readback and any repeated work in the operating budget.

See [the workload measurements and recovery controls](transfer-checks.md) and [wire rules](protocol.md). The two passes over the stopped source for copying, the stop and retirement scans, both seal checks and both activation checks can dominate even when every row is reused. This adapter favors an inspectable decision over uninterrupted availability.
