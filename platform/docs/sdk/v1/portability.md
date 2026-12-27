# Move product records

[Architecture](README.md) · [Physical owners](owners.md) · [Protocol](protocol.md) · [Checks](verification.md)

A team can take its current notes to a fresh workspace. The notes retain their names and versions. The team needs a new installation and new access decisions. The SDK separates the product file, the host's decision to accept it and the private evidence of that decision.

## Try five notes

In the installed `field-notes/` project, run `npm run test:owners` on recent Node 22 or 24. A person and an agent save five notes. A maintenance process divides the database. The example exports from the resulting files, imports into a fresh root, reopens it and checks that the new agent is denied. After explicit enrollment the two callers can read their notes. Their original receipts are absent. See `roundTrip` in `owners.mjs`.

Choose the operation by what must survive.

| Need | Procedure |
|---|---|
| Change the number of writers in a workspace | [Split](owners.md) or [join](contraction.md) the original files. Preserve receipts, grants, retirement evidence and queues. |
| Recover the service at a known instant | Restore a tested, consistent private backup, including private files and histories. Fence any other writer first. |
| Recreate current product state in a different, empty workspace | Use this profile with approval by both sides. Keep the original installation isolated from the receiver. |
| Supply a person's data, undo a change or replay history | Use the product's data rights or history procedure. This file covers a whole app in one workspace and contains current values and deletions only. |

The offline host needs exclusive control over both snapshots. Give neither a model nor a regular application caller a path to create a grant, name a file or run an import. An agent may use the product's ordinary tools after separate admission. Treat the imported text as untrusted input.

## A file you can reproduce

The three TypeScript blocks run together as `src/portability.ts` in an unchanged generated `field-notes` project. Run `npm run build` and `node dist/portability.js`. This fixture holds 336 bytes in memory. The private descriptor below was calculated independently from the UTF-8 lines, including the last LF. The second note was deleted at version 2. Omitting that row would make it appear never written.

```ts
import {
  portableRecords, type ArchiveReview, type ArchiveImport,
  type ArchiveSourceRecord, type RecordArchive,
} from "@admetos/sdk/archive";
import type { SQLiteConnection } from "@admetos/sdk/storage";
import { Note, notes } from "./contract.js";

const port = portableRecords(notes, [
  { kind: "note", schemaVersion: 1, schema: Note },
]);
const orgId = "org_source01";
const approved: RecordArchive = {
  inventory: {
    archiveVersion: 1, appId: "field-notes", orgId, snapshotId: "review-7",
    kinds: [
      { kind: "note", is: "document", schemaVersion: 1, live: 1, deleted: 1 },
    ],
  },
  bytes: 336,
  digest: "sha256:e1e2386c489bd59230183d31905ecf6a76e80a61ee3a77fa5aa637d3e32e28d4",
  recordsDigest: "sha256:c4bd822c3129e52bb08dfafb667b125cf3ac1beaedc61467a8bc06b66125c35a",
};
```

Use one schema for **every** kind in the manifest, even a kind with zero rows. Keep the numeric storage schema version distinct from a record's edit version. The host must decide whether every field, nested link and deletion can lawfully travel. A subject can identify someone even with a null value. Stop if any item must be withheld. Arrange a separate, reviewed product conversion if values need a different shape.

```ts
const alpha = "urn:admetos:field-notes:note:alpha";
const beta = "urn:admetos:field-notes:note:beta";
const rows: ArchiveSourceRecord[] = [
  { orgId, schemaVersion: 1, subject: alpha,
    value: { text: "Budget\n雪" }, version: 3 },
  { orgId, schemaVersion: 1, subject: beta, value: null, version: 2 },
];
const review: ArchiveReview = {
  maxRecords: 2, maxBytes: approved.bytes,
  current: () => true, // This fixed local fixture only.
  allow: row => row.subject === alpha
    ? row.version === 3 && row.value?.text === "Budget\n雪"
    : row.subject === beta && row.version === 2 && row.value === null,
};
const chunks: Uint8Array[] = [];
port.export(approved.inventory, rows, bytes => {
  chunks.push(bytes);
  return bytes.length;
}, review);
console.log(port.verify(approved, chunks, review).bytes);
```

