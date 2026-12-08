import type { QueueMessage } from "./app.js";

/**
 * Transactional outbox. Publish writes an outbox row in the same D1 batch as
 * the event, so an accepted event always has a pending fan-out on record.
 * A row is leased (`claimed_until`) by whoever is sending it: the publishing
 * request holds the first lease from the insert itself, the cron takes
 * expired ones. That keeps the request and the cron from both enqueuing a row
 * in the normal case. A crash between the queue send and marking the row sent
 * re-sends it after the lease; consumers dedupe on event id.
 */
export const OUTBOX_LEASE_MS = 60_000;
const DRAIN_BATCH = 100;
const DRAIN_MAX_BATCHES = 10;
/** Sent rows are kept this long, then pruned; the event itself is never touched. */
export const OUTBOX_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const PRUNE_BATCH = 500;
const PRUNE_MAX_BATCHES = 10;

export type OutboxKey = { orgid: string; event_id: string };

/**
 * The statement that goes into the publish batch, right after the event insert.
 * A row is written only for an event received by this publish: an event that
 * was already stored earlier gets none, even after its old outbox row was
 * pruned, so a late duplicate publish never fans out twice; and an event the
 * insert skipped (a repeated idempotency key, ADR 0024) gets none either.
 */
export function outboxInsert(db: D1Database, orgid: string, eventId: string, now: number): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO outbox (orgid, event_id, created_at, claimed_until)
       SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM events WHERE orgid = ? AND id = ? AND received_at >= ?)
       ON CONFLICT (orgid, event_id) DO NOTHING`,
    )
    .bind(orgid, eventId, now, now + OUTBOX_LEASE_MS, orgid, eventId, now);
}

/** Enqueue fan-out for rows this caller has leased, then mark them sent. Throws if the queue send fails. */
export async function sendOutbox(db: D1Database, queue: Queue<QueueMessage>, rows: OutboxKey[], now: number): Promise<void> {
  if (!rows.length) return;
  await queue.sendBatch(rows.map((r) => ({ body: { kind: "fanout", orgid: r.orgid, id: r.event_id } satisfies QueueMessage })));
  await db.batch(
    rows.map((r) =>
      db.prepare("UPDATE outbox SET sent_at = ? WHERE orgid = ? AND event_id = ? AND sent_at IS NULL").bind(now, r.orgid, r.event_id),
    ),
  );
}

/** Cron: lease every unsent row whose lease has lapsed and send it. Returns how many were sent. */
export async function drainOutbox(db: D1Database, queue: Queue<QueueMessage>, now: () => number): Promise<number> {
  let sent = 0;
  for (let i = 0; i < DRAIN_MAX_BATCHES; i++) {
    const t = now();
    const { results } = await db
      .prepare(
        `UPDATE outbox SET claimed_until = ?
         WHERE rowid IN (SELECT rowid FROM outbox WHERE sent_at IS NULL AND claimed_until <= ? ORDER BY claimed_until LIMIT ?)
         RETURNING orgid, event_id`,
      )
      .bind(t + OUTBOX_LEASE_MS, t, DRAIN_BATCH)
      .all<OutboxKey>();
    if (!results.length) break;
    await sendOutbox(db, queue, results, t);
    sent += results.length;
    if (results.length < DRAIN_BATCH) break;
  }
  return sent;
}

/** Cron: delete rows sent before the retention window. Unsent rows are never pruned. Returns how many were deleted. */
export async function pruneOutbox(db: D1Database, now: number): Promise<number> {
  let deleted = 0;
  for (let i = 0; i < PRUNE_MAX_BATCHES; i++) {
    const r = await db
      .prepare(
        `DELETE FROM outbox WHERE rowid IN
         (SELECT rowid FROM outbox WHERE sent_at IS NOT NULL AND sent_at < ? ORDER BY sent_at LIMIT ?)`,
      )
      .bind(now - OUTBOX_RETENTION_MS, PRUNE_BATCH)
      .run();
    const n = r.meta.changes ?? 0;
    deleted += n;
    if (n < PRUNE_BATCH) break;
  }
  return deleted;
}
