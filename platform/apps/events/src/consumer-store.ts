import { CONSUMER_LIMITS, mayReceiveEvent, type EventEnvelope } from "@admetos/contracts";
import { logRange } from "./consumer-log.js";
import { notePullReceipts } from "./receipts.js";

export const MAX_UNACKED = CONSUMER_LIMITS.outstanding;
export const REDELIVER_BATCH = CONSUMER_LIMITS.batch;
const SCAN = 500;
const LAG_CAP = 10_000;

export type ConsumerRow = {
  id: string; orgid: string; app: string; name: string; filter: string; ack_floor: number;
  max_attempts: number; lease_ms: number; created_at: number; position_token: string; claim_time: number;
};
type Candidate = {
  seq: number; type: string; subject: string | null;
  attempts: number | null; leased_until: number | null; acked_at: number | null;
};

export function randomHex(bytes: number): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Only the candidate metadata crosses the D1 boundary. A single snapshot
 * covers the active leases, earlier put-backs and the next log window.
 * A pull rechecks the position and the floor before writing its decision. */
async function candidates(db: D1Database, c: ConsumerRow, now: number) {
  const pageOfEvents = await logRange(db, c, "seq, type, subject", SCAN);
  const [active, back, next] = await db.batch<Candidate>([
    db
      .prepare(
        `SELECT subject FROM consumer_pending
         WHERE consumer_id = ? AND acked_at IS NULL AND leased_until > 0 AND leased_until > ? LIMIT ?`,
      )
      .bind(c.id, now, MAX_UNACKED),
    db
      .prepare(
        `SELECT e.seq, e.type, e.subject, p.attempts, p.leased_until, p.acked_at
         FROM consumer_pending p JOIN events e ON e.seq = p.seq AND e.orgid = ?
         WHERE p.consumer_id = ? AND p.seq <= ? AND p.acked_at IS NULL ORDER BY p.seq LIMIT ?`,
      )
      .bind(c.orgid, c.id, c.ack_floor, SCAN + 1),
    db
      .prepare(
        `SELECT e.seq, e.type, e.subject, p.attempts, p.leased_until, p.acked_at
         FROM (${pageOfEvents.sql}) e
         LEFT JOIN consumer_pending p ON p.consumer_id = ? AND p.seq = e.seq ORDER BY e.seq`,
      )
      .bind(...pageOfEvents.params, c.id),
  ]);
  // An older put-back outside the window could block any later subject.
  // Never jump over the unexamined suffix to a newer event.
  const page = back!.results.length > SCAN ? back!.results.slice(0, SCAN) : [...back!.results, ...next!.results];
  return { active: active!.results, page };
}

/** Forget settled rows at or below the floor (a dead letter put back and then acknowledged or dead again). */
function forgetSettled(db: D1Database, c: ConsumerRow): D1PreparedStatement {
  return db
    .prepare("DELETE FROM consumer_pending WHERE consumer_id = ? AND acked_at IS NOT NULL AND seq <= (SELECT ack_floor FROM consumers WHERE id = ?)")
    .bind(c.id, c.id);
}

/** Move the floor over every acknowledged event at its head, and forget the pending rows under it. */
export async function advanceFloor(db: D1Database, c: ConsumerRow): Promise<number> {
  const page = await logRange(db, c, "seq", SCAN);
  const { results } = await db
    .prepare(
      `SELECT e.seq, p.acked_at
       FROM (${page.sql}) e
       LEFT JOIN consumer_pending p ON p.consumer_id = ? AND p.seq = e.seq ORDER BY e.seq`,
    )
    .bind(...page.params, c.id)
    .all<{ seq: number; acked_at: number | null }>();
  let floor = c.ack_floor;
  for (const row of results) {
    if (row.acked_at == null) break;
    floor = row.seq;
  }
  // Only replay can reopen a settled event. If replay raced this read, the
  // now-unacknowledged row stays below the floor and is scanned first.
  await db.batch([
    ...(floor > c.ack_floor ? [
      db.prepare("UPDATE consumers SET ack_floor = ? WHERE id = ? AND ack_floor < ?").bind(floor, c.id, floor),
    ] : []),
    forgetSettled(db, c),
  ]);
  return floor;
}