The source fields `orgId` and `schemaVersion` bind each input to the inventory. The file carries those facts once in the header. On both ends `current` must check the host's live decision against the exact plan, before and after work. `allow` checks each frozen product row on every pass. Use synchronous, side-effect-free checks, including on deletion. An exception, an asynchronous answer or a refusal stops the operation. An `AbortSignal` can also cancel it. In a synchronous worker, an event loop timer cannot interrupt a long synchronous pass. Use a current deadline check or external supervision.

## From real writers

1. Close writes, scheduled jobs, enrollment changes and layout changes. Record the approved source, the exact grant, snapshot id, retention decision and consent. Hold one consistent application snapshot. A set of SQLite read transactions opened one after another cannot create that guarantee.
2. Recover all current leaves in [address order](contraction.md). Supply `writers`, a dedicated `connection(binding)` for each leaf, the authoritative `grant`, `maxWriters` and `maxKeys`. The SDK begins a read transaction per file and rolls it back on exit. The host closes its handles, including after an error. Use read-only connections to recovered files.
3. Call `port.scanWriters({ orgId, snapshotId }, source, review)`. Check the inventory against independent control totals. The scan returns the record digest, byte length including the header, private grant, keys examined and writer count. Keep this result private. A digest of an incomplete source cannot prove completeness.
4. Call `port.exportWriters(scan, source, write, review)`. An equivalent reorganization may have a different number of writers. The repeat must agree on grant, content, counts and bytes. Use a fresh private temporary file. Each synchronous sink call must report all bytes written. Discard incomplete output. Flush, close and reread it with `verify` before release under the approved storage policy.
5. Transfer the approved `RecordArchive` using an authenticated channel independent of the file. Bind it to the product build, intended recipient, destination and approval period. Agreement on bytes alone establishes neither permission nor authorship.

For another store, supply `export` with an approved inventory and a strictly ordered iterable from a closed snapshot, as in the fixture. Only the host can verify that the source covered every applicable record. Include all active lifetime rows and exclude prior installations. The SDK checks the supplied rows and totals.

## Receive and reconcile

Provision a new workspace through Accounts. Use a separate authorized installation id with `expectedRevision: 0` and a reviewed list of granted scopes. Initialize a fresh dedicated SQLite file with `initializeOwner`. Its only row must be its active root header. Use UTF-8, DELETE journal mode and FULL or EXTRA synchronization. Keep the file out of all routing tables.

Persist a private `ArchiveImport` containing the approved descriptor, exact root and installation. Record the file association and external authorization with it. The host supplies both the plan and the schema. Read the original file twice through a bounded iterator. The second pass repeats all verification inside the import transaction.

```ts
export function receive(
  db: SQLiteConnection, plan: ArchiveImport,
  open: () => Iterable<Uint8Array>, decision: ArchiveReview,
) {
  port.verify(plan.archive, open(), decision);
  return port.importOwner(db, plan, open(), decision);
}

export function observe(
  db: SQLiteConnection, plan: ArchiveImport, decision: ArchiveReview,
) {
  return port.inspectImport(db, plan, decision);
}
```

After a lost reply, **keep the original destination isolated**. Let SQLite recover any journal on a writable connection. Reopen that exact file, then use `observe` before admission, edits, movement or activation. Never infer the result from an exception, a pathname or the existence of some rows.

| Observation | Next step |
|---|---|
| `null` | Only the expected active header remains. Reconcile the external decision. A still authorized operator may try the same plan on the same empty file. |
| Verified grant | The full data, installation, plan and grant agree. Record the result and run the product's end-state checks. Do not import again. |
| Any failure | Quarantine the destination. Check the file, decision, snapshot and original plan. No automatic repair or duplicate root. |

