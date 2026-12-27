# Return to fewer writers

[Architecture](README.md) · [Physical owners](owners.md) · [Ordered ranges](ranges.md) · [Evidence](verification.md)

A quiet app may be able to run on one writer again. Start by estimating the cost of moving its rows and the cost of keeping its extra writers. If only concurrency limits need to change, [regroup admissions](geometry.md). A physical return takes a maintenance window.

## Try it locally

In the generated Field Notes app run `npm run test:ranges` on Node 22.13+ or 24. A person and an agent write records at one home. The app separates the records, makes a third edit, drains its outboxes, inspects the files, refuses a zero-byte proposal and returns to **one new file**. The two prior writers and the original root stay retired. The app reads and replays all three receipts. See `ranges.mjs` for the complete example.

If the pair came from [an independent transfer](transfer.md), the retired parent holds the ordinary split and one additional row containing the exact stop. Keep both. The join adapter checks the companion row when present. A join still requires the original parent and both active files to be safely accessible as local SQLite databases together. Bringing them together under one trusted authority needs a separately reviewed procedure.

## Read the actual split history

A boundary describes where a key belongs. To know whether two writers can reunite, also retain **which split created their spans**. For example, start with A, B, C and D in order. One history divided AB from CD, another divided A from BCD and then BC from D. In the first case AB and CD may join. In the second case only BC may join. Both histories end with the same four visible intervals.

A `WriterPair` contains the retired parent and two live writers that cover its former children exactly. Either child may already be a replacement from a lower join. Verify the full history on a stopped, trusted installation. Keep an independent file map keyed by `ownerId`, including every retired file. Never locate a root by testing `treeId === ownerId` alone. Later roots satisfy that comparison too.

`recoverWriters` checks each reached binding once. The host must return `writerChange` from the exact file. A missing file is an error. Only a matching active file may return `null`. Read the two reports of each join independently. The traversal checks both before it visits the target. Use an explicit file budget for all active and retired files. For example, one split followed by one join needs four files.

```ts
import {
  inspectWriter, joinWriters, recoverWriters, writerChange,
  type JoinReview, type JoinStep, type OwnerBinding,
  type WriterBinding, type WriterHistory,
} from "@admetos/sdk/owners";
import type { SQLiteConnection } from "@admetos/sdk/storage";

type File = SQLiteConnection & { close(): void };
type OpenExisting = (w: WriterBinding) => File;

export function recover(root: OwnerBinding, open: OpenExisting, maxFiles: number) {
  return recoverWriters(root, {
    maxFiles,
    read(w) {
      const db = open(w);
      try { return writerChange(db, w); }
      finally { db.close(); }
    },
  });
}
```

Use `replayWriters(root, decisions)` to compare a retained inventory offline. It accepts a single trusted fact or two matching reports of the same join, in any input order. It checks coverage, identifiers, ancestry and consumption. A partial inventory can describe a valid older cut. Verify the real files before activation. Never infer a join from adjacency, timestamps or the newest-looking file.

## Estimate a maintenance window

1. Authenticate the operator. Close ingress and stop writers, access replication, erasure and delivery tasks. Drain outstanding claims and back up one consistent image including the private file map. Keep the authority service available for reconciliation. See [the prerequisites for moving SQLite files](owners.md).
2. Inspect the exact active leaves on this stopped installation. Each read has its own SQLite snapshot. The host provides stability across files. A row count includes events, receipts and pending removals and excludes the physical header. A record count uses distinct exact keys across installation lifetimes and includes tombstones.
3. Compare the whole shared state independently, including absence, queue name and time. Give identical sets the same private `agreement` label. Use `null` to block movement. Matching totals do not establish agreement. If a withdrawal, erasure or grant differs, reconcile with its authority before collecting another inventory.
4. Use a unique `snapshot` for one complete observation. Pick a single nonnegative additive load, such as record count or work units over one common interval. Require every current leaf to fit `maxUnits`. If one already exceeds it, review [growth](ranges.md) first.

```ts
export function quote(
  index: WriterHistory, open: OpenExisting, snapshot: string,
  agreements: ReadonlyMap<string, string>,
) {
  const limits = { maxRows: 400, maxSharedRows: 3, maxBytes: 1_048_576 };
  const loads = index.leaves.map(w => {
    const db = open(w);
    try {
      const counts = inspectWriter(db, w, limits);
      return {
        ...counts, snapshot, units: counts.records,
        agreement: agreements.get(w.ownerId) ?? null,
      };
    } finally { db.close(); }
  });
  return index.planJoins({
    snapshot, loads, ...limits, maxUnits: 104,
    targetWriters: 1, maxCopiedBytes: 210_000,
  });
}
```

These ceilings illustrate the test fixture. The three limits in `limits` apply **per join**. Charge the rows and bytes of both inputs, including two copies of their shared state. `maxSharedRows` counts one shared image. `maxCopiedBytes` covers **all proposed destinations**, so a later copy of the same record costs again. A byte means one UTF-8 byte of key, value or queue name. Timestamps must match and are excluded from this price. Reserve disk and time separately for indexes, journals, headers, staging, retained pages, locks and backups.

