/** Private, versioned messages for exactly one destination at a time. */
import {
  transferLimits, type TransferCursor, type TransferPlan, type TransferRequest, type TransferRow,
  type TransferSide, type TransferWindow,
} from "@admetos/contracts/writer-transfer";
import { ownerRows } from "./owner-db.js";
import { classify } from "./owner-rows.js";
import type { SQLiteConnection as DB } from "./storage.js";
import { image, tuple } from "./transfer-image.js";

const { baseRows: chunk, maxPayloadBytes: payloadLimit } = transferLimits;

/** An authenticated round trip to exactly one pinned file. A failed call can have committed. */
export type TransferExchange = (slot: string, request: TransferRequest) => Promise<unknown>;

export function before(a: string, b: string) {
  return Buffer.compare(Buffer.from(a), Buffer.from(b)) < 0;
}

export function startCursor(): TransferCursor {
  return { after: "", scanned: 0, sourceBytes: 0, shared: 0, rows: 0, bytes: 0 };
}

export function checked(plan: TransferPlan, cursor: TransferCursor) {
  const { scanned, sourceBytes, shared, rows, bytes } = cursor;
  if (scanned > plan.review.maxRows || shared > plan.review.maxSharedRows || sourceBytes > plan.maxBytes ||
      scanned > sourceBytes || rows > scanned || rows < shared || bytes > sourceBytes || bytes < rows ||
      (cursor.after === "" && (sourceBytes !== 0 || scanned !== 0))) throw new RangeError("Invalid transfer progress");
  return cursor;
}

export function advance(plan: TransferPlan, cursor: TransferCursor, step: TransferWindow) {
  const { through, after, scanned, sourceBytes, shared, image } = step;
  if (scanned > (step.limit ?? chunk) || cursor.after !== after || (through !== null && (!scanned || !before(after, through))) ||
      scanned > sourceBytes || image.rows > scanned || image.rows < shared || image.bytes > sourceBytes) {
    throw new TypeError("Unexpected writer transfer window");
  }
  return checked(plan, {
    after: through, scanned: cursor.scanned + scanned, sourceBytes: cursor.sourceBytes + sourceBytes,
    shared: cursor.shared + shared, rows: cursor.rows + image.rows, bytes: cursor.bytes + image.bytes,
  });
}

/** Seek on the parent primary key. An interval can contain no rows for this destination. */
export function page(db: DB, plan: TransferPlan, side: TransferSide, after: string, limit: number) {
  let scanned = 0, sourceBytes = 0, shared = 0, length = 0, end = "";
  let through: string | null = null;
  const rows: TransferRow[] = [];
  const summary = image();
  for (const row of ownerRows(db, "main", after, null, Math.min(chunk, limit))) {
    const destination = classify(plan.parent, row.key, row.value, row.schedule, { at: plan.cut?.at });
    if (destination === side || destination === "shared") {
      const entry = tuple(row);
      length += Buffer.byteLength(JSON.stringify(entry)) + 1;
      if (length > payloadLimit) {
        if (!scanned) throw new RangeError("Transfer row too large");
        through = end;
        break;
      }
      summary.add(entry);
      rows.push(entry);
      if (destination === "shared") shared++;
    }
    sourceBytes += row.size;
    end = row.key;
    if (++scanned === limit) {
      through = end;
      break;
    }
  }
  const bound = limit > chunk ? { limit } : {};
  return { window: { after, through, ...bound, scanned, sourceBytes, shared, image: summary.finish() }, rows };
}
