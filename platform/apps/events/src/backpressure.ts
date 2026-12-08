import type { QueueMessage } from "./app.js";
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

type Target = { orgid: string; eventId: string; subscriptionId: string };

/**
 * Admit a delivery to the subscription's queue to wait for a slot or for the
 * pause to end, or shed it to a dead letter when the backlog is full. A
 * delivery already in flight that meets a pause goes back to waiting in its
 * place, so the backlog keeps its order. Admitting one already queued changes
 * nothing.
 */
export async function hold(db: D1Database, t: Target, now: number): Promise<"held" | "shed"> {
  const back = await db
    .prepare("UPDATE held_deliveries SET inflight_at = NULL WHERE orgid = ? AND subscription_id = ? AND event_id = ? AND inflight_at IS NOT NULL")
    .bind(t.orgid, t.subscriptionId, t.eventId)
    .run();
  if (back.meta.changes) return "held";
  const n = await db
    .prepare("SELECT count(*) AS n FROM held_deliveries WHERE orgid = ? AND subscription_id = ? AND inflight_at IS NULL")
    .bind(t.orgid, t.subscriptionId)
    .first<{ n: number }>();
  if ((n?.n ?? 0) >= MAX_HELD) {
    const queued = await db
      .prepare("SELECT 1 AS x FROM held_deliveries WHERE orgid = ? AND subscription_id = ? AND event_id = ?")
      .bind(t.orgid, t.subscriptionId, t.eventId)
      .first();
    if (queued) return "held";
    await shed(db, [t], "shed: the subscription's backlog is full", now);
    return "shed";
  }
  await db
    .prepare("INSERT INTO held_deliveries (orgid, subscription_id, event_id, held_at) VALUES (?, ?, ?, ?) ON CONFLICT (orgid, subscription_id, event_id) DO NOTHING")
    .bind(t.orgid, t.subscriptionId, t.eventId, now)
    .run();
  return "held";
}

/**
 * Send a flowing subscription's oldest waiting deliveries, as many as its
 * cap has room for (and at most `max`). One statement claims them, checking
 * the subscription is flowing and counting its slots, so two pumps racing
 * never send one delivery twice or pass the cap. When the queue send fails the
 * claim is given back and the error thrown. Returns how many were sent.
 */
export async function pump(
  db: D1Database,
  queue: Queue<QueueMessage>,
  orgid: string,
  subscriptionId: string,
  cap: number,
  now: number,
  max: number = cap,
): Promise<number> {
  const { results } = await db
    .prepare(
      `UPDATE held_deliveries SET inflight_at = ?1
       WHERE seq IN (
         SELECT seq FROM held_deliveries
         WHERE orgid = ?2 AND subscription_id = ?3 AND inflight_at IS NULL
           AND EXISTS (SELECT 1 FROM subscriptions WHERE id = ?3 AND orgid = ?2 AND disabled_at IS NULL AND paused_until IS NULL)
         ORDER BY seq
         LIMIT max(0, min(?4, ?5 - (SELECT count(*) FROM held_deliveries WHERE orgid = ?2 AND subscription_id = ?3 AND inflight_at IS NOT NULL))))
       RETURNING seq, event_id AS eventId`,
    )
    .bind(now, orgid, subscriptionId, max, cap)
    .all<{ seq: number; eventId: string }>();
  if (!results.length) return 0;
  const claimed = [...results].sort((a, b) => a.seq - b.seq);
  try {
    await queue.sendBatch(claimed.map((r) => ({ body: { kind: "deliver", orgid, eventId: r.eventId, subscriptionId } satisfies QueueMessage })));
  } catch (err) {
    await db.batch(claimed.map((r) => db.prepare("UPDATE held_deliveries SET inflight_at = NULL WHERE seq = ? AND inflight_at = ?").bind(r.seq, now)));
    throw err;
  }
  return claimed.length;
}

/** A delivery ended (delivered, dead-lettered or dropped): its slot is free. */
export async function finish(db: D1Database, t: Target): Promise<void> {
  await db.prepare("DELETE FROM held_deliveries WHERE orgid = ? AND subscription_id = ? AND event_id = ?").bind(t.orgid, t.subscriptionId, t.eventId).run();
}

/**
 * Admit deliveries and send what the caps allow, oldest first per
 * subscription. Fan-out and redelivery both come through here, so nothing
 * reaches a subscription around its cap or its pause.
 */
export async function admit(db: D1Database, queue: Queue<QueueMessage>, ts: readonly Target[], capFor: (orgid: string) => number, now: number): Promise<{ sent: number; shed: number }> {
  let shedCount = 0;
  for (const t of ts) if ((await hold(db, t, now)) === "shed") shedCount++;
  let sent = 0;
  const subs = new Map<string, string>();
  for (const t of ts) subs.set(t.subscriptionId, t.orgid);
  for (const [sub, orgid] of subs) sent += await pump(db, queue, orgid, sub, capFor(orgid), now);
  return { sent, shed: shedCount };
}