| Result | Operator interpretation |
|---|---|
| `after` | Writers still needed if all proposed steps commit. |
| `minimumWriters` | Lowest possible count under local limits and labels, before the overall budget and desired count. |
| `reason` | `target` reached the requested count. `budget` stopped on the next copy price. `constraints` exhausted eligible spans. |
| `nextBytes` | Least additional bytes needed for one more step. Zero is possible. Null means no eligible step remains. |
| `steps` | In dependency order. `first`, `middle` and `end` refer to the original leaf positions, using half-open intervals. Resolve `parentId` against the updated pairs before each step. |
| `savedSharedRows` and `savedSharedBytes` | Reduction of duplicate shared state on active writers. Retired pages and backups have separate retention obligations. |

### Why one order works

For a fixed stopped tree, a possible move is one retired branch. It can finish only after both sides have become individual writers. Block an ancestor if a child cannot complete, their shared images cannot agree or a step exceeds its own limits. Each remaining branch has a fixed price. Its target includes every exclusive row of both sides and one copy of the same shared state. Thus a branch costs at least as much as either child.

Sort eligible branches by increasing target bytes, breaking ties by narrower original span, then lower position. Every dependency comes first, even with empty files. Any plan removing `k` writers must pay at least the sum of the `k` least prices. This order attains that bound for **every** `k`, so each prefix is optimal and the first unaffordable step is conclusive. The calculation takes `O(w log w)` time and `O(w)` space after recovery for `w` active writers. It uses safe integer limits and tests remaining room before addition.

The argument requires one total price, nonnegative additive quantities and unchanged data. A discount after a more expensive prerequisite, two independent aggregate budgets, live writes or different media costs can break it. Compare backup time, availability and traffic separately. Repeated cycles can cost more than keeping capacity through a short quiet period.

## Commit one reviewed step

The plan grants no authority. Obtain explicit approval of the pair, review reference, limits, paths and backup. Check the expected source identities against the frozen inventory and all prior committed targets. For a higher step use the new leaves recorded below it. Never use the original children if they have retired. Reopen the trusted left file on a dedicated connection. The caller controls the only mapping from binding to absolute private path.

```ts
export function commitOne(
  index: WriterHistory, step: JoinStep, open: OpenExisting,
  review: JoinReview, pathFor: (w: WriterBinding) => string,
) {
  const pair = index.pairs.find(p => p.parent.ownerId === step.parentId);
  if (!pair) throw new Error("Refresh the writer inventory");
  const left = open(pair.left);
  try {
    return joinWriters(left, pair, { review, pathFor, expectedCounts: step.counts });
  } finally { left.close(); }
}
```

Use the same host, one reliable local volume, distinct UTF-8 SQLite files, `journal_mode=DELETE` and `synchronous=FULL` or `EXTRA`. Use a fresh destination in a protected directory. An attached transaction locks the left writer, retired parent, right writer and destination. It checks the parent split and live bindings, copies validated rows without upsert and demands byte-for-byte equal shared rows and identical schedules. Duplicate nonshared keys, pending delivery claims, mismatched images and incorrect expected counts abort the transaction. The optional counts check covers measured dimensions. An equal-length edit still requires the stopped inventory and authority checks.

The same [join decision](../../../schemas/owner-join.v1.schema.json) replaces both source images in the commit that installs the new binding and its data. A complete return to one root changes the tree UUID. Each retired handle continues to refuse transactions. Check the files, access state, receipts, indexes and schedules, then recover the new directory and review the next step. No sequence of joins is one atomic transaction. Keep a record of every completed step. If the window closes early, activate only a verified intermediate cut.

### Recover a lost result

Reopen the same files. Let SQLite recover its journals. Reconcile the original parent and both sources before proceeding.

| Observed state | Action |
|---|---|
| Both exact sources active with no decision | Verify the prior cut, quarantine staging files and reassess the review before retrying. |
| Both retain the same decision | Verify the named target and use `recoverWriters` to follow later changes. A repeat with identical terms returns that decision only while the target is active. |
| One decision, differing reports, absent file, unexpected binding, unreadable journal or uncertain restore | Keep the affected service closed. Reconcile the entire set with the operator and independent backup evidence. Never combine files from different restoration times. |

Before accepting traffic, check withdrawals, grant expiry, pending erasures, owner identity and the delivery schedule at every affected writer. A file copy cannot refresh access. Keep both previous decisions and do not reactivate an old database from a backup. Process exits on a local volume do not establish behavior under disk failure, live migration or competing host ownership.

## How much history to keep

Each traversal supports up to 65,536 current writers and 131,070 unique changes. A join can have two reports. Set a smaller file budget appropriate for the deployment. Rehearse a fresh trusted checkpoint before exhausting those limits. A fully verified new root can start an independent traversal. Persist its exact binding and file map before switching any reader. Archive the prior history under the operator's retention policy and keep stale replicas fenced. The SDK cannot enforce uniqueness across hosts.

The [measurements](verification.md) include a complete return using SQLite, process interruptions and two very different histories over the same billion synthetic keys. [Reproduce the trials](range-checks.md) before choosing any threshold.
