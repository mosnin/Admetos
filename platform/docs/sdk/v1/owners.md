# Split a physical record owner

[Architecture](README.md) · [Geometry](geometry.md) · [Ordered ranges](ranges.md) · [Operations](operations.md) · [Evidence](verification.md)

**Use a maintenance window.** The optional `@admetos/sdk/owners` adapter moves one dedicated SQLite record store into two files on the same host. It is designed for the first physical subdivisions of a small deployment. If a process just needs different concurrency limits, [change the admission groups](geometry.md) and leave its files alone.

When the destination files need independent hosts, follow [Move a writer to two hosts](transfer.md). The same placement law and movable row rules apply. A committed transfer keeps a second private row with its stopped image description at the source. Update inventory, backup, inspection and joining code before that first transfer. A stopped parent or a sealed file cannot answer as an active leaf.

To move current product data into a different, empty workspace, follow [Move product records](portability.md). A logical import adds one shared record of the accepted decision. Include this row in split, join and recovery budgets. A migration host must understand it before the first import.

## Try it locally

In the installed Field Notes project, run `npm run test:owners` on Node 22.13+ or 24. This creates temporary databases, a test issuer and an in-process event recorder. An agent and a person create five notes. A second connection moves them and retires the first writer. The exercise reopens the parent, recovers its decision and checks the two new owners. A repeat of each original request returns its original receipt. A person reads the notes. The private maintenance clock advances, four prepared receipts retire and their keys cannot be spent again. One ordinary receipt survives. All five queued events reach the test bus exactly once in this run. The fixture removes its own files when finished.

The example in `owners.mjs` handles synthetic tool calls only. A real app must supply authorization, management of subscriptions and projections, private file bindings, a schedule, backups and a verified way to stop work. The general Field Notes service also keeps a webhook inbox and optional display names. Keep those rows in a separate service when using this adapter. A migration of an existing mixed store needs a product-specific procedure.

For a second example, `npm run test:ranges` divides two notes belonging to different workspaces at the same home. It then [returns to a fresh writer](contraction.md). See [ordered placement](ranges.md) for the exact record order, the planning limits and a complete routing example.

## Address, binding and decision

| Identity | Meaning |
|---|---|
| `(orgId, subject)` | The exact workspace and record. Two keys may have the same home. |
| `home` | A permanent 24-bit placement coordinate. A physical split leaves it unchanged. |
| `OwnerBinding` | App, tree UUID, writer UUID and binary home prefix. The root uses its own UUID for the tree and the empty prefix. |
| `OwnerSplit` | The permanent decision for one parent. Includes both child bindings, copied row counts, a timestamp and the scope of operator review. |
| `RangeBinding` | A version 2 writer under an existing v1 prefix, retaining its tree and first interval parent id. Lower bound inclusive and upper bound exclusive. Null means the prefix edge. |
| `RangeSplit` | A version 2 decision preserving the original prefix and adding a boundary between two new writers. Its cut includes the distinct record count on each side. |
| `WriterJoin` | Two matching retirement reports for a reviewed return to a fresh writer. The recovered directory preserves the original branch. |
| `CellLayout` | Independent admission configuration. Its lifetime, review and revision numbers have no power over a storage binding. |

`openWriter` also refuses a key from another leaf even when that key is absent in the local store. Refresh a stale directory and use the exact address.

A version 1 split adds one bit, `0` on the left or `1` on the right. It stops at the 24th bit. A version 2 split can instead divide the parent at an interior home or exact key. It preserves the prefix, even at full depth. An interval child can only divide further by another interval decision. No existing key changes its home. The split decision is permanent. A subsequent [join](contraction.md) can remove a boundary under new ownership. Merging admission groups cannot merge files.

Keep bindings and decisions private. They are ordinary structured data. Only accept them from the authenticated storage administrator and the authoritative parent files. They carry no permission to serve, copy data or override a newer decision. Reject an unsupported `ownerVersion`, `geometryVersion` or `splitVersion`. The prefix-only reader stops on an interval decision. Use the mixed reader below to accept owner and split versions 1 and 2 under geometry v1.

