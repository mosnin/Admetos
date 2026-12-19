// Adapted from Atrium (Apache-2.0), mosnin/agentic-dataroom@aec71af — modified for Candor
/**
 * The disclosure log over D1 (ADR 0078 decision 6). One chain per org in
 * `disclosure_log`, which refuses UPDATE and DELETE; signed heads in
 * `log_anchors`.
 *
 * Changes from Atrium's serialiser (`apps/api/src/guard.ts`):
 * - Appends are serialised per org by an in-isolate queue (`LogWriter`,
 *   which the `DisclosureLog` Durable Object will hold), and are also safe
 *   without it: the insert names its `seq`, the primary key `(org_id, seq)`
 *   refuses a second row at the same place, and the loser re-reads the head
 *   and tries again. Two writers can never fork the chain.
 * - An append can carry other statements that commit in the same D1 batch
 *   (an erasure and its log entry land together or not at all).
 * - Entries are checked by `assertLoggable` before anything is written.
 * - Verification reads a bounded `seq` range, starts from the stored hash
 *   before it, and checks the latest anchor inside the range.
 * - `anchorLog` signs the head when it moved.
 */
import { canonicalJson } from "@admetos/contracts";
import {
  GENESIS,
  MAX_VERIFY,
  assertLoggable,
  chainEntry,
  signAnchor,
  verifyAnchor,
  verifySegment,
  type Anchor,
  type ChainedEntry,
  type LogEntry,
  type LogInput,
} from "./core/audit.js";
import { iso } from "./ids.js";

const MAX_ATTEMPTS = 8;

export interface AppendOptions {
  now: number;
  /** The `admetos-receipt-id` of the agent call that caused this, kept as a reference; never used to authorize. */
  receiptId?: string;
  /** Statements that must commit together with the entry. */
  with?: D1PreparedStatement[];
}

async function head(db: D1Database, org: string): Promise<{ seq: number; hash: string }> {
  const row = await db.prepare("SELECT seq, hash FROM disclosure_log WHERE org_id = ? ORDER BY seq DESC LIMIT 1").bind(org).first<{ seq: number; hash: string }>();
  return row ?? { seq: 0, hash: GENESIS };
}

const isConflict = (err: unknown) => /UNIQUE|PRIMARY KEY|constraint failed/i.test(String((err as Error)?.message ?? err));

/** Append one entry to `org`'s chain. Returns its seq and hash. */
export async function appendLog(db: D1Database, org: string, input: LogInput, opts: AppendOptions): Promise<{ seq: number; hash: string }> {
  assertLoggable(input);
  if (opts.receiptId !== undefined && !/^[A-Za-z0-9_.:-]{1,200}$/.test(opts.receiptId)) throw new Error("malformed receipt id");
  for (let attempt = 1; ; attempt++) {
    const h = await head(db, org);
    const entry: LogEntry = { ...input, seq: h.seq + 1, at: iso(opts.now), ...(opts.receiptId ? { receipt: opts.receiptId } : {}) };
    const c = await chainEntry(h.hash, entry);
    const insert = db
      .prepare("INSERT INTO disclosure_log (org_id, seq, prev_hash, hash, entry_json, receipt_id, at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(org, entry.seq, c.prevHash, c.hash, canonicalJson(entry), opts.receiptId ?? null, entry.at);
    try {
      await db.batch([insert, ...(opts.with ?? [])]);
      return { seq: entry.seq, hash: c.hash };
    } catch (err) {
      if (!isConflict(err) || attempt >= MAX_ATTEMPTS) throw err;
    }
  }
}

/**
 * Serialises one org's appends inside an isolate, as Atrium's Guard did:
 * the next append starts only when the last one settled, so concurrent
 * appends in one Durable Object never race for the head.
 */
export class LogWriter {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly db: D1Database,
    private readonly org: string,
  ) {}

  append(input: LogInput, opts: AppendOptions): Promise<{ seq: number; hash: string }> {
    const run = this.queue.then(() => appendLog(this.db, this.org, input, opts));
    this.queue = run.catch(() => undefined);
    return run;
  }
}

interface Row {
  seq: number;
  prev_hash: string;
  hash: string;
  entry_json: string;
  receipt_id: string | null;
}

function toChained(r: Row): ChainedEntry {
  const entry = JSON.parse(r.entry_json) as LogEntry;
  // The receipt column must say what the hashed entry says.
  if ((entry.receipt ?? null) !== r.receipt_id) (entry as { receipt?: string }).receipt = r.receipt_id ?? "(column differs)";
  return { entry, prevHash: r.prev_hash, hash: r.hash };
}

