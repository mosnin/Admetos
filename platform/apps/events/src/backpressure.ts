import type { QueueMessage } from "./app.js";
import { deliveryClaim, type DeliveryTarget } from "./delivery-claim.js";
import { announce, SUBSCRIPTION_RESUMED_TYPE } from "./failures.js";
import { createLogger, errorFields } from "@admetos/sdk/trace";
import { DEFAULT_INFLIGHT_LIMIT } from "./limits.js";

const log = createLogger("events");

/**
 * Backpressure for webhook subscriptions (ADR 0024, specs/events.md "Failed
 * deliveries"). A subscription whose endpoint keeps failing is paused, not
 * switched off: deliveries for it wait in `held_deliveries` instead of
 * burning retries against a receiver that cannot take them. When the pause
 * lapses the bus sends one held delivery as a probe; a success resumes the
 * subscription and releases the backlog a batch at a time, a failure pauses
 * it again for longer. A probe is one attempt (the endpoint is what is being
 * tested, not the event), and its held row stays until it is delivered, so
 * the backlog keeps its order. Nothing is dropped silently: a backlog past
 * `MAX_HELD`, or a delivery held past `HELD_MAX_AGE_MS`, becomes a dead letter
 * the app can list and redeliver.
 *
 * In-flight cap (ADR 0024 amendment): every delivery is admitted as a row
 * here and is sent only while the subscription is flowing and has fewer than
 * its cap in flight (`inflight_at` set: sent, not yet ended; retries
 * included). Deliveries over the cap wait in the same queue as paused ones,
 * so the two compose: a paused subscription sends nothing, a flowing one sends
 * its oldest waiting deliveries as slots free (`pump`). A delivery that ends
 * frees its slot and pumps the next; the cron pumps as a safety net and puts a
 * slot held past `INFLIGHT_STALE_MS` back to waiting, so a lost queue message
 * delays a delivery and never strands the subscription.
 */

/** Held deliveries one subscription keeps; past it, new ones are dead-lettered (shed). */
export const MAX_HELD = 10_000;
/** A delivery held this long is dead-lettered. */
export const HELD_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Held deliveries released per subscription per tick, so a resumed receiver is not flooded. */
export const RELEASE_BATCH = 100;
/** First pause; each further pause without a success doubles it, up to `PAUSE_MAX_MS`. */
export const PAUSE_BASE_MS = 60_000;
export const PAUSE_MAX_MS = 60 * 60 * 1000;
/** A slot held this long is taken to be lost (a delivery's five attempts end within minutes) and goes back to waiting. */
export const INFLIGHT_STALE_MS = 60 * 60 * 1000;
const TICK_SUBSCRIPTIONS = 100;
const SHED_BATCH = 500;

/** How long the `pauses`-th pause in a row lasts (1-based). */
export function pauseMs(pauses: number): number {
  return Math.min(PAUSE_BASE_MS * 2 ** Math.min(Math.max(0, pauses - 1), 10), PAUSE_MAX_MS);
}

/** The same rule in SQL, over the column `pause_count` as it is before the pause is counted. */
export const PAUSE_UNTIL_SQL = `? + min(${PAUSE_BASE_MS} << min(pause_count, 10), ${PAUSE_MAX_MS})`;

type Target = DeliveryTarget;

// Only a delivery that met a pause returns its current claim. An arriving
// fan-out, even for that exact event, must never free a slot.
export async function hold(db: D1Database, t: Target): Promise<void> {
  await db.prepare(
    `UPDATE held_deliveries SET inflight_at = NULL, delivery_claim = NULL
     WHERE orgid = ? AND subscription_id = ? AND event_id = ?
       AND inflight_at IS NOT NULL AND delivery_claim IS ?`,
  ).bind(t.orgid, t.subscriptionId, t.eventId, t.claim ?? null).run();
}

export async function finish(db: D1Database, t: Target): Promise<boolean> {
  // D1 includes trigger writes in changes. The predicate identifies one row.
  return (await deliveryClaim(t).remove(db).run()).meta.changes > 0;
}

// D1 allows 100 parameters per statement. Offer one workspace at a time,
// reserving two parameters for its id and the observation time.
const PAGE = 49;
const QUEUE_BATCH = 100;