export interface Pulled {
  /** The handle to ack, nack or extend: `<seq>.<lease>`. */
  id: string;
  attempt: number;
  event: EventEnvelope;
}

/**
 * Hand out up to `max` events under a lease. Per subject, only the oldest
 * event not yet acknowledged can be out, and only one at a time. An event
 * whose lease lapsed after its last attempt is dead-lettered here. Dead
 * letters put back below the floor come first, in log order.
 */
export async function pull(
  db: D1Database, c: ConsumerRow, max: number, leaseMs: number, now: number,
): Promise<{ events: Pulled[]; deadLettered: number; full: boolean; contended?: boolean }> {
  now = Math.max(now, c.claim_time);
  const { active, page } = await candidates(db, c, now);
  // Leases and delayed nacks consume room. Expired leases and queued
  // put-backs must be eligible even when there are a thousand of them.
  if (active.length >= MAX_UNACKED) return { events: [], deadLettered: 0, full: true };
  const blocked = new Set(active.map(r => r.subject));
  const room = Math.min(max, MAX_UNACKED - active.length);
  const picks: [number, string][] = [];
  const dead: number[] = [];
  const unseen: number[] = [];
  for (const ev of page) {
    if (picks.length >= room) break;
    if (ev.acked_at !== null) continue;
    if (!mayReceiveEvent(c.app, ev.type)) {
      unseen.push(ev.seq);
      continue;
    }
    if ((ev.leased_until ?? 0) > now || (ev.subject !== null && blocked.has(ev.subject))) continue;
    if ((ev.attempts ?? 0) >= c.max_attempts) {
      dead.push(ev.seq);
      continue;
    }
    picks.push([ev.seq, randomHex(8)]);
    if (ev.subject !== null) blocked.add(ev.subject);
  }

  // An acknowledgement can commit even if the subsequent floor move is
  // interrupted. A later pull must be able to clear a settled head.
  const repair = page.find(row => row.seq > c.ack_floor)?.acked_at != null;
  if (!picks.length && !dead.length && !unseen.length) {
    if (repair) await advanceFloor(db, c);
    return { events: [], deadLettered: 0, full: false };
  }

  // D1 executes a batch in one transaction. Only the winner of this
  // compare-and-set can apply *any* part of its snapshot. An extension,
  // acknowledgement, requeue or competing pull invalidates the whole plan,
  // including the room estimate and which subjects were free.
  const token = randomHex(16);
  const writes = [
    db.prepare("UPDATE consumers SET position_token = ?, claim_time = ? WHERE id = ? AND position_token = ? AND ack_floor = ?")
      .bind(token, now, c.id, c.position_token, c.ack_floor),
  ];
  if (dead.length) {
    const set = JSON.stringify(dead);
    writes.push(
      db
        .prepare(
          `INSERT INTO dead_letters (orgid, subscription_id, event_id, attempts, status, error, failed_at)
           SELECT c.orgid, c.id, p.event_id, p.attempts, NULL, 'not acknowledged after ' || p.attempts || ' attempts', ?
           FROM consumers c JOIN consumer_pending p ON p.consumer_id = c.id
           WHERE c.id = ? AND c.position_token = ? AND p.seq IN (SELECT value FROM json_each(?))
           ON CONFLICT (orgid, subscription_id, event_id) DO UPDATE SET
             attempts = excluded.attempts, error = excluded.error, failed_at = excluded.failed_at, redelivered_at = NULL`,
        )
        .bind(now, c.id, token, set),
      db
        .prepare(
          `UPDATE consumer_pending SET acked_at = ?1, dead_lettered_at = ?1, lease_id = NULL
           WHERE consumer_id = ?2 AND EXISTS (SELECT 1 FROM consumers WHERE id = ?2 AND position_token = ?3)
             AND seq IN (SELECT value FROM json_each(?4))`,
        )
        .bind(now, c.id, token, set),
    );
  }
  if (unseen.length) {
    writes.push(db
      .prepare(
        `INSERT INTO consumer_pending (consumer_id, seq, event_id, subject, attempts, leased_until, lease_id, acked_at)
         SELECT c.id, e.seq, e.id, e.subject, 0, 0, NULL, ?
         FROM consumers c JOIN events e ON e.orgid = c.orgid
         WHERE c.id = ? AND c.position_token = ? AND e.seq IN (SELECT value FROM json_each(?))
         ON CONFLICT (consumer_id, seq) DO UPDATE SET acked_at = excluded.acked_at, lease_id = NULL`,
      )
      .bind(now, c.id, token, JSON.stringify(unseen)));
  }
  if (picks.length) {
    // Keep the small choice set on the outside of the join. SQLite can
    // otherwise loop over the entire org once for each grant.
    const choices = `FROM consumers c CROSS JOIN json_each(?) choice
                     CROSS JOIN events e ON e.seq = json_extract(choice.value, '$[0]') AND e.orgid = c.orgid`;
    const guard = "WHERE c.id = ? AND c.position_token = ?";
    const params = [JSON.stringify(picks), c.id, token];
    writes.push(
      db
        .prepare(
          `INSERT INTO consumer_pending (consumer_id, seq, event_id, subject, attempts, leased_until, lease_id)
           SELECT c.id, e.seq, e.id, e.subject, 1, ?, json_extract(choice.value, '$[1]')
           ${choices} ${guard}
           ON CONFLICT (consumer_id, seq) DO UPDATE SET
             attempts = consumer_pending.attempts + 1, leased_until = excluded.leased_until, lease_id = excluded.lease_id`,
        )
        .bind(now + leaseMs, ...params),
    );
    const grants = {
      sql: `${choices}
            CROSS JOIN consumer_pending p ON p.consumer_id = c.id AND p.seq = e.seq
              AND p.lease_id = json_extract(choice.value, '$[1]') ${guard}`,
      params,
    };
    writes.push(
      notePullReceipts(db, grants, now),
      db.prepare(`SELECT e.seq, p.lease_id, p.attempts, e.envelope ${grants.sql} ORDER BY e.seq`).bind(...grants.params),
    );
  }
  const result = await db.batch<{ seq: number; lease_id: string; attempts: number; envelope: string }>(writes);
  if (!result[0]?.meta.changes) return { events: [], deadLettered: 0, full: false, contended: true };
  if (dead.length || unseen.length || repair) await advanceFloor(db, c);
  const events = picks.length ? result[result.length - 1]!.results.map(p => ({
    id: `${p.seq}.${p.lease_id}`, attempt: p.attempts, event: JSON.parse(p.envelope) as EventEnvelope,
  })) : [];
  return { events, deadLettered: dead.length, full: false };
}

