/** An inert writer at a previously reserved private file. No remote calls inside local transactions. */
import * as z from "zod";
import { canonicalJson, type WriterBinding } from "@admetos/contracts";
import { freezeJson } from "./json.js";
import {
  assertSchema, count, dedicated, objects, OwnerUnavailable, ownerRows, readMetadata, requireJournal, requireUtf8, write,
} from "./owner-db.js";
import { classify, headerKey } from "./owner-rows.js";
import { storageSchema } from "./sqlite-schema.js";
import type { SQLiteConnection as DB } from "./storage.js";
import {
  StoppedTransfer as stopSchema, TransferCursor as cursorSchema, TransferRequest as requestSchema,
  TransferSession as sessionSchema, TransferSlot as idSchema, TransferState, transferChild as child,
  transferLimits, type StoppedTransfer, type TransferAddress, type TransferPlan, type TransferReply,
  type TransferRow, type TransferSide, type TransferWindow,
} from "@admetos/contracts/writer-transfer";
import { equal } from "./transfer-facts.js";
import { fingerprint, image, local, metadata, reference, sideOf, tuple, verifyTarget } from "./transfer-image.js";
import { advance, before, checked, startCursor } from "./transfer-page.js";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const { baseRows, maxPayloadBytes: payloadLimit } = transferLimits;
const identity = { targetVersion: z.literal(1), slot: idSchema };
const target = z.discriminatedUnion("state", [
  z.strictObject({ ...identity, state: z.literal("reserved") }),
  z.strictObject({
    ...identity, state: z.enum(["seeding", "copying"]), session: digest, plan: digest,
    seeded: z.boolean(), cursor: cursorSchema,
  }),
  z.strictObject({ ...identity, state: z.literal("sealed"), session: digest }),
]);
type State = z.infer<typeof target>;

function readTarget(db: DB): State {
  const raw = readMetadata(db, "main", headerKey);
  const state = target.safeParse(JSON.parse(raw));
  if (!state.success || raw !== canonicalJson(state.data)) throw new OwnerUnavailable();
  return state.data;
}

/** Mint the future writer UUID once on this file. Repeat only to recover a lost reservation reply. */
export function reserveTransferTarget(db: DB): string {
  dedicated(db);
  return write(db, () => {
    requireJournal(db, "main");
    requireUtf8(db);
    if (objects(db, "main").length) {
      assertSchema(db, "main");
      const state = readTarget(db);
      if (state.state !== "reserved" || count(db, "main") !== 1) throw new OwnerUnavailable();
      return state.slot;
    }
    const slot = crypto.randomUUID();
    for (const sql of storageSchema("main")) db.exec(sql);
    const head = canonicalJson({ targetVersion: 1, slot, state: "reserved" });
    db.prepare("INSERT INTO main.admetos_sdk_v1(k,v) VALUES (?,?)").run(headerKey, head);
    return slot;
  });
}

function start(db: DB, state: State, address: TransferAddress, plan: TransferPlan, stopped: boolean): TransferReply {
  const { session, slot } = address;
  if (state.state === "reserved" || (state.state === "seeding" && stopped)) {
    const seeded = state.state === "seeding";
    const planId = fingerprint(plan);
    if (seeded && state.plan !== planId) throw new OwnerUnavailable();
    const cursor = startCursor();
    metadata(db, { targetVersion: 1, slot, state: stopped ? "copying" : "seeding", plan: planId, session, cursor, seeded });
    return { ...address, kind: "position", seeded, cursor };
  }
  if (state.session !== session) throw new OwnerUnavailable();
  if (state.state === "sealed") return { ...address, kind: "sealed" };
  return { ...address, kind: "position", seeded: state.seeded, cursor: checked(plan, state.cursor) };
}

/** A target interval can contain many obsolete rows, even when the source is empty. */
function previousRows(db: DB, window: TransferWindow) {
  const rows: TransferRow[] = [];
  let bytes = 0;
  for (const row of ownerRows(db, "main", window.after, window.through)) {
    if (rows.length === (window.limit ?? baseRows) || row.size > payloadLimit - bytes) {
      // Each local commit removes a bounded prefix. The transfer cursor stays
      // put until the entire replacement interval has been checked.
      const remove = db.prepare("DELETE FROM main.admetos_sdk_v1 WHERE k=?");
      for (const [key] of rows) remove.run(key);
      return undefined;
    }
    bytes += row.size;
    rows.push(tuple(row));
  }
  return rows;
}

