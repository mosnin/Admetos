/**
 * Reviewed subdivision across three independently durable writer files.
 * Private Node adapter. Every RPC is an authenticated host implementation.
 */
import { canonicalJson, WriterBinding, type WriterSplit } from "@admetos/contracts";
import { freezeJson } from "./json.js";
import { insertHead, OwnerUnavailable, readChange, readMetadata } from "./owner-db.js";
import type { WriterChange } from "./owner-history.js";
import { headerKey } from "./owner-rows.js";
import type { SQLiteConnection as DB } from "./storage.js";
import {
  decision, equal, planSchema, proof, proofKey, stopSchema,
  type StoppedTransfer, type TransferOptions, type TransferPlan, type TransferSide,
} from "./transfer-facts.js";
import { fingerprint, inventory, local, metadata, reference, rowBytes, type TransferRow } from "./transfer-image.js";
import {
  advance, checked, maximumRows, page, replySchema, sessionSchema,
  type TransferAddress, type TransferExchange, type TransferRequest,
} from "./transfer-page.js";

export { activateTransfer, receiveTransfer, reserveTransferTarget } from "./transfer-target.js";
export type { TransferRow } from "./transfer-image.js";
export type { StoppedTransfer, TransferImage, TransferOptions, TransferPlan, TransferSide } from "./transfer-facts.js";
export type {
  TransferAddress, TransferCursor, TransferExchange, TransferReply, TransferRequest, TransferWindow,
} from "./transfer-page.js";

export type TransferState =
  | { readonly state: "active"; readonly binding: WriterBinding }
  | { readonly state: "stopped"; readonly transfer: StoppedTransfer }
  | { readonly state: "committed"; readonly transfer: StoppedTransfer; readonly decision: WriterSplit }
  | { readonly state: "retired"; readonly decision: WriterChange };

export interface CopyOptions {
  /** Bound the work of this invocation, including any removal of pre-copy rows. From 1 to 4,096. */
  readonly maxPages: number;
  /** Source rows per message, 1 to 1,024. Defaults to 512. Each SQLite read fetches at most 32. */
  readonly rowsPerPage?: number;
  /** For a seeded target. Reuse individual rows, compare entire windows or directly replace them. */
  readonly strategy?: "reuse" | "compare" | "replace";
}

export interface CopyReport {
  /** End of this pass. Only a complete stopped pass can be sealed. */
  readonly complete: boolean;
  /** Cumulative source and destination counts from the destination checkpoint. */
  readonly scanned: number;
  readonly rows: number;
  readonly bytes: number;
  /** Accepted pages in this invocation. Bytes count UTF-8 keys, values and queue names. */
  readonly pages: number;
  readonly sentRows: number;
  readonly sentBytes: number;
  readonly reusedRows: number;
  readonly reusedBytes: number;
  readonly trims: number;
}

/** Check the placements and limits before sharing a plan with either trusted destination. */
export function planTransfer(parent: WriterBinding, options: TransferOptions): TransferPlan {
  return freezeJson(planSchema.parse({ ...options, parent, transferVersion: 1 }));
}

function inspect(db: DB, parent: WriterBinding): TransferState {
  const raw = readMetadata(db, "main", headerKey);
  const value = JSON.parse(raw);
  if (value?.state === "stopped") {
    const result = stopSchema.safeParse(value.transfer);
    if (!result.success || !equal(result.data.plan.parent, parent) ||
        raw !== canonicalJson({ state: "stopped", transfer: result.data })) throw new OwnerUnavailable();
    return freezeJson({ state: "stopped", transfer: result.data } as const);
  }
  const change = readChange(db, parent);
  if (!change) return freezeJson({ state: "active", binding: parent } as const);
  if ("splitVersion" in change) {
    const transfer = proof(db, "main", change);
    if (transfer) return freezeJson({ state: "committed", transfer, decision: change } as const);
  }
  return freezeJson({ state: "retired", decision: change } as const);
}

/** Read the original file after an interruption. An unrelated retirement never grants release. */
export function inspectTransfer(db: DB, expected: WriterBinding): TransferState {
  const parent = WriterBinding.parse(expected);
  return local(db, "read", () => inspect(db, parent));
}

/**
 * Stop ingress, refreshes and schedulers, drain claims and back up the tree first.
 * The same review can recover an existing stop. A new stop always gets a fresh attempt id.
 */
export function stopTransfer(db: DB, approved: TransferPlan): StoppedTransfer {
  const plan = planSchema.parse(approved);
  return local(db, "write", () => {
    const prior = inspect(db, plan.parent);
    if (prior.state === "stopped" && equal(prior.transfer.plan, plan)) return prior.transfer;
    if (prior.state !== "active") throw new OwnerUnavailable();
    const totals = inventory(db, plan);
    const transfer = freezeJson(stopSchema.parse({
      plan, ...totals, attempt: crypto.randomUUID(), stoppedAt: new Date().toISOString(),
    }));
    metadata(db, { state: "stopped", transfer });
    return transfer;
  });
}

/** Cancel exactly this stop. Retain both inert target files until the source outcome is certain. */
export function cancelTransfer(db: DB, approved: StoppedTransfer): void {
  const transfer = stopSchema.parse(approved);
  local(db, "write", () => {
    const state = inspect(db, transfer.plan.parent);
    if (state.state !== "stopped" || !equal(state.transfer, transfer)) throw new OwnerUnavailable();
    metadata(db, transfer.plan.parent);
  });
}

async function exchange(send: TransferExchange, request: TransferRequest) {
  const result = replySchema.parse(await send(request.slot, freezeJson(request)));
  if (result.slot !== request.slot || result.session !== request.session) throw new OwnerUnavailable();
  return result;
}