/**
 * Put a consumer's dead letters back: `which` (a dead letter's seq) with the
 * earlier dead letters of its subject, or with `null` up to `REDELIVER_BATCH`
 * of them. Oldest event first, so the set is a prefix of every subject's dead
 * letters and the subject keeps its order. One batch marks them, makes each a
 * pending row again with fresh attempts (only if it is still dead-lettered),
 * writes the audit row (`audit`, given the candidate seqs) and reads back the
 * seqs this batch marked. A dead letter already put back is not marked again,
 * so a repeated request changes nothing. Returns the marked seqs in log order
 * or null if another operation changed this position during selection.
 */
export async function redeliverDeadLetters(
  db: D1Database,
  c: ConsumerRow,
  which: number | null,
  now: number,
  audit: (among: number[], token: string) => D1PreparedStatement,
): Promise<number[] | null> {
  let sql = `SELECT d.seq FROM dead_letters d JOIN events e ON e.orgid = d.orgid AND e.id = d.event_id
             WHERE d.orgid = ? AND d.subscription_id = ? AND d.redelivered_at IS NULL`;
  const params: (string | number | null)[] = [c.orgid, c.id];
  if (which !== null) {
    const target = await db
      .prepare("SELECT e.seq, e.subject FROM dead_letters d JOIN events e ON e.orgid = d.orgid AND e.id = d.event_id WHERE d.orgid = ? AND d.subscription_id = ? AND d.seq = ? AND d.redelivered_at IS NULL")
      .bind(c.orgid, c.id, which)
      .first<{ seq: number; subject: string | null }>();
    if (!target) return [];
    sql += " AND (d.seq = ? OR (e.subject = ? AND e.seq < ?))";
    params.push(which, target.subject, target.seq);
  }
  sql += " ORDER BY e.seq LIMIT ?";
  params.push(REDELIVER_BATCH);
  const { results } = await db.prepare(sql).bind(...params).all<{ seq: number }>();
  if (!results.length) return [];
  const among = results.map((r) => r.seq);
  // Match the exact snapshot that determined the per-subject prefix. The
  // timestamp is evidence for the operator. Two requests can share a clock
  // tick, so it cannot identify which request actually marked these rows.
  const set = JSON.stringify(among);
  const token = randomHex(16);
  const eligible = `d.orgid = ? AND d.subscription_id = ? AND d.redelivered_at IS NULL
    AND d.seq IN (SELECT value FROM json_each(?))
    AND EXISTS (SELECT 1 FROM consumers WHERE id = d.subscription_id AND position_token = ?)`;
  const match = [c.orgid, c.id, set, token];
  const out = await db.batch<{ seq: number }>([
    db.prepare("UPDATE consumers SET position_token = ? WHERE id = ? AND position_token = ?")
      .bind(token, c.id, c.position_token),
    db.prepare(
      `SELECT d.seq FROM dead_letters d JOIN events e ON e.orgid = d.orgid AND e.id = d.event_id
       WHERE ${eligible} ORDER BY e.seq`,
    ).bind(...match),
    audit(among, token),
    db
      .prepare(
        `INSERT INTO consumer_pending (consumer_id, seq, event_id, subject, attempts, leased_until, lease_id, redelivered_at)
         SELECT d.subscription_id, e.seq, e.id, e.subject, 0, 0, NULL, ?
         FROM dead_letters d JOIN events e ON e.orgid = d.orgid AND e.id = d.event_id
         WHERE ${eligible}
         ON CONFLICT (consumer_id, seq) DO UPDATE SET
           acked_at = NULL, dead_lettered_at = NULL, attempts = 0, leased_until = 0, lease_id = NULL, redelivered_at = excluded.redelivered_at
         WHERE consumer_pending.dead_lettered_at IS NOT NULL`,
      )
      .bind(now, ...match),
    db.prepare(`UPDATE dead_letters AS d SET redelivered_at = ? WHERE ${eligible}`).bind(now, ...match),
  ]);
  return out[0]?.meta.changes ? out[1]!.results.map(r => r.seq) : null;
}