The examples below handle subdivisions. **Before admitting a join**, upgrade recovery, read and maintenance code to `writerChange` and `recoverWriters`. The subdivision-only reader refuses a join. Keep the same transaction guard at every writer. Follow [the recovery procedure](contraction.md) for a deployment that may have retired sibling writers.

## Connect a new tree

Use a fresh empty on-disk file. Run initialization explicitly, once. Preserve the returned root binding outside this database in the operator's durable configuration. Store the mapping between each UUID and its one authoritative file in a protected location. Use a dedicated connection with the driver's normal numeric and object row modes. Either Node's `DatabaseSync` or `better-sqlite3` fits the public port.

```ts
import {
  initializeOwner, openOwner, ownerDecision, ownerIndex, splitOwner,
  type OwnerBinding, type OwnerReview, type OwnerSplit,
} from "@admetos/sdk/owners";
import type { SQLiteConnection } from "@admetos/sdk/storage";
import type { RecordAddress } from "@admetos/sdk/geometry";

export function provision(empty: SQLiteConnection, appId: string) {
  const root = initializeOwner(empty, appId);
  return { root, store: openOwner(empty, root) };
}
```

A restart is different. Supply the trusted root and the known decisions, or walk the tree by reading `ownerDecision(file, binding)` recursively. A matching, active writer returns `null`. A retired writer returns its committed split. An exception stops recovery. Never create a fresh database to replace a missing one.

```ts
export function connectOwners(
  root: OwnerBinding,
  history: readonly OwnerSplit[],
  connectionFor: (leaf: OwnerBinding) => SQLiteConnection,
) {
  const index = ownerIndex(root, history);
  const stores = new Map(index.leaves.map(leaf =>
    [leaf.ownerId, openOwner(connectionFor(leaf), leaf)] as const
  ));
  const store = (point: RecordAddress) => {
    const selected = stores.get(index.locate(point).ownerId);
    if (!selected) throw new Error("Owner unavailable");
    return selected;
  };
  return { store, stores };
}
```

Pass the returned `store` function to `records`. Give each active leaf its own publisher, cleanup schedule and access updates. The example opens all files for a small deployment. Use a bounded connection manager when more files exist. Host code owns the lifetimes of connections. Cached handles check their binding inside every SQLite transaction. A stale directory can cause an unavailable request. Discard it and refresh from authority. Never try another writer for a timed-out mutation.

## Add interval support

Upgrade **all readers before changing storage**. Use `writerDecision` for each file, `writerIndex` with a version 1 root or subtree and the complete decisions, and `openWriter` with the exact leaf binding. `writerIndex` replays parent relations in any input order, validates the tree and derives a partition and ordered leaves. It accepts at most 65,535 decisions per index. Independently verify the inventory. A forgotten decision can make a perfectly consistent directory stale.

Run the same maintenance procedure below for each `splitRange(db, binding, { review, cut, pathFor })`. Supply `cut.at` as the first key or whole home of the right side. An exact pivot must be present. Supply `leftRecords` and `rightRecords` as positive counts of distinct workspace and subject pairs, including tombstones and counting a record across all installation lifetimes once. Review and cap *rows* separately. A matching retry requires identical review and cut.

Record the first version 1 interval parent as `anchorId`. Both version 2 children must have distinct new writer UUIDs and partition the original interval exactly. A version 1 sibling can remain active. After a committed version 2 decision retain the mixed reader permanently or migrate forward. Reverting the binary cannot restore an old leaf. Roll out `ownerFor` with `ownsRecord` on the two private hops as a pair. See [the mixed routing example](ranges.md).

## What can move

