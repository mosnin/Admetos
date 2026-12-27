/** Product data portability. Trusted offline host only. Requires Node's incremental SHA-256. */
import type { RecordArchive, RecordInventory } from "@admetos/contracts";
import type { Application } from "./definition.js";
import {
  approved, collection, emit, consume, requireArchive, reviewer,
  type ArchiveKind, type ArchiveReview, type ArchiveSink, type ArchiveSourceRecord,
} from "./archive-wire.js";

export { RecordArchive, RecordInventory, ArchivedRecord } from "@admetos/contracts";
export { ArchiveError, type ArchiveIssue, type ArchiveKind, type ArchiveReview, type ArchiveSink,
  type ArchiveSourceRecord } from "./archive-wire.js";

export interface PortableRecords {
  /** One closed source. Match the declared control totals. Output remains private until the caller accepts the result. */
  export(inventory: RecordInventory, rows: Iterable<ArchiveSourceRecord>, write: ArchiveSink, review: ArchiveReview): RecordArchive;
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
    verify(expected, source, review) {
      return consume(defs, approved(expected), source, reviewer(review));
    },
  });
}