/** How far behind the consumer is: the lag signal a worker (or an autoscaler) reads. */
export async function lagOf(db: D1Database, c: ConsumerRow, now: number) {
  now = Math.max(now, c.claim_time);
  const range = await logRange(db, c, "seq");
  // Count after excluding settled work. Applying the cap first would
  // subtract a full page of already-successful events from a large backlog.
  const [count, pending, dead, back] = await db.batch<Record<string, number | null>>([
    db
      .prepare(
        `SELECT q.n, e.received_at AS at FROM (
           SELECT count(*) AS n, min(seq) AS first FROM (
             SELECT log.seq FROM (${range.sql}) log
             WHERE NOT EXISTS (SELECT 1 FROM consumer_pending p
               WHERE p.consumer_id = ? AND p.seq = log.seq AND p.acked_at IS NOT NULL)
             ORDER BY log.seq LIMIT ?
           )
         ) q LEFT JOIN events e ON e.seq = q.first AND e.orgid = ?`,
      )
      .bind(...range.params, c.id, LAG_CAP + 1, c.orgid),
    db
      .prepare(
        `SELECT sum(lease_id IS NOT NULL) AS inflight, sum(lease_id IS NULL) AS delayed
         FROM consumer_pending WHERE consumer_id = ? AND acked_at IS NULL AND leased_until > 0 AND leased_until > ?`,
      )
      .bind(c.id, now),
    db.prepare("SELECT count(*) AS n FROM dead_letters WHERE orgid = ? AND subscription_id = ? AND redelivered_at IS NULL").bind(c.orgid, c.id),
    db
      .prepare(
        `SELECT count(*) AS n, min(e.received_at) AS at FROM consumer_pending p JOIN events e ON e.seq = p.seq AND e.orgid = ?
         WHERE p.consumer_id = ? AND p.seq <= ? AND p.acked_at IS NULL`,
      )
      .bind(c.orgid, c.id, c.ack_floor),
  ]);
  const total = Number(count!.results[0]?.n ?? 0);
  const putback = Number(back!.results[0]?.n ?? 0);
  const ats = [count!.results[0]?.at, back!.results[0]?.at].filter((x): x is number => x != null).map(Number);
  const at = ats.length ? Math.min(...ats) : null;
  return {
    pending: Math.min(total, LAG_CAP) + putback,
    capped: total > LAG_CAP,
    inFlight: Number(pending!.results[0]?.inflight ?? 0),
    delayed: Number(pending!.results[0]?.delayed ?? 0),
    oldestPendingAgeMs: at == null ? null : Math.max(0, now - Number(at)),
    deadLettered: Number(dead!.results[0]?.n ?? 0),
  };
}

