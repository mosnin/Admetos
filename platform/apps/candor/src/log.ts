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
 * - An append can be guarded (`guard`): the entry and its statements land
 *   only while a condition holds, read in the same transaction, so a
 *   decision made twice is logged once.
 * - Retention (`pruneLog`) removes a prefix older than the workspace's
 *   retention, never the head, and records where it stopped in the
 *   append-only `log_prunes`; verification then starts from the first entry
 *   kept, and accepts the missing prefix only when a prune names exactly
 *   that entry and hash.
 * - A chain shorter than any signed anchor fails verification: entries cut
 *   from the end are detected even when nothing after them remains.
 * - An owner's or admin's export (`exportLog`) pages through the whole chain
 *   with its hashes and anchors, and is itself logged (`log.exported`).
 */
import { canonicalJson, ReceiptId } from "@admetos/contracts";
import {
  GENESIS,
  MAX_VERIFY,
  assertLoggable,
  chainEntry,
  signAnchor,
  verifyAnchor,
  verifySegment,
  type Actor,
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
  /**
   * An SQL condition (with its own bound values) read in the same transaction
   * as the insert: false, and the entry is not written. Guard the `with`
   * statements on the same condition, and put the change it watches last.
   */
  guard?: { sql: string; args: (string | number)[] };
}

async function head(db: D1Database, org: string): Promise<{ seq: number; hash: string }> {
  const row = await db.prepare("SELECT seq, hash FROM disclosure_log WHERE org_id = ? ORDER BY seq DESC LIMIT 1").bind(org).first<{ seq: number; hash: string }>();
  return row ?? { seq: 0, hash: GENESIS };
}

const isConflict = (err: unknown) => /UNIQUE|PRIMARY KEY|constraint failed/i.test(String((err as Error)?.message ?? err));