// Before the first waiting transition on a migrated subscription the
// counter is NULL. Count its actual queue until the migration's triggers
// have measured it. Bind ?1 to the workspace. Only internal SQL names or
// a bound subscription id in ?2 may be used here.
export function waiting(sub: "s.sub" | "i.sub" | "?2") {
  return `coalesce(
    (SELECT delivery_waiting FROM subscriptions WHERE orgid = ?1 AND id = ${sub}),
    (SELECT count(*) FROM held_deliveries WHERE orgid = ?1 AND subscription_id = ${sub} AND inflight_at IS NULL)
  )`;
}

/**
 * Both statements execute in a single D1 batch transaction. Preserve every
 * existing row, including outstanding sends. Rank genuinely new requests in
 * arrival order inside each subscription. Record the overflow before another
 * admission or a delivery completion can change which rows are present.
 */
async function offer(db: D1Database, orgid: string, targets: readonly Target[], now: number) {
  const values = targets.map((_, i) => `(${i}, ?${3 + 2 * i}, ?${4 + 2 * i})`);
  const params = [orgid, now, ...targets.flatMap(t => [t.subscriptionId, t.eventId])];
  const input = `WITH incoming(pos, sub, event) AS (VALUES ${values.join(", ")})`;
  const missing = `NOT EXISTS (
    SELECT 1 FROM held_deliveries h
    WHERE h.orgid = ?1 AND h.subscription_id = i.sub AND h.event_id = i.event
  )`;
  // A broadcast offers at most one new row to each destination. There
  // is no need to rank requests within a subscription in that case.
  const separate = new Set(targets.map(t => t.subscriptionId)).size === targets.length;
  const single = `${input}
     INSERT INTO held_deliveries (orgid, subscription_id, event_id, held_at)
     SELECT ?1, i.sub, i.event, ?2 FROM incoming i
     WHERE ${missing} AND ${waiting("i.sub")} < ${MAX_HELD}`;
  const insert = db.prepare(separate ? single :
    `${input},
     space AS MATERIALIZED (
       SELECT s.sub, ${MAX_HELD} - ${waiting("s.sub")} AS room FROM (SELECT DISTINCT sub FROM incoming) s
     ),
     ordered AS (
       SELECT i.*, row_number() OVER (PARTITION BY sub ORDER BY pos) AS n
       FROM incoming i WHERE ${missing}
     )
     INSERT INTO held_deliveries (orgid, subscription_id, event_id, held_at)
     SELECT ?1, o.sub, o.event, ?2 FROM ordered o JOIN space s ON s.sub = o.sub
     WHERE o.n <= s.room ORDER BY o.pos`,
  ).bind(...params);
  const overflow = db.prepare(
    `${input}
     INSERT INTO dead_letters (orgid, subscription_id, event_id, attempts, status, error, failed_at)
     SELECT ?1, i.sub, i.event, 0, NULL, 'shed: the subscription''s backlog is full', ?2
     FROM incoming i WHERE ${missing} ORDER BY i.pos
     ON CONFLICT (orgid, subscription_id, event_id) DO UPDATE
     SET error = excluded.error, failed_at = excluded.failed_at, redelivered_at = NULL`,
  ).bind(...params);
  const result = await db.batch([insert, overflow]);
  return result[1]!.meta.changes;
}