/** Dead letters for deliveries never attempted (shed): listed and redeliverable like any other; no failure is counted. */
async function shed(db: D1Database, ts: readonly Target[], error: string, now: number): Promise<void> {
  if (!ts.length) return;
  await db.batch(
    ts.map((t) =>
      db
        .prepare(
          `INSERT INTO dead_letters (orgid, subscription_id, event_id, attempts, status, error, failed_at)
           VALUES (?, ?, ?, 0, NULL, ?, ?)
           ON CONFLICT (orgid, subscription_id, event_id) DO UPDATE SET error = excluded.error, failed_at = excluded.failed_at, redelivered_at = NULL`,
        )
        .bind(t.orgid, t.subscriptionId, t.eventId, error, now),
    ),
  );
}

/**
 * Resume a paused subscription: its endpoint answered. Announces it once
 * (the conditional update decides) and releases the first batch of its backlog.
 */
export async function resume(db: D1Database, queue: Queue<QueueMessage>, orgid: string, subscriptionId: string, now: number, cap: number): Promise<boolean> {
  const row = await db
    .prepare("UPDATE subscriptions SET paused_until = NULL, pause_count = 0 WHERE id = ? AND orgid = ? AND paused_until IS NOT NULL RETURNING app")
    .bind(subscriptionId, orgid)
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

/** The probe was delivered: its held row is settled. */
export async function settleProbe(db: D1Database, t: Target): Promise<void> {
  await db.prepare("DELETE FROM held_deliveries WHERE orgid = ? AND subscription_id = ? AND event_id = ?").bind(t.orgid, t.subscriptionId, t.eventId).run();
}

/** The probe did not get through: pause again, for longer. The held row stays. */
export async function repause(db: D1Database, t: Target, now: number): Promise<void> {
  await db
    .prepare(`UPDATE subscriptions SET paused_until = ${PAUSE_UNTIL_SQL}, pause_count = pause_count + 1 WHERE id = ? AND orgid = ? AND paused_until IS NOT NULL`)
    .bind(now, t.subscriptionId, t.orgid)
    .run();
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
      const armed = await db
        .prepare(`UPDATE subscriptions SET paused_until = ${PAUSE_UNTIL_SQL} WHERE id = ? AND orgid = ? AND paused_until IS NOT NULL AND paused_until <= ?`)
        .bind(now, s.id, s.orgid, now)
        .run();
      if (!armed.meta.changes) continue;
      const probe = await db
        .prepare("SELECT seq, event_id AS eventId FROM held_deliveries WHERE orgid = ? AND subscription_id = ? AND inflight_at IS NULL ORDER BY seq LIMIT 1")
        .bind(s.orgid, s.id)
        .first<{ seq: number; eventId: string }>();
      if (!probe) {
        // Nothing waiting: flow again. The next delivery is the probe in effect; if it fails for good it pauses again at once.
        await resume(db, queue, s.orgid, s.id, now, capFor(s.orgid));
        continue;
      }
      // The held row stays until the probe is delivered, so a failed probe leaves the backlog in order.
      await queue.send({ kind: "deliver", orgid: s.orgid, eventId: probe.eventId, subscriptionId: s.id, probe: true });
      probes++;
    } catch (err) {
      log.error("probe not sent", { subscription: s.id, ...errorFields(err) });
    }
  }
  // A slot held past the stale limit lost its message: back to waiting, in its place, to be sent again.
  await db.prepare("UPDATE held_deliveries SET inflight_at = NULL WHERE inflight_at IS NOT NULL AND inflight_at <= ?").bind(now - INFLIGHT_STALE_MS).run();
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
  // Held too long: dead letters. Held for a subscription that was deleted or switched off: nothing is owed.
  const { results: old } = await db
    .prepare(
      `SELECT h.seq, h.orgid, h.subscription_id AS subscriptionId, h.event_id AS eventId, s.id AS sid, s.disabled_at AS disabledAt FROM held_deliveries h
       LEFT JOIN subscriptions s ON s.id = h.subscription_id AND s.orgid = h.orgid
       WHERE (h.held_at <= ? AND h.inflight_at IS NULL) OR s.disabled_at IS NOT NULL OR s.id IS NULL ORDER BY h.seq LIMIT ?`,
    )
    .bind(now - HELD_MAX_AGE_MS, SHED_BATCH)
    .all<Target & { seq: number; sid: string | null; disabledAt: number | null }>();
  const stale = old.filter((r) => r.sid !== null && r.disabledAt === null);
  await shed(db, stale, "shed: held longer than seven days while the subscription was paused", now);
  if (old.length) await db.batch(old.map((r) => db.prepare("DELETE FROM held_deliveries WHERE seq = ?").bind(r.seq)));
  return { probes, released, shed: stale.length };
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