- **Exactly one child** receives a record or tombstone, its operation keys and receipts, and any pending or dead event about that record. The person's erasure index, any prepared receipt deadline and retirement pointer, delivery time, retry count, event id and idempotency key stay with the original row. No accepted event is recreated from its receipt.
- **Both children** receive each local installation, enrollment, agent grant or withdrawal and retired signing-key marker, including any pending erasure schedule. The operator explicitly caps this set using `maxSharedRows`. A system with thousands of owners should use a separate directory for membership. Do not duplicate a large roster at every leaf.
- **Stop** on an active or abandoned claim, inconsistent schedule, unrelated app, foreign range, unsupported schema, mixed database or excess above the approved limits. Recover an abandoned claim through the normal drain after lease expiry. Never clear its identity manually. Sign-in state, caller logs, subscriptions, inboxes, custom app rows and layout journals require other stores.
- After subdivision, reconcile access **on every affected leaf**. Recheck current lifetimes, pending withdrawals, erasures, local grants and source freshness before reopening ingress. Never extend a copied observation by treating a move as a refresh.

## Run the maintenance operation

1. Authenticate the administrator and require a fresh review of the exact parent, the proposed file location, available disk space, the maintenance interval and row limits. Stop ingress, background writers, access changes and delivery workers. Drain outstanding tasks. Confirm all code uses guarded access and make a tested, consistent backup of the whole tree.
2. Use a maintenance connection to the one trusted parent file. The source and two new files must be distinct, UTF-8, local and durable, with reliable locking and sync. Use SQLite `journal_mode=DELETE` and `synchronous=FULL` or `EXTRA` on all three. The SDK refuses WAL, memory databases and low sync settings for this operation. A deployment normally using WAL needs its own offline checkpoint and journal transition process. Never route a request to the raw maintenance connection.
3. Choose an operator reference unique to this parent and explicit row limits. The count excludes the binding header. `pathFor` must map each generated child to a dedicated new absolute path in a private directory. Keep this deterministic across restarts. Never use client input as a path.

```ts
export function subdivide(
  db: SQLiteConnection, parent: OwnerBinding,
  review: OwnerReview, pathFor: (child: OwnerBinding) => string,
) {
  return splitOwner(db, parent, { review, pathFor });
}

export function reconcile(db: SQLiteConnection, parent: OwnerBinding) {
  return ownerDecision(db, parent);
}
```

The examples above use the original prefix-only calls. For a tree that can contain intervals, use the mixed calls in the preceding section.

4. The operator call uses one `BEGIN IMMEDIATE` transaction over three attached files. It scans in pages of 32, validates the destination of each row, compares its stored bytes and schedule with the copy and checks the totals. For parent count `P`, child counts `L` and `R` and shared count `S`, require `L + R = P + S`. The source replaces its data with the decision inside that same transaction. The whole operation holds the writer lock. A page bounds the scan buffer, with no bound on disk space, elapsed time or lock duration from that page size.
5. After success, verify the retained decision, files, integrity, sample reads, permission markers, event leases and cleanup. Persist the binding update, switch ingress and schedules and keep retired parent files for directory recovery. A logical SQLite row deletion does not erase old pages or backups. Apply product retention procedures to every copy.

### If the writer stops

Reopen the original parent on a fresh, dedicated connection and read the expected binding. Let SQLite recover its journals. Never decide from file existence or guess which call completed.

| Observation | Action |
|---|---|
| Active parent, no decision | Only the original writer can serve. Check its integrity and full access state. Quarantine any staging files. Reassess before another attempt. |
| Decision exists | Only the named children or their confirmed descendants can serve. A repeat with the same review returns the original decision. A different review is refused. |
| Files absent, logging incomplete, binding unexpected or integrity uncertain | Keep service closed. Reconcile with the independent administrator and the latest authoritative backup. Prevent stale restored files or clones from taking traffic. |

SQLite documents its [attached transaction limits](https://www.sqlite.org/lang_attach.html), [multi-file commit procedure](https://www.sqlite.org/atomiccommit.html#multi_file_commit) and [synchronous settings](https://www.sqlite.org/pragma.html#pragma_synchronous). The SDK relies on those engine and filesystem guarantees. It cannot enforce physical uniqueness of paths, prevent a privileged process from bypassing it or fence a copied database on another host. Distributed ownership and restoration require external coordination. See the [interruption experiment](verification.md) for the tested scope.