// The recursive step follows each eligible subscription's own queue in
// sequence order. Stop independently at its remaining room, then cap the
// combined result at one transport batch. The two SELECT terms are within
// D1's limit of five even when many subscriptions match.
function available(n: number) {
  // The completion path normally examines a single subscription.
  if (n === 1) return `SELECT seq FROM held_deliveries
    WHERE orgid = ?1 AND subscription_id = ?6 AND inflight_at IS NULL
    ORDER BY seq
    LIMIT CASE WHEN EXISTS (SELECT 1 FROM subscriptions WHERE id = ?6 AND orgid = ?1
                            AND disabled_at IS NULL AND paused_until IS NULL)
      THEN max(0, min(?5, ?4 - (
        SELECT count(*) FROM held_deliveries
        WHERE orgid = ?1 AND subscription_id = ?6 AND inflight_at IS NOT NULL
      ))) ELSE 0 END`;
  const ids = Array.from({ length: n }, (_, i) => `(?${6 + i})`).join(",");
  return `WITH RECURSIVE
    subscriptions_in_page(id) AS (VALUES ${ids}),
    picks(sub, seq, room) AS (
      SELECT t.id, (
        SELECT seq FROM held_deliveries WHERE orgid = ?1 AND subscription_id = t.id
          AND inflight_at IS NULL ORDER BY seq LIMIT 1
      ), min(?5, ?4 - (
        SELECT count(*) FROM held_deliveries WHERE orgid = ?1 AND subscription_id = t.id
          AND inflight_at IS NOT NULL
      ))
      FROM subscriptions_in_page t
      WHERE EXISTS (SELECT 1 FROM subscriptions WHERE id = t.id AND orgid = ?1
                    AND disabled_at IS NULL AND paused_until IS NULL)
      UNION ALL
      SELECT p.sub, (
        SELECT seq FROM held_deliveries WHERE orgid = ?1 AND subscription_id = p.sub
          AND inflight_at IS NULL AND seq > p.seq ORDER BY seq LIMIT 1
      ), p.room - 1 FROM picks p WHERE p.seq IS NOT NULL AND p.room > 1
    )
    SELECT seq FROM picks WHERE room > 0 AND seq IS NOT NULL LIMIT ${QUEUE_BATCH}`;
}

type Claimed = { seq: string; eventId: string; subscriptionId: string };
type Claims = { orgid: string; claim: string; rows: Claimed[] };

const returning = "RETURNING CAST(seq AS TEXT) AS seq, event_id AS eventId, subscription_id AS subscriptionId";

/**
 * Each named subscription occurs once and has a positive cap. An empty
 * queue on a flowing subscription can take this first delivery directly.
 * Testing and claiming are the same write. Others use the normal backlog.
 */
async function firstDelivery(db: D1Database, orgid: string, eventId: string, ids: readonly string[], now: number): Promise<Claims> {
  const claim = crypto.randomUUID();
  const values = ids.map((_, i) => `(?${5 + i})`).join(",");
  const { results } = await db.prepare(
    `WITH incoming(id) AS (VALUES ${values})
     INSERT INTO held_deliveries (orgid, subscription_id, event_id, held_at, inflight_at, delivery_claim)
     SELECT ?1, t.id, ?2, ?3, ?3, ?4 FROM incoming t
     WHERE NOT EXISTS (SELECT 1 FROM held_deliveries WHERE orgid = ?1 AND subscription_id = t.id)
       AND EXISTS (SELECT 1 FROM subscriptions WHERE id = t.id AND orgid = ?1
                   AND paused_until IS NULL AND disabled_at IS NULL)
     ${returning}`,
  ).bind(orgid, eventId, now, claim, ...ids).all<Claimed>();
  const rank = new Map(ids.map((id, i) => [id, i]));
  results.sort((a, b) => rank.get(a.subscriptionId)! - rank.get(b.subscriptionId)!);
  return { orgid, claim, rows: results };
}

function publish(queue: Queue<QueueMessage>, { orgid, claim, rows }: Claims) {
  return queue.sendBatch(rows.map(({ eventId, subscriptionId }) => ({
    body: { kind: "deliver", orgid, eventId, subscriptionId, claim } satisfies QueueMessage,
  })));
}

// The queue may already have accepted a send that returns an error. Never
// undo a subsequent claim on the same row, even at the same millisecond.
async function release(db: D1Database, { claim, rows }: Claims) {
  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < rows.length; i += 99) {
    const ids = rows.slice(i, i + 99).map(r => r.seq);
    statements.push(db.prepare(
      `UPDATE held_deliveries SET inflight_at = NULL, delivery_claim = NULL
       WHERE delivery_claim = ? AND seq IN (${ids.map(() => "?").join(",")})`,
    ).bind(claim, ...ids));
  }
  await db.batch(statements);
}

