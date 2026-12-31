/** One closed subdivision inventory, used by both local and independent writers. */
import type { OwnerReview, RangeCut, WriterBinding } from "@admetos/contracts";
import type { RecordAddress } from "./geometry.js";
import { count, ownerRows } from "./owner-db.js";
import { classify, type Destination, type Migration } from "./owner-rows.js";
import { compare } from "./range-order.js";
import type { Schedule, SQLiteConnection } from "./storage.js";

export interface OwnerRow {
  key: string;
  value: string;
  schedule?: Schedule;
  size: number;
}

/** Call inside one source transaction. Keys of a record's lifetimes are adjacent in BINARY order. */
export function scanSplit(
  db: SQLiteConnection, parent: WriterBinding, review: OwnerReview, cut: RangeCut | undefined,
  visit: (row: OwnerRow, side: Destination) => void, maxBytes = Number.MAX_SAFE_INTEGER,
) {
  let previous: RecordAddress | undefined, matched = false;
  const distinct = { left: 0, right: 0 };
  const moving: Migration = !cut ? {} : {
    at: cut.at,
    record(point, side) {
      if (previous && !compare(previous, point)) return;
      previous = point;
      distinct[side]++;
      if (!compare(cut.at, point)) matched = true;
    },
  };
  const counts = { parent: count(db, "main") - 1, left: 0, right: 0, shared: 0 };
  if (counts.parent > review.maxRows) throw new Error("Owner exceeds reviewed row limit");
  let rows = 0, bytes = 0, sharedBytes = 0;
  for (const row of ownerRows(db, "main")) {
    if (++rows > counts.parent) throw new Error("Inconsistent source ordering");
    if (row.size > maxBytes - bytes) throw new RangeError("Owner exceeds reviewed byte limit");
    bytes += row.size;
    const side = classify(parent, row.key, row.value, row.schedule, moving);
    if (side === "shared") {
      sharedBytes += row.size;
      if (++counts.shared > review.maxSharedRows) throw new Error("Owner exceeds shared row limit");
    }
    if (side !== "right") counts.left++;
    if (side !== "left") counts.right++;
    visit(row, side);
  }
  if (rows !== counts.parent) throw new Error("Physical row count mismatch");
  if (cut && (distinct.left !== cut.leftRecords || distinct.right !== cut.rightRecords ||
      (cut.at.subject !== undefined && !matched))) throw new Error("Records do not match the reviewed range cut");
  return { counts, bytes, sharedBytes };
}