/** Entries `from`..`to` inclusive, at most `MAX_VERIFY`. */
export async function readLog(db: D1Database, org: string, from: number, to: number): Promise<ChainedEntry[]> {
  const last = Math.min(to, from + MAX_VERIFY - 1);
  const { results } = await db
    .prepare("SELECT seq, prev_hash, hash, entry_json, receipt_id FROM disclosure_log WHERE org_id = ? AND seq >= ? AND seq <= ? ORDER BY seq")
    .bind(org, from, last)
    .all<Row>();
  return results.map(toChained);
}

export interface AnchorRow extends Anchor {
  at: string;
}

async function latestAnchor(db: D1Database, org: string, atOrBelow?: number): Promise<AnchorRow | null> {
  const row = await db
    .prepare(`SELECT seq, head_hash, sig, kid, at FROM log_anchors WHERE org_id = ?${atOrBelow === undefined ? "" : " AND seq <= ?"} ORDER BY seq DESC LIMIT 1`)
    .bind(...(atOrBelow === undefined ? [org] : [org, atOrBelow]))
    .first<{ seq: number; head_hash: string; sig: string; kid: string; at: string }>();
  return row ? { org, seq: row.seq, headHash: row.head_hash, sig: row.sig, kid: row.kid, at: row.at } : null;
}

export interface VerifyReport {
  ok: boolean;
  from: number;
  to: number;
  head: { seq: number; hash: string } | null;
  /** The latest anchor at or below `to`, and whether it signs and matches the chain. */
  anchor: { seq: number; kid: string; ok: boolean } | null;
  firstBad?: number;
  reason?: string;
  /** Where the next page starts when the range was cut at `MAX_VERIFY`. */
  next?: number;
}

/**
 * Verify `from`..`to` (inclusive; `to` defaults to the head). Reads at most
 * `MAX_VERIFY` entries plus the one before the range; a longer range comes
 * back with `next`. `verifyKeys` maps anchor key ids to public keys.
 */
export async function verifyLog(
  db: D1Database,
  org: string,
  range: { from?: number; to?: number },
  verifyKeys: ReadonlyMap<string, CryptoKey>,
): Promise<VerifyReport> {
  const top = await head(db, org);
  const from = Math.max(1, Math.trunc(range.from ?? 1));
  const wanted = Math.min(top.seq, Math.trunc(range.to ?? top.seq));
  if (wanted < from) return { ok: true, from, to: wanted, head: null, anchor: null };
  const to = Math.min(wanted, from + MAX_VERIFY - 1);
  let before = { seq: 0, hash: GENESIS };
  if (from > 1) {
    const prev = await db.prepare("SELECT seq, hash FROM disclosure_log WHERE org_id = ? AND seq = ?").bind(org, from - 1).first<{ seq: number; hash: string }>();
    if (!prev) return { ok: false, from, to, head: null, anchor: null, firstBad: from - 1, reason: "the entry before the range is missing" };
    before = prev;
  }
  const rows = await readLog(db, org, from, to);
  const seg = await verifySegment(before, rows);
  const page = to < wanted ? { next: to + 1 } : {};
  if (!seg.ok) return { ok: false, from, to, head: null, anchor: null, firstBad: seg.firstBad, reason: seg.reason, ...page };
  if (seg.head.seq !== to) return { ok: false, from, to, head: seg.head, anchor: null, firstBad: seg.head.seq + 1, reason: "entries missing at the end of the range", ...page };

  let anchor: VerifyReport["anchor"] = null;
  const a = await latestAnchor(db, org, to);
  if (a && a.seq >= from - 1) {
    const atSeq = a.seq === before.seq ? before.hash : rows.find((r) => r.entry.seq === a.seq)?.hash;
    const key = verifyKeys.get(a.kid);
    const ok = atSeq === a.headHash && key !== undefined && (await verifyAnchor(key, a));
    anchor = { seq: a.seq, kid: a.kid, ok };
    if (!ok) return { ok: false, from, to, head: seg.head, anchor, firstBad: a.seq, reason: "the anchor does not match the chain or its signature", ...page };
  }
  return { ok: true, from, to, head: seg.head, anchor, ...page };
}

/**
 * Sign `org`'s head into an anchor when it moved since the last one.
 * Returns the new anchor, or null when there was nothing to sign.
 * Publishing it as `disclosure_log.anchored` is the caller's (outbox) job.
 */
export async function anchorLog(db: D1Database, org: string, signer: { kid: string; key: CryptoKey }, now: number): Promise<Anchor | null> {
  const h = await head(db, org);
  if (h.seq === 0) return null;
  const last = await latestAnchor(db, org);
  if (last && last.seq >= h.seq) return null;
  const a = await signAnchor(signer.key, { org, seq: h.seq, headHash: h.hash, kid: signer.kid });
  try {
    await db
      .prepare("INSERT INTO log_anchors (org_id, seq, head_hash, sig, kid, at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(org, a.seq, a.headHash, a.sig, a.kid, iso(now))
      .run();
  } catch (err) {
    if (isConflict(err)) return null; // another run anchored this head
    throw err;
  }
  return a;
}