/** Claim and publish at most one transport batch. The group contains each subscription once. */
async function dispatch(
  db: D1Database, queue: Queue<QueueMessage>, orgid: string,
  subs: readonly string[], cap: number, now: number, max: number,
): Promise<number> {
  const claim = crypto.randomUUID();
  const choices = available(subs.length);
  const { results } = await db.prepare(
    `UPDATE held_deliveries SET inflight_at = ?2, delivery_claim = ?3
     WHERE seq IN (${choices})
     ${returning}`,
  ).bind(orgid, now, claim, cap, max, ...subs).all<Claimed>();
  if (!results.length) return 0;
  // SQLite does not promise RETURNING order. Preserve the entire positive
  // SQLite sequence as decimal text even beyond JS safe integers.
  const rank = new Map(subs.map((id, i) => [id, i]));
  const ordered = results.sort((a, b) => rank.get(a.subscriptionId)! - rank.get(b.subscriptionId)! ||
    a.seq.length - b.seq.length || (a.seq < b.seq ? -1 : a.seq > b.seq ? 1 : 0));
  const batch = { orgid, claim, rows: ordered };
  try {
    await publish(queue, batch);
  } catch (err) {
    await release(db, batch);
    throw err;
  }
  return results.length;
}

export function pump(
  db: D1Database, queue: Queue<QueueMessage>, orgid: string, subscriptionId: string,
  cap: number, now: number, max: number = cap,
) {
  return dispatch(db, queue, orgid, [subscriptionId], cap, now, Math.min(max, QUEUE_BATCH));
}

/**
 * Fan-out and redelivery both pass through here. Store all offers before
 * dispatching. A failed group can be retried without giving back any earlier
 * group's outstanding slots. Remaining unclaimed rows are visible to cron.
 */
export async function admit(
  db: D1Database, queue: Queue<QueueMessage>, ts: readonly Target[],
  capFor: (orgid: string) => number, now: number,
): Promise<{ sent: number; shed: number }> {
  const groups = new Map<string, { rows: Target[]; subscriptions: Map<string, Set<string>> }>();
  for (const t of ts) {
    let group = groups.get(t.orgid);
    if (!group) {
      group = { rows: [], subscriptions: new Map() };
      groups.set(t.orgid, group);
    }
    let ids = group.subscriptions.get(t.subscriptionId);
    if (!ids) {
      ids = new Set();
      group.subscriptions.set(t.subscriptionId, ids);
    }
    if (ids.has(t.eventId)) continue;
    ids.add(t.eventId);
    group.rows.push(t);
  }
  let shedCount = 0, sent = 0, accepted = 0;
  const ready: Claims[] = [];
  const backlog: { orgid: string; cap: number; subs: string[] }[] = [];
  try {
    for (const [orgid, { rows, subscriptions }] of groups) {
      const cap = capFor(orgid);
      if (!Number.isInteger(cap) || cap < 1 || cap > QUEUE_BATCH) throw new RangeError("Invalid in-flight limit");
      const eventId = rows[0]!.eventId;
      let pending = rows;
      if (rows.every(t => t.eventId === eventId)) {
        for (let i = 0; i < rows.length; i += 96) {
          const ids = rows.slice(i, i + 96).map(t => t.subscriptionId);
          const batch = await firstDelivery(db, orgid, eventId, ids, now);
          if (!batch.rows.length) continue;
          ready.push(batch);
          for (const row of batch.rows) subscriptions.delete(row.subscriptionId);
        }
        pending = rows.filter(t => subscriptions.has(t.subscriptionId));
      }
      for (let i = 0; i < pending.length; i += PAGE) {
        shedCount += await offer(db, orgid, pending.slice(i, i + PAGE), now);
      }
      if (subscriptions.size) backlog.push({ orgid, cap, subs: [...subscriptions.keys()] });
    }
    for (const batch of ready) {
      await publish(queue, batch);
      sent += batch.rows.length;
      accepted++;
    }
  } catch (err) {
    for (const batch of ready.slice(accepted)) await release(db, batch);
    throw err;
  }

  for (const { orgid, cap, subs } of backlog) {
    // Five fixed parameters leave 95 subscription ids. Bound the number
    // of rounds even if other workers are also releasing slots.
    for (let i = 0; i < subs.length; i += 95) {
      const page = subs.slice(i, i + 95);
      for (let remaining = page.length * cap; remaining > 0; remaining -= QUEUE_BATCH) {
        const size = await dispatch(db, queue, orgid, page, cap, now, cap);
        sent += size;
        if (size < QUEUE_BATCH) break;
      }
    }
  }
  return { sent, shed: shedCount };
}

