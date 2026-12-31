/** A local read-only estimate of the work in one writer. */
import { WriterBinding } from "@admetos/contracts";
import { count, ownerRows, OwnerUnavailable, writerChange } from "./owner-db.js";
import { classify } from "./owner-rows.js";
import { compare } from "./range-order.js";
import type { RecordAddress } from "./geometry.js";
import type { SQLiteConnection as DB } from "./storage.js";

export interface WriterMeasure {
  readonly ownerId: string;
  /** Distinct exact keys, including tombstones, across installation lifetimes. */
  readonly records: number;
  /** Input rows without the physical header. Includes the shared image. */
  readonly rows: number;
  /** UTF-8 key, value and queue bytes. Excludes the header, timestamps and storage overhead. */
  readonly bytes: number;
  readonly sharedRows: number;
  readonly sharedBytes: number;
}

/**
 * Inspect a stopped writer without creating a database, changing a row or
 * extending a grant. Read one consistent snapshot. The host keeps the whole
 * inventory closed across scans and independently verifies all shared state.
 */
export function inspectWriter(db: DB, expected: WriterBinding,
                              limits: { maxRows: number; maxBytes: number }): WriterMeasure {
  const binding = WriterBinding.parse(expected);
  const { maxRows, maxBytes } = limits;
  if (![maxRows, maxBytes].every(n => Number.isSafeInteger(n) && n >= 0)) {
    throw new RangeError("Expected nonnegative inspection limits");
  }
  db.exec("BEGIN");
  try {
    if (writerChange(db, binding)) throw new OwnerUnavailable();
    let rows = 0, bytes = 0, records = 0, sharedRows = 0, sharedBytes = 0;
    let previous: RecordAddress | undefined;
    // Canonical record keys order all lifetimes of one exact address together.
    const record = (point: RecordAddress) => {
      if (!previous || compare(previous, point)) records++;
      previous = point;
    };
    for (const { key, value, schedule, size } of ownerRows(db, "main")) {
      if (++rows > maxRows || size > maxBytes - bytes) throw new RangeError("Inspection limit exceeded");
      bytes += size;
      if (classify(binding, key, value, schedule, { record }) === "shared") {
        sharedRows++;
        sharedBytes += size;
      }
    }
    if (count(db, "main") - 1 !== rows) throw new Error("Incomplete writer inventory");
    db.exec("COMMIT");
    return Object.freeze({ ownerId: binding.ownerId, records, rows, bytes, sharedRows, sharedBytes });
  } catch (cause) {
    try { db.exec("ROLLBACK"); } catch { /* The driver may already have closed this read. */ }
    throw cause;
  }
}