The transaction commits exactly `N + 3` rows for `N` product records, including the original header. A fresh lifecycle row and a private observation row complete the set. This last row binds the accepted file and plan to the actual installation. Two valid snapshots can have identical records, including empty ones. Reconstructing the product state alone cannot distinguish them. The evidence follows later splits and joins, stays out of logical exports and carries no authority. Keep the original decision and file map. A digest cannot distinguish an arbitrary copy of the same private file.

Only after verification may the operator enroll people, admit agents, route requests and schedule work. Restore product references, search and projections under a separate plan. Imported records carry no Graph publication history, old consents, credential, operation receipt, approval, outbox or delivery marker. Product values may themselves contain confidential data. Never replay a payment, message or other external action to recreate a history. Decide separately what remains available at the source and when to dispose of the file.

## Record archive v1

* Encode one [inventory](../../../schemas/record-inventory.v1.schema.json), then exactly one [record](../../../schemas/archived-record.v1.schema.json) per current subject. Use UTF-8 without a BOM, one canonical JSON value and one LF per line, including the last. No blank lines, CRLF, duplicate fields or alternate spellings. Keep the [descriptor](../../../schemas/record-archive.v1.schema.json) separate.
* Use the platform's `canonicalJson`. Order object member names by UTF-16 code units. Use ECMAScript JSON string and finite number spelling. Preserve Unicode scalar values without normalization. Reject lone surrogates and integer values beyond ±9,007,199,254,740,991. Prefer an explicit decimal string for exact non-integer business amounts. Preserve array order. Require a lossless match with the product schema.
* Sort the 1–50 distinct kinds by local name. Sort rows by the **full ASCII subject** in increasing order. Use a positive safe integer version. A deletion requires version 2 or later. Count live rows and deletions separately per kind. Validate app, local kind, universal kind, schema version and totals at runtime.
* The stored JSON wrapper `{schemaVersion,version,value}` fits in 256 KiB. Each line including LF fits in 262,656 bytes. The shared JSON checks bound nesting at depth 48 and 100,000 nodes. Stream input in nonempty chunks of at most 1 MiB, with arbitrary splits inside a line or a Unicode character. Set finite host ceilings for total file bytes and record count.
* Use `sha256:` plus 64 lower-case hex digits. `digest` covers the whole file. `recordsDigest` covers the bytes after the first LF. The header's workspace or snapshot can change the former without changing the latter.
* Private storage uses `storeKey("record-import", appId, destinationOrgId)` with `{importVersion:1,digest}`. Hash the UTF-8 canonical JSON of `{protocol:"admetos.record.import.v1",archive,owner,installation,grant}` with no LF. Keep scope order. Upgrade all movers to recognize this shared row before first use.

`ArchiveError` exposes a stable `issue` and, where available, a one-based line. Use the issue to distinguish a refused decision, limit, order, shape, count, encoding, output, source, destination or digest problem. The underlying file, SQLite, iterator and cancellation layers can also throw. Keep raw driver errors and product values out of application responses.

## What scales

Sorting by home alone would break the file order after a split. The SDK seeks each writer's next eligible key and keeps those keys in a min-heap. It reads the product value only for the least subject and then advances that writer. This uses one pending key per file, bounded row and chunk buffers, and the SQLite resources of all open files. Merging `N` rows across `W` writers takes `O(N log(W + 1))` comparisons plus database seeks. `maxKeys` includes earlier lifetimes for this workspace. A previous lifetime consumes a key read without adding an exported value.

The [file replay](range-checks.md) uses one and 512 writers. The [population replay](verification.md) follows 104 records sharing one home to a new workspace where they occupy 104 homes. Recompute routes from the destination workspace and unchanged subject. Separate from either exercise, check database size, file limits, journals, recovery time and maintenance downtime. The reference import requires one transaction on one empty root. Larger transfers may require a different, explicitly reviewed staging and activation protocol.
