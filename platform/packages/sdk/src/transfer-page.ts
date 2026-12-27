/** Private, versioned messages for exactly one destination at a time. */
import * as z from "zod";
import { ownerRows } from "./owner-db.js";
import { classify, headerKey } from "./owner-rows.js";
import type { SQLiteConnection as DB } from "./storage.js";
import {
  amount, digest, idSchema, imageSchema, planSchema, stopSchema,
  type TransferImage, type TransferPlan, type TransferSide,
} from "./transfer-facts.js";
import { image, tuple, type TransferRow } from "./transfer-image.js";

export const maximumRows = 1024;
const chunk = 32;
// Allow two 4 KiB keys (up to six bytes per escaped byte) and a short
// envelope inside the 2 MiB transport limit. One permitted row always fits.
export const payloadLimit = 2_000_000;

export interface TransferCursor {
  /** Exclusive. Empty string starts a pass. Null closes the final, unbounded interval. */
  readonly after: string | null;
  readonly scanned: number;
  readonly sourceBytes: number;
  readonly shared: number;
  readonly rows: number;
  readonly bytes: number;
}

export interface TransferWindow {
  readonly after: string;
  readonly through: string | null;
  /** Omission uses the original bound of 32. Larger frames require both endpoints to support them. */
  readonly limit?: number;
  readonly scanned: number;
  readonly sourceBytes: number;
  readonly shared: number;
  readonly image: TransferImage;
}

export interface TransferAddress {
  readonly transferVersion: 1;
  readonly slot: string;
  readonly session: string;
}

export type TransferRequest = TransferAddress & (
  | { readonly kind: "start" | "seal" }
  | { readonly kind: "compare" | "match"; readonly window: TransferWindow }
  | { readonly kind: "replace"; readonly window: TransferWindow; readonly rows: TransferRow[] }
  | { readonly kind: "patch"; readonly window: TransferWindow; readonly rows: (number | TransferRow)[] }
);

export type TransferReply = TransferAddress & (
  | { readonly kind: "basis"; readonly references: string[] }
  | { readonly kind: "position"; readonly cursor: TransferCursor; readonly seeded: boolean }
  | { readonly kind: "accepted" | "trimmed" | "different" | "sealed" }
);

/** An authenticated round trip to exactly one pinned file. A failed call can have committed. */
export type TransferExchange = (slot: string, request: TransferRequest) => Promise<unknown>;

const field = (max: number, min: number) => z.string().min(min).max(max)
  .refine(s => !/[\u0000\ud800-\udfff]/u.test(s) && Buffer.byteLength(s) <= max);
const key = field(4096, 1).refine(s => s !== headerKey);
const start = z.union([key, z.literal("")]);
const row = z.tuple([key, field(262144, 0), field(4096, 1).nullable(), amount.nullable()])
  .refine(([, , queue, at]) => (queue === null) === (at === null));
const address = { transferVersion: z.literal(1), slot: idSchema, session: digest };
const windowSchema: z.ZodType<TransferWindow> = z.strictObject({
  after: start, through: key.nullable(), limit: amount.min(chunk + 1).max(maximumRows).optional(),
  scanned: amount.max(maximumRows), sourceBytes: amount,
  shared: amount.max(maximumRows), image: imageSchema,
});

export const sessionSchema = z.union([planSchema, stopSchema]);
export const cursorSchema: z.ZodType<TransferCursor> = z.strictObject({
  after: start.nullable(), scanned: amount, sourceBytes: amount, shared: amount, rows: amount, bytes: amount,
});
export const requestSchema: z.ZodType<TransferRequest> = z.discriminatedUnion("kind", [
  z.strictObject({ ...address, kind: z.enum(["start", "seal"]) }),
  z.strictObject({ ...address, kind: z.enum(["compare", "match"]), window: windowSchema }),
  z.strictObject({ ...address, kind: z.literal("replace"), window: windowSchema, rows: z.array(row).max(maximumRows) }),
  z.strictObject({ ...address, kind: z.literal("patch"), window: windowSchema,
                   rows: z.array(z.union([amount.max(maximumRows - 1), row])).max(maximumRows) }),
]);
export const replySchema: z.ZodType<TransferReply> = z.discriminatedUnion("kind", [
  z.strictObject({ ...address, kind: z.literal("basis"),
                   references: z.array(z.string().regex(/^[A-Za-z0-9_-]{43}$/)).max(maximumRows) }),
  z.strictObject({ ...address, kind: z.literal("position"), cursor: cursorSchema, seeded: z.boolean() }),
  z.strictObject({ ...address, kind: z.enum(["accepted", "trimmed", "different", "sealed"]) }),
]);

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
