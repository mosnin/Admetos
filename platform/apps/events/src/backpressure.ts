import type { QueueMessage } from "./app.js";
import { announce, SUBSCRIPTION_RESUMED_TYPE } from "./failures.js";
import { createLogger, errorFields } from "@admetos/sdk/trace";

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
const TICK_SUBSCRIPTIONS = 100;
const SHED_BATCH = 500;

/** How long the `pauses`-th pause in a row lasts (1-based). */
export function pauseMs(pauses: number): number {
  return Math.min(PAUSE_BASE_MS * 2 ** Math.min(Math.max(0, pauses - 1), 10), PAUSE_MAX_MS);
}

/** The same rule in SQL, over the column `pause_count` as it is before the pause is counted. */
export const PAUSE_UNTIL_SQL = `? + min(${PAUSE_BASE_MS} << min(pause_count, 10), ${PAUSE_MAX_MS})`;

type Target = { orgid: string; eventId: string; subscriptionId: string };

/** Park a delivery for a paused subscription, or shed it to a dead letter when the backlog is full. */
export async function hold(db: D1Database, t: Target, now: number): Promise<"held" | "shed"> {
  const n = await db
    .prepare("SELECT count(*) AS n FROM held_deliveries WHERE orgid = ? AND subscription_id = ?")
    .bind(t.orgid, t.subscriptionId)
    .first<{ n: number }>();
  if ((n?.n ?? 0) >= MAX_HELD) {
    await shed(db, [t], "shed: the subscription is paused and its backlog is full", now);
    return "shed";
  }
  await db
    .prepare("INSERT INTO held_deliveries (orgid, subscription_id, event_id, held_at) VALUES (?, ?, ?, ?) ON CONFLICT (orgid, subscription_id, event_id) DO NOTHING")
    .bind(t.orgid, t.subscriptionId, t.eventId, now)
    .run();
  return "held";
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

/** Enqueue up to `RELEASE_BATCH` of a flowing subscription's held deliveries, oldest first. Returns how many. */
export async function releaseHeld(db: D1Database, queue: Queue<QueueMessage>, orgid: string, subscriptionId: string): Promise<number> {
  const { results } = await db
    .prepare("SELECT seq, event_id AS eventId FROM held_deliveries WHERE orgid = ? AND subscription_id = ? ORDER BY seq LIMIT ?")
    .bind(orgid, subscriptionId, RELEASE_BATCH)
    .all<{ seq: number; eventId: string }>();
  if (!results.length) return 0;
  await queue.sendBatch(results.map((r) => ({ body: { kind: "deliver", orgid, eventId: r.eventId, subscriptionId } satisfies QueueMessage })));
  await db.batch(results.map((r) => db.prepare("DELETE FROM held_deliveries WHERE seq = ?").bind(r.seq)));
  return results.length;
}

/**
 * Resume a paused subscription: its endpoint answered. Announces it once
 * (the conditional update decides) and releases the first batch of its backlog.
 */
export async function resume(db: D1Database, queue: Queue<QueueMessage>, orgid: string, subscriptionId: string, now: number): Promise<boolean> {
  const row = await db
    .prepare("UPDATE subscriptions SET paused_until = NULL, pause_count = 0 WHERE id = ? AND orgid = ? AND paused_until IS NOT NULL RETURNING app")
    .bind(subscriptionId, orgid)
    .first<{ app: string }>();
  if (!row) return false;
  const held = await db.prepare("SELECT count(*) AS n FROM held_deliveries WHERE orgid = ? AND subscription_id = ?").bind(orgid, subscriptionId).first<{ n: number }>();
  await announce(db, queue, { orgid, type: SUBSCRIPTION_RESUMED_TYPE, subject: subscriptionId, data: { subscriptionId, app: row.app, held: held?.n ?? 0 } }, now);
  await releaseHeld(db, queue, orgid, subscriptionId);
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
 * pause lapsed, release backlogs of flowing subscriptions, shed deliveries
 * held too long, and forget held deliveries of subscriptions that are gone.
 */
export async function tickBackpressure(db: D1Database, queue: Queue<QueueMessage>, now: number): Promise<{ probes: number; released: number; shed: number }> {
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
        .prepare("SELECT seq, event_id AS eventId FROM held_deliveries WHERE orgid = ? AND subscription_id = ? ORDER BY seq LIMIT 1")
        .bind(s.orgid, s.id)
        .first<{ seq: number; eventId: string }>();
      if (!probe) {
        // Nothing waiting: flow again. The next delivery is the probe in effect; if it fails for good it pauses again at once.
        await resume(db, queue, s.orgid, s.id, now);
        continue;
      }
      // The held row stays until the probe is delivered, so a failed probe leaves the backlog in order.
      await queue.send({ kind: "deliver", orgid: s.orgid, eventId: probe.eventId, subscriptionId: s.id, probe: true });
      probes++;
    } catch (err) {
      log.error("probe not sent", { subscription: s.id, ...errorFields(err) });
    }
  }
  // Backlogs of flowing subscriptions, a batch each.
  const { results: flowing } = await db
    .prepare(
      `SELECT DISTINCT h.orgid, h.subscription_id AS id FROM held_deliveries h
       JOIN subscriptions s ON s.id = h.subscription_id AND s.orgid = h.orgid
       WHERE s.disabled_at IS NULL AND s.paused_until IS NULL LIMIT ?`,
    )
    .bind(TICK_SUBSCRIPTIONS)
    .all<{ orgid: string; id: string }>();
  for (const s of flowing) {
    try {
      released += await releaseHeld(db, queue, s.orgid, s.id);
    } catch (err) {
      log.error("backlog not released", { subscription: s.id, ...errorFields(err) });
    }
  }
  // Held too long: dead letters. Held for a subscription that was deleted or switched off: nothing is owed.
  const { results: old } = await db
    .prepare(
      `SELECT h.seq, h.orgid, h.subscription_id AS subscriptionId, h.event_id AS eventId, s.id AS sid, s.disabled_at AS disabledAt FROM held_deliveries h
       LEFT JOIN subscriptions s ON s.id = h.subscription_id AND s.orgid = h.orgid
       WHERE h.held_at <= ? OR s.disabled_at IS NOT NULL OR s.id IS NULL ORDER BY h.seq LIMIT ?`,
    )
    .bind(now - HELD_MAX_AGE_MS, SHED_BATCH)
    .all<Target & { seq: number; sid: string | null; disabledAt: number | null }>();
  const stale = old.filter((r) => r.sid !== null && r.disabledAt === null);
  await shed(db, stale, "shed: held longer than seven days while the subscription was paused", now);
  if (old.length) await db.batch(old.map((r) => db.prepare("DELETE FROM held_deliveries WHERE seq = ?").bind(r.seq)));
  return { probes, released, shed: stale.length };
}

/** Held deliveries and the oldest's age, per subscription: the push side's lag signal. */
export async function heldCounts(db: D1Database, orgid: string): Promise<Map<string, { held: number; oldestHeldAt: number | null }>> {
  const { results } = await db
    .prepare("SELECT subscription_id AS id, count(*) AS n, min(held_at) AS oldest FROM held_deliveries WHERE orgid = ? GROUP BY subscription_id")
    .bind(orgid)
    .all<{ id: string; n: number; oldest: number | null }>();
  return new Map(results.map((r) => [r.id, { held: r.n, oldestHeldAt: r.oldest }]));
}