function replace(
  db: DB, plan: TransferPlan, side: TransferSide, window: TransferWindow,
  previous: TransferRow[], rows: (TransferRow | number)[],
) {
  const binding = child(plan, side);
  const received = image();
  const keep = new Set<number>();
  let priorKey = window.after, shared = 0, bytes = 0, last = -1;
  for (const item of rows) {
    let row: TransferRow;
    if (typeof item === "number") {
      if (item <= last || item >= previous.length) throw new Error("Unexpected transfer reference");
      keep.add(item);
      last = item;
      row = previous[item]!;
    } else row = item;
    const [key, value, queue, at] = row;
    bytes += Buffer.byteLength(JSON.stringify(row)) + 1;
    if (bytes > payloadLimit || !before(priorKey, key) ||
        (window.through !== null && before(window.through, key))) throw new Error("Unexpected transfer row");
    const schedule = queue === null ? undefined : { queue, at: at! };
    if (classify(binding, key, value, schedule, {}) === "shared") shared++;
    priorKey = key;
    received.add(row);
  }
  // Interpret positions only in the current transaction. Prove the entire
  // reconstructed image against this window before changing any existing row.
  if (shared !== window.shared || !equal(received.finish(), window.image)) throw new Error("Transfer page mismatch");
  const remove = db.prepare("DELETE FROM main.admetos_sdk_v1 WHERE k=?");
  for (const [i, [key]] of previous.entries()) if (!keep.has(i)) remove.run(key);
  const plain = db.prepare("INSERT INTO main.admetos_sdk_v1(k,v) VALUES (?,?)");
  const due = db.prepare("INSERT INTO main.admetos_sdk_v1(k,v,queue,at) VALUES (?,?,?,?)");
  for (const item of rows) {
    if (typeof item === "number") continue;
    const [key, value, queue, at] = item;
    if (queue === null) plain.run(key, value);
    else due.run(key, value, queue, at!);
  }
}

/**
 * Private RPC handler at one destination. Pin slot and session from authenticated, reviewed host state.
 * Enforce a 2 MiB byte limit before JSON parsing. Never accept a path or authority from the message.
 */
export function receiveTransfer(
  db: DB, slot: string, approved: TransferPlan | StoppedTransfer, input: unknown,
): TransferReply {
  const session = sessionSchema.parse(approved);
  const stop = "plan" in session ? session : undefined;
  const plan = "plan" in session ? session.plan : session;
  const side = sideOf(plan, slot);
  const request = requestSchema.parse(input);
  const address: TransferAddress = { transferVersion: 1, slot, session: fingerprint(session) };
  if (request.session !== address.session || request.slot !== slot) throw new OwnerUnavailable();
  return local(db, "write", () => {
    const state = readTarget(db);
    if (state.slot !== slot) throw new OwnerUnavailable();
    if (request.kind === "start") return start(db, state, address, plan, !!stop);
    if (state.state === "reserved" || state.session !== request.session) throw new OwnerUnavailable();
    if (request.kind === "seal") {
      if (!stop || state.state === "seeding" || (state.state === "copying" &&
          (state.cursor.after !== null || state.cursor.scanned !== stop.counts.parent ||
           state.cursor.sourceBytes !== stop.bytes || state.cursor.shared !== stop.counts.shared ||
           state.cursor.rows !== stop[side].rows || state.cursor.bytes !== stop[side].bytes))) {
        throw new Error("Complete the stopped transfer first");
      }
      verifyTarget(db, stop, side);
      if (state.state !== "sealed") metadata(db, { targetVersion: 1, slot, state: "sealed", session: request.session });
      return { ...address, kind: "sealed" };
    }
    if (state.state === "sealed" || !("window" in request)) throw new OwnerUnavailable();
    const cursor = advance(plan, state.cursor, request.window);
    if ((!state.seeded || !stop) && request.kind !== "replace") throw new OwnerUnavailable();
    const previous = state.seeded ? previousRows(db, request.window) : [];
    if (!previous) return { ...address, kind: "trimmed" };
    if (request.kind === "replace" || request.kind === "patch") {
      replace(db, plan, side, request.window, previous, request.rows);
    } else {
      const current = image();
      for (const row of previous) current.add(row);
      if (!equal(current.finish(), request.window.image)) {
        if (request.kind === "match") return { ...address, kind: "basis", references: previous.map(reference) };
        return { ...address, kind: "different" };
      }
    }
    metadata(db, { ...state, cursor });
    return { ...address, kind: "accepted" };
  });
}

/**
 * Read the permanent decision from the original source on a trusted channel.
 * Re-read this file before opening. No amount of elapsed time can grant release.
 */
export async function activateTransfer(
  db: DB, slot: string, approved: StoppedTransfer, read: (parent: WriterBinding) => Promise<unknown>,
): Promise<WriterBinding> {
  const stop = freezeJson(stopSchema.parse(approved));
  const side = sideOf(stop.plan, slot);
  const binding = freezeJson(child(stop.plan, side));
  const result = TransferState.safeParse(await read(stop.plan.parent));
  if (!result.success || result.data.state !== "committed" || !equal(result.data.transfer, stop)) throw new OwnerUnavailable();
  return local(db, "write", () => {
    if (readMetadata(db, "main", headerKey) === canonicalJson(binding)) return binding;
    const state = readTarget(db);
    if (state.slot !== slot || state.state !== "sealed" || state.session !== fingerprint(stop)) throw new OwnerUnavailable();
    verifyTarget(db, stop, side);
    metadata(db, binding);
    return binding;
  });
}