export async function settleLeases(
  db: D1Database, row: ConsumerRow, now: number,
  kind: "ack" | "nack" | "extend",
  data: { ids: string[]; delaySeconds?: number; leaseSeconds?: number },
): Promise<{ done: string[]; stale: string[] }> {
  // Match and update in one D1 transaction. Looking up each supplied
  // (sequence, lease) pair avoids scanning every outstanding put-back.
  const pairs = data.ids.map(h => {
    const [seq, lease] = h.split(".");
    return [Number(seq), lease] as const;
  });
  const values = JSON.stringify(pairs);
  // An expired handle can still settle an unreassigned event. Only a
  // live lease can consume room again by extension or a delayed nack.
  // Compare to the last *committed* claim in SQL too. An earlier request
  // may have waited while another worker reused the room or the subject.
  const live = kind === "ack" ? "" :
    " AND p.leased_until > max(?, (SELECT claim_time FROM consumers WHERE id = p.consumer_id))";
  const match = kind === "ack" ? [values, row.id] : [values, row.id, now];
  const matches = `FROM json_each(?) h CROSS JOIN consumer_pending p
                   ON p.consumer_id = ? AND p.seq = json_extract(h.value, '$[0]')
                     AND p.lease_id = json_extract(h.value, '$[1]') AND p.acked_at IS NULL${live}`;
  const until = "leased_until = max(?, (SELECT claim_time FROM consumers WHERE id = consumer_id)) + ?";
  const action = kind === "ack" ? "acked_at = ?, lease_id = NULL" :
    kind === "nack" ? until + ", lease_id = NULL" : until;
  const at = kind === "ack" ? [now] : [now, kind === "nack" ? (data.delaySeconds ?? 0) * 1000 :
    data.leaseSeconds === undefined ? row.lease_ms : data.leaseSeconds * 1000];
  const [result] = await db.batch<{ seq: number; lease_id: string }>([
    db.prepare(`SELECT p.seq, p.lease_id ${matches}`).bind(...match),
    db.prepare(`UPDATE consumers SET position_token = ? WHERE id = ? AND EXISTS (SELECT 1 ${matches})`)
      .bind(randomHex(16), row.id, ...match),
    ...(kind === "ack" ? [
      // Only this acknowledgement can retire a redelivery. Never clear
      // its pending row in a different transaction before this deletion.
      db.prepare(
        `DELETE FROM dead_letters WHERE orgid = ? AND subscription_id = ?
         AND event_id IN (SELECT p.event_id ${matches} WHERE p.redelivered_at IS NOT NULL)`,
      ).bind(row.orgid, row.id, ...match),
    ] : []),
    db.prepare(`UPDATE consumer_pending SET ${action} WHERE rowid IN (SELECT p.rowid ${matches})`)
      .bind(...at, ...match),
    ...(kind === "ack" ? [forgetSettled(db, row)] : []),
  ]);
  const accepted = new Set(result!.results.map(r => `${r.seq}.${r.lease_id}`));
  const done: string[] = [], stale: string[] = [];
  for (const [i, [seq, lease]] of pairs.entries()) {
    const key = `${seq}.${lease}`;
    (accepted.has(key) ? done : stale).push(data.ids[i]!);
    if (kind !== "extend") accepted.delete(key);
  }
  if (kind === "ack" && done.length) await advanceFloor(db, row);
  return { done, stale };
}