/**
 * Resume a paused subscription: its endpoint answered. Announces it once
 * (the conditional update decides) and releases the first batch of its backlog.
 */
export async function resume(
  db: D1Database, queue: Queue<QueueMessage>, orgid: string, subscriptionId: string,
  now: number, cap: number, probe?: { claim?: string },
): Promise<boolean> {
  const row = await db
    .prepare(
      `UPDATE subscriptions SET paused_until = NULL, pause_count = 0, probe_claim = ''
       WHERE id = ? AND orgid = ? AND paused_until IS NOT NULL AND disabled_at IS NULL
         AND (? = 0 OR probe_claim IS ?) RETURNING app`,
    )
    .bind(subscriptionId, orgid, probe ? 1 : 0, probe?.claim ?? null)
    .first<{ app: string }>();
  if (!row) return false;
  const held = await db
    .prepare("SELECT count(*) AS n FROM held_deliveries WHERE orgid = ? AND subscription_id = ? AND inflight_at IS NULL")
    .bind(orgid, subscriptionId)
    .first<{ n: number }>();
  await announce(db, queue, { orgid, type: SUBSCRIPTION_RESUMED_TYPE, subject: subscriptionId, data: { subscriptionId, app: row.app, held: held?.n ?? 0 } }, now);
  await pump(db, queue, orgid, subscriptionId, cap, now, Math.min(cap, RELEASE_BATCH));
  return true;
}

/** The current probe did not get through. Keep its row and retire its claim. */
export async function repause(db: D1Database, t: Target, now: number): Promise<void> {
  const claim = deliveryClaim(t);
  await db.prepare(
    `UPDATE subscriptions SET paused_until = ${PAUSE_UNTIL_SQL}, pause_count = pause_count + 1, probe_claim = ''
     WHERE id = ? AND orgid = ? AND ${claim.exists}`,
  ).bind(now, t.subscriptionId, t.orgid, ...claim.args).run();
}

/**
 * The minute's work (the cron): send a probe for each subscription whose
 * pause lapsed, put stale slots back to waiting, release backlogs of flowing
 * subscriptions up to their caps, shed deliveries held too long, and forget
 * held deliveries of subscriptions that are gone.
 */