/** Append one entry to `org`'s chain. Returns its seq and hash, and whether it was written (false only when `guard` did not hold). */
export async function appendLog(db: D1Database, org: string, input: LogInput, opts: AppendOptions): Promise<{ seq: number; hash: string; appended: boolean }> {
  assertLoggable(input);
  // The same shape the gateway sends and `receiptOf` accepts (contracts' ReceiptId), so a well-formed receipt never fails an append.
  if (opts.receiptId !== undefined && !ReceiptId.safeParse(opts.receiptId).success) throw new Error("malformed receipt id");
  for (let attempt = 1; ; attempt++) {
    const h = await head(db, org);
    const entry: LogEntry = { ...input, seq: h.seq + 1, at: iso(opts.now), ...(opts.receiptId ? { receipt: opts.receiptId } : {}) };
    const c = await chainEntry(h.hash, entry);
    const values = [org, entry.seq, c.prevHash, c.hash, canonicalJson(entry), opts.receiptId ?? null, entry.at];
    const insert = opts.guard
      ? db.prepare(`INSERT INTO disclosure_log (org_id, seq, prev_hash, hash, entry_json, receipt_id, at) SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${opts.guard.sql}`).bind(...values, ...opts.guard.args)
      : db.prepare("INSERT INTO disclosure_log (org_id, seq, prev_hash, hash, entry_json, receipt_id, at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(...values);
    try {
      const [first] = await db.batch([insert, ...(opts.with ?? [])]);
      const appended = Boolean((first as D1Result | undefined)?.meta.changes);
      return { seq: appended ? entry.seq : h.seq, hash: appended ? c.hash : h.hash, appended };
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

  append(input: LogInput, opts: AppendOptions): Promise<{ seq: number; hash: string; appended: boolean }> {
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

/** The workspaces whose head moved past their last anchor, and whose last anchor is older than `everyMs`. */
export async function orgsToAnchor(db: D1Database, now: number, everyMs: number, limit = 100): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT l.org_id FROM (SELECT org_id, max(seq) AS head FROM disclosure_log GROUP BY org_id) l
       LEFT JOIN (SELECT org_id, max(seq) AS seq, max(at) AS at FROM log_anchors GROUP BY org_id) a ON a.org_id = l.org_id
       WHERE a.org_id IS NULL OR (l.head > a.seq AND a.at <= ?) LIMIT ?`,
    )
    .bind(iso(now - everyMs), limit)
    .all<{ org_id: string }>();
  return results.map((r) => r.org_id);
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
  /** Entries up to this seq were removed by retention; verification started after them. */
  prunedThrough?: number;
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
  const first = await db.prepare("SELECT seq, prev_hash FROM disclosure_log WHERE org_id = ? ORDER BY seq LIMIT 1").bind(org).first<{ seq: number; prev_hash: string }>();
  // A prefix removed by retention: start at the first entry kept, from the previous hash it stores.
  const pruned = first && first.seq > 1 ? { through: first.seq - 1, prevHash: first.prev_hash } : null;
  const prunedNote = pruned ? { prunedThrough: pruned.through } : {};
  const bad = (firstBad: number, reason: string): VerifyReport => ({ ok: false, from: Math.max(1, Math.trunc(range.from ?? 1)), to: top.seq, head: null, anchor: null, firstBad, reason, ...prunedNote });

  // Entries cut from the end leave a chain shorter than an anchor that was signed over it.
  const highest = await latestAnchor(db, org);
  if (highest && highest.seq > top.seq) return bad(top.seq + 1, "the chain is shorter than a signed anchor");
  if (!first && highest) return bad(1, "the chain is shorter than a signed anchor");

  if (pruned) {
    // A missing prefix is retention only where a prune recorded exactly this end and hash.
    const mark = await db
      .prepare("SELECT through_seq, through_hash FROM log_prunes WHERE org_id = ? ORDER BY through_seq DESC LIMIT 1")
      .bind(org)
      .first<{ through_seq: number; through_hash: string }>();
    if (!mark || mark.through_seq !== pruned.through || mark.through_hash !== pruned.prevHash) return bad(1, "entries are missing at the start of the chain and no retention pass removed them");
    // An anchor signed over the last entry removed must name the hash the first kept entry chains from.
    const at = await latestAnchor(db, org, pruned.through);
    if (at && at.seq === pruned.through) {
      const key = verifyKeys.get(at.kid);
      if (at.headHash !== pruned.prevHash || key === undefined || !(await verifyAnchor(key, at))) return bad(at.seq, "the anchor does not match the chain or its signature");
    }
  }

  const from = Math.max(1, Math.trunc(range.from ?? 1), pruned ? pruned.through + 1 : 1);
  const wanted = Math.min(top.seq, Math.trunc(range.to ?? top.seq));
  if (wanted < from) return { ok: true, from, to: wanted, head: null, anchor: null, ...prunedNote };
  const to = Math.min(wanted, from + MAX_VERIFY - 1);
  let before = { seq: 0, hash: GENESIS };
  if (pruned && from === pruned.through + 1) before = { seq: pruned.through, hash: pruned.prevHash };
  else if (from > 1) {
    const prev = await db.prepare("SELECT seq, hash FROM disclosure_log WHERE org_id = ? AND seq = ?").bind(org, from - 1).first<{ seq: number; hash: string }>();
    if (!prev) return { ok: false, from, to, head: null, anchor: null, firstBad: from - 1, reason: "the entry before the range is missing" };
    before = prev;
  }
  const rows = await readLog(db, org, from, to);
  const seg = await verifySegment(before, rows);
  const page = { ...(to < wanted ? { next: to + 1 } : {}), ...prunedNote };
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
 * Retention (specs/candor.md, "Retention"): remove the oldest entries of
 * `org`'s chain that are older than `retentionDays` (365 at least), stopping
 * at the first newer entry and always keeping the head, so the chain goes on
 * and verification starts from the first entry kept. The table's trigger
 * refuses the deletion of anything newer, whatever this function computes.
 */
export async function pruneLog(db: D1Database, org: string, retentionDays: number, now: number): Promise<number> {
  const cutoff = iso(now - Math.max(365, retentionDays) * 86_400_000);
  const top = await head(db, org);
  if (top.seq === 0) return 0;
  const firstNew = await db.prepare("SELECT min(seq) AS seq FROM disclosure_log WHERE org_id = ? AND at >= ?").bind(org, cutoff).first<{ seq: number | null }>();
  const through = Math.min(top.seq - 1, (firstNew?.seq ?? top.seq + 1) - 1);
  if (through < 1) return 0;
  const last = await db.prepare("SELECT hash FROM disclosure_log WHERE org_id = ? AND seq = ? AND at < ?").bind(org, through, cutoff).first<{ hash: string }>();
  if (!last) return 0;
  // The removal and the record of where it stopped commit together: verification accepts this prefix and no other.
  const [res] = await db.batch([
    db.prepare("DELETE FROM disclosure_log WHERE org_id = ? AND seq <= ? AND at < ?").bind(org, through, cutoff),
    db.prepare("INSERT OR IGNORE INTO log_prunes (org_id, through_seq, through_hash, at) VALUES (?, ?, ?, ?)").bind(org, through, last.hash, iso(now)),
  ]);
  return (res as D1Result).meta.changes ?? 0;
}

/**
 * Sign `org`'s head into an anchor when it moved since the last one.
 * Returns the new anchor, or null when there was nothing to sign.
 * Publishing it as `disclosure_log.anchored` is the caller's (outbox) job.
 */
export async function anchorLog(
  db: D1Database,
  org: string,
  signer: { kid: string; key: CryptoKey },
  now: number,
  /** The event announcing the anchor, queued in the same batch; its id is stored on the anchor. */
  announce?: (a: Anchor) => { eventId: string; statement: D1PreparedStatement },
): Promise<Anchor | null> {
  const h = await head(db, org);
  if (h.seq === 0) return null;
  const last = await latestAnchor(db, org);
  if (last && last.seq >= h.seq) return null;
  const a = await signAnchor(signer.key, { org, seq: h.seq, headHash: h.hash, kid: signer.kid });
  const event = announce?.(a);
  try {
    await db.batch([
      db
        .prepare("INSERT INTO log_anchors (org_id, seq, head_hash, sig, kid, published_event_id, at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(org, a.seq, a.headHash, a.sig, a.kid, event?.eventId ?? null, iso(now)),
      ...(event ? [event.statement] : []),
    ]);
  } catch (err) {
    if (isConflict(err)) return null; // another run anchored this head
    throw err;
  }
  return a;
}

/** The most entries one page of an export holds. */
export const MAX_EXPORT = 1000;

export interface LogExport {
  org: string;
  from: number;
  /** The last entry on this page; `from - 1` when the page is empty. */
  to: number;
  /** The head when the page was read: the export's own entry comes after it. */
  head: number;
  entries: { seq: number; prevHash: string; hash: string; entry: LogEntry }[];
  /** Signed heads inside the page, so the page can be checked offline with the anchor keys. */
  anchors: { seq: number; headHash: string; kid: string; sig: string; at: string }[];
  /** Where the next page starts, or null when this page reached the head as it was read. */
  next: number | null;
  /** Entries up to this seq were removed by retention; the export starts after them. */
  prunedThrough?: number;
  /** The `log.exported` entry this page wrote. */
  exported: { seq: number };
}

/**
 * One page of `org`'s whole chain, for an owner's or admin's export (specs/candor.md, "Disclosure log"): the
 * entries `from`.. in order, at most `limit` (`MAX_EXPORT`), each with the hashes that chain it, and the anchors
 * inside the page. Reading is itself disclosed: a `log.exported` entry naming the range is appended before
 * anything is returned, and if the log refuses it the export fails. Paging from `next` reaches the head as it
 * stood; the export entries written on the way are in the last page or the next export.
 */
export async function exportLog(db: D1Database, org: string, actor: Actor, range: { from?: number; limit?: number }, now: number, receiptId?: string): Promise<LogExport> {
  const top = await head(db, org);
  const first = await db.prepare("SELECT seq FROM disclosure_log WHERE org_id = ? ORDER BY seq LIMIT 1").bind(org).first<{ seq: number }>();
  const prunedThrough = first && first.seq > 1 ? first.seq - 1 : 0;
  const from = Math.max(1, Math.trunc(range.from ?? 1), prunedThrough + 1);
  const limit = Math.min(MAX_EXPORT, Math.max(1, Math.trunc(range.limit ?? MAX_EXPORT)));
  const rows = from <= top.seq ? await readLog(db, org, from, Math.min(top.seq, from + limit - 1)) : [];
  const to = rows.length ? rows[rows.length - 1]!.entry.seq : from - 1;
  const { results: anchors } = await db
    .prepare("SELECT seq, head_hash, sig, kid, at FROM log_anchors WHERE org_id = ? AND seq >= ? AND seq <= ? ORDER BY seq")
    .bind(org, from, to)
    .all<{ seq: number; head_hash: string; sig: string; kid: string; at: string }>();
  const written = await appendLog(db, org, { action: "log.exported", actor, subject: "disclosure_log", data: { from, to, entries: rows.length } }, { now, ...(receiptId ? { receiptId } : {}) });
  return {
    org,
    from,
    to,
    head: top.seq,
    entries: rows.map((r) => ({ seq: r.entry.seq, prevHash: r.prevHash, hash: r.hash, entry: r.entry })),
    anchors: anchors.map((a) => ({ seq: a.seq, headHash: a.head_hash, kid: a.kid, sig: a.sig, at: a.at })),
    next: to < top.seq ? to + 1 : null,
    ...(prunedThrough ? { prunedThrough } : {}),
    exported: { seq: written.seq },
  };
}
