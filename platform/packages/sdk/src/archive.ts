/** Product data portability. Trusted offline host only. Requires Node's incremental SHA-256. */
import type { GrantRevision, RecordArchive, RecordInventory } from "@admetos/contracts";
import type { Application } from "./definition.js";
import type { SQLiteConnection } from "./storage.js";
import { importOwner, inspectImport, type ArchiveImport } from "./archive-import.js";
import { scanWriters, exportWriters, type ArchiveScan, type ArchiveWriters } from "./archive-read.js";
import {
  approved, collection, emit, consume, requireArchive, reviewer,
  type ArchiveKind, type ArchiveReview, type ArchiveSink, type ArchiveSourceRecord,
} from "./archive-wire.js";

export type { ArchiveScan, ArchiveWriters, ArchiveImport };
export { RecordArchive, RecordInventory, ArchivedRecord } from "@admetos/contracts";
export { ArchiveError, type ArchiveIssue, type ArchiveKind, type ArchiveReview, type ArchiveSink,
  type ArchiveSourceRecord } from "./archive-wire.js";

export interface PortableRecords {
  /** One closed source. Match the declared control totals. Output remains private until the caller accepts the result. */
  export(inventory: RecordInventory, rows: Iterable<ArchiveSourceRecord>, write: ArchiveSink, review: ArchiveReview): RecordArchive;
  /** Measure an offline cut of dedicated, current SQLite writers. Read only this workspace's record keys. */
  scanWriters(identity: Pick<RecordInventory, "orgId" | "snapshotId">, source: ArchiveWriters,
              review: ArchiveReview): ArchiveScan;
  /** Repeat a reviewed scan and check logical content even if physical groups have changed. */
  exportWriters(scan: ArchiveScan, source: ArchiveWriters, write: ArchiveSink, review: ArchiveReview): RecordArchive;
  /** One atomic import into a new workspace on an empty, fenced root. The host admits users separately. */
  importOwner(db: SQLiteConnection, plan: ArchiveImport, source: Iterable<Uint8Array>, review: ArchiveReview): GrantRevision;
  /** Check the same file before activation or after a lost return. Only a verified empty root returns null. */
  inspectImport(db: SQLiteConnection, plan: ArchiveImport, review: ArchiveReview): GrantRevision | null;
  /** No destination writes. Compare against an independently approved description. */
  verify(expected: RecordArchive, source: Iterable<Uint8Array>, review: ArchiveReview): RecordArchive;
}

/** Provide one trusted schema for each declared product kind. No conversion, projection or re-grant from a file. */
export function portableRecords(app: Application, kinds: readonly ArchiveKind[]): PortableRecords {
  const defs = collection(app, kinds);
  return Object.freeze<PortableRecords>({
    export(inventory, rows, write, review) {
      requireArchive(typeof write === "function", "output");
      return emit(defs, inventory, rows, reviewer(review), write);
    },
    scanWriters(identity, source, review) {
      return scanWriters(defs, identity, source, reviewer(review));
    },
    exportWriters(scan, source, write, review) {
      return exportWriters(defs, scan, source, write, reviewer(review));
    },
    importOwner(db, plan, source, review) {
      return importOwner(defs, db, plan, source, reviewer(review));
    },
    inspectImport(db, plan, review) {
      return inspectImport(defs, db, plan, reviewer(review));
    },
    verify(expected, source, review) {
      return consume(defs, approved(expected), source, reviewer(review));
    },
  });
}