export async function tickBackpressure(
  db: D1Database,
  queue: Queue<QueueMessage>,
  now: number,
  capFor: (orgid: string) => number = () => DEFAULT_INFLIGHT_LIMIT,
): Promise<{ probes: number; released: number; shed: number }> {
  let probes = 0;
  let released = 0;
  // Probes. Taking the probe re-arms the pause first, so two ticks never probe one subscription twice.
  const { results: lapsed } = await db
    .prepare("SELECT id, orgid FROM subscriptions WHERE disabled_at IS NULL AND paused_until IS NOT NULL AND paused_until <= ? LIMIT ?")
    .bind(now, TICK_SUBSCRIPTIONS)
    .all<{ id: string; orgid: string }>();
  for (const s of lapsed) {
    try {
      const claim = crypto.randomUUID();
      const armed = await db
        .prepare(
          `UPDATE subscriptions SET paused_until = ${PAUSE_UNTIL_SQL}, probe_claim = ?
           WHERE id = ? AND orgid = ? AND disabled_at IS NULL AND paused_until IS NOT NULL AND paused_until <= ?`,
        )
        .bind(now, claim, s.id, s.orgid, now)
        .run();
      if (!armed.meta.changes) continue;
      const probe = await db
        .prepare("SELECT event_id AS eventId FROM held_deliveries WHERE orgid = ? AND subscription_id = ? AND inflight_at IS NULL ORDER BY seq LIMIT 1")
        .bind(s.orgid, s.id)
        .first<{ eventId: string }>();
      if (!probe) {
        // Nothing waiting: flow again. The next delivery is the probe in effect; if it fails for good it pauses again at once.
        await resume(db, queue, s.orgid, s.id, now, capFor(s.orgid), { claim });
        continue;
      }
      // The held row stays until the probe is delivered, so a failed probe leaves the backlog in order.
      await queue.send({ kind: "deliver", orgid: s.orgid, eventId: probe.eventId, subscriptionId: s.id, probe: true, claim });
      probes++;
    } catch (err) {
      log.error("probe not sent", { subscription: s.id, ...errorFields(err) });
    }
  }
  // A slot held past the stale limit lost its message: back to waiting, in its place, to be sent again.
  await db.prepare("UPDATE held_deliveries SET inflight_at = NULL, delivery_claim = NULL WHERE inflight_at IS NOT NULL AND inflight_at <= ?").bind(now - INFLIGHT_STALE_MS).run();
  // Backlogs of flowing subscriptions, a batch each, within each cap.
  const { results: flowing } = await db
    .prepare(
      `SELECT DISTINCT h.orgid, h.subscription_id AS id FROM held_deliveries h
       JOIN subscriptions s ON s.id = h.subscription_id AND s.orgid = h.orgid
       WHERE h.inflight_at IS NULL AND s.disabled_at IS NULL AND s.paused_until IS NULL LIMIT ?`,
    )
    .bind(TICK_SUBSCRIPTIONS)
    .all<{ orgid: string; id: string }>();
  for (const s of flowing) {
    try {
      released += await pump(db, queue, s.orgid, s.id, capFor(s.orgid), now, RELEASE_BATCH);
    } catch (err) {
      log.error("backlog not released", { subscription: s.id, ...errorFields(err) });
    }
  }
  // Keep expiry selection, the dead letter and removal in the same batch.
  // Only dead_letters changes before the second selection. A worker cannot
  // acquire a row between the age test and its removal.
  const expired = `WITH victims AS MATERIALIZED (
    SELECT h.seq, h.orgid, h.subscription_id, h.event_id,
           (s.id IS NOT NULL AND s.disabled_at IS NULL) AS owed
    FROM held_deliveries h LEFT JOIN subscriptions s
      ON s.id = h.subscription_id AND s.orgid = h.orgid
    WHERE (h.held_at <= ?1 AND h.inflight_at IS NULL) OR s.disabled_at IS NOT NULL OR s.id IS NULL
    ORDER BY h.seq LIMIT ?2
  )`;
  const cutoff = now - HELD_MAX_AGE_MS;
  const [aged] = await db.batch([
    db.prepare(
      `${expired}
       INSERT INTO dead_letters (orgid, subscription_id, event_id, attempts, status, error, failed_at)
       SELECT orgid, subscription_id, event_id, 0, NULL,
              'shed: held longer than seven days while the subscription was paused', ?3
       FROM victims WHERE owed ORDER BY seq
       ON CONFLICT (orgid, subscription_id, event_id) DO UPDATE
       SET error = excluded.error, failed_at = excluded.failed_at, redelivered_at = NULL`,
    ).bind(cutoff, SHED_BATCH, now),
    db.prepare(`${expired} DELETE FROM held_deliveries WHERE seq IN (SELECT seq FROM victims)`).bind(cutoff, SHED_BATCH),
  ]);
  return { probes, released, shed: aged!.meta.changes };
}

export type PushLag = { held: number; oldestHeldAt: number | null; inFlight: number };

/** Deliveries waiting and the oldest's age, and deliveries in flight, per subscription: the push side's lag signal. */
export async function heldCounts(db: D1Database, orgid: string): Promise<Map<string, PushLag>> {
  const { results } = await db
    .prepare(
      `SELECT subscription_id AS id, sum(inflight_at IS NULL) AS n, min(CASE WHEN inflight_at IS NULL THEN held_at END) AS oldest,
              sum(inflight_at IS NOT NULL) AS f
       FROM held_deliveries WHERE orgid = ? GROUP BY subscription_id`,
    )
    .bind(orgid)
    .all<{ id: string; n: number; oldest: number | null; f: number }>();
  return new Map(results.map((r) => [r.id, { held: Number(r.n), oldestHeldAt: r.oldest, inFlight: Number(r.f) }]));
}