/**
 * Advance one private copy. With a plan, this seeds a non-authoritative image while the parent
 * can still serve. With a stopped transfer, this verifies or replaces every interval, including
 * holes and the open tail. Restart by calling again with the same approved session and side.
 */
export async function copyTransfer(
  db: DB, approved: TransferPlan | StoppedTransfer, side: TransferSide, send: TransferExchange, options: CopyOptions,
): Promise<CopyReport> {
  const { maxPages, rowsPerPage = 512, strategy = "reuse" } = options;
  if (!["reuse", "compare", "replace"].includes(strategy)) throw new TypeError("Unexpected transfer strategy");
  if (!Number.isSafeInteger(maxPages) || maxPages < 1 || maxPages > 4096 ||
      !Number.isSafeInteger(rowsPerPage) || rowsPerPage < 1 || rowsPerPage > maximumRows) {
    throw new RangeError("Expected bounded copy options");
  }
  if (side !== "left" && side !== "right") throw new TypeError("Expected a writer side");
  const session = freezeJson(sessionSchema.parse(approved));
  const plan = "plan" in session ? session.plan : session;
  const expected = canonicalJson("plan" in session ? { state: "stopped", transfer: session } : plan.parent);
  const requireSource = () => {
    if (readMetadata(db, "main", headerKey) !== expected) throw new OwnerUnavailable();
  };
  local(db, "read", requireSource);
  const address: TransferAddress = { transferVersion: 1, slot: plan[side], session: fingerprint(session) };
  const first = await exchange(send, { ...address, kind: "start" });
  const cost = { pages: 0, sentRows: 0, sentBytes: 0, reusedRows: 0, reusedBytes: 0, trims: 0 };
  if (first.kind === "sealed" && "plan" in session) {
    return Object.freeze({ complete: true, scanned: session.counts.parent, rows: session[side].rows,
                           bytes: session[side].bytes, ...cost });
  }
  if (first.kind !== "position" || (first.seeded && !("plan" in session))) throw new OwnerUnavailable();
  let cursor = checked(plan, first.cursor);
  for (let i = 0; i < maxPages && cursor.after !== null; i++) {
    const after = cursor.after;
    const { window, rows } = local(db, "read", () => {
      requireSource();
      return page(db, plan, side, after, rowsPerPage);
    });
    const next = advance(plan, cursor, window);
    let content: (TransferRow | number)[] | undefined = rows;
    if (first.seeded && strategy !== "replace") {
      const kind = strategy === "compare" ? "compare" : "match";
      const response = await exchange(send, { ...address, kind, window });
      if (response.kind === "trimmed") { cost.trims++; continue; }
      if (response.kind === "accepted") content = undefined;
      else if (kind === "match" && response.kind === "basis") {
        const positions = new Map(response.references.map((id, index) => [id, index]));
        if (positions.size !== response.references.length || positions.size > (window.limit ?? 32)) {
          throw new TypeError("Invalid transfer basis");
        }
        content = rows.map(row => positions.get(reference(row)) ?? row);
      } else if (kind !== "compare" || response.kind !== "different") throw new OwnerUnavailable();
    }
    let sentRows = 0, sentBytes = 0;
    if (content) {
      const request: TransferRequest = content === rows ? { ...address, kind: "replace", window, rows } :
        { ...address, kind: "patch", window, rows: content };
      const reply = await exchange(send, request);
      if (reply.kind === "trimmed" && first.seeded) { cost.trims++; continue; }
      if (reply.kind !== "accepted") throw new OwnerUnavailable();
      for (const row of content) {
        if (typeof row !== "number") { sentRows++; sentBytes += rowBytes(row); }
      }
    }
    cost.sentRows += sentRows;
    cost.sentBytes += sentBytes;
    cost.reusedRows += window.image.rows - sentRows;
    cost.reusedBytes += window.image.bytes - sentBytes;
    cursor = next;
    cost.pages++;
  }
  return Object.freeze({ complete: cursor.after === null, scanned: cursor.scanned, rows: cursor.rows, bytes: cursor.bytes, ...cost });
}

/**
 * Ask both named destinations for durable promises, then retire this source once.
 * Never release either writer from these replies. Resolve a lost commit from inspectTransfer.
 */
export async function commitTransfer(
  db: DB, approved: StoppedTransfer, send: TransferExchange,
): Promise<WriterSplit> {
  const transfer = freezeJson(stopSchema.parse(approved));
  const { plan } = transfer;
  function recover(state: TransferState) {
    if (state.state === "committed" && equal(state.transfer, transfer)) return state.decision;
    if (state.state !== "stopped" || !equal(state.transfer, transfer)) throw new OwnerUnavailable();
  }
  const prior = recover(inspectTransfer(db, plan.parent));
  if (prior) return prior;
  const session = fingerprint(transfer);
  await Promise.all([plan.left, plan.right].map(async slot => {
    const response = await exchange(send, { transferVersion: 1, slot, session, kind: "seal" });
    if (response.kind !== "sealed") throw new OwnerUnavailable();
  }));
  return local(db, "write", () => {
    const existing = recover(inspect(db, plan.parent));
    if (existing) return existing;
    // Verify again under the final source lock. No host callback while this decision is pending.
    if (!equal(transfer, { ...transfer, ...inventory(db, plan) })) throw new Error("Stopped source changed");
    const change = decision(transfer, new Date().toISOString());
    db.exec("DELETE FROM main.admetos_sdk_v1");
    insertHead(db, "main", change);
    db.prepare("INSERT INTO main.admetos_sdk_v1(k,v) VALUES (?,?)").run(proofKey, canonicalJson(transfer));
    return change;
  });
}
