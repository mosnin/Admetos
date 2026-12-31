import { createEvent } from "@admetos/sdk/events";
import type { QueueMessage } from "./app.js";
import { deliveryClaim, type DeliveryTarget } from "./delivery-claim.js";
import { outboxInsert, sendOutbox } from "./outbox.js";
import { insertEvent } from "./chain.js";
import { PAUSE_UNTIL_SQL } from "./backpressure.js";
import { noteWebhookReceipt } from "./receipts.js";
import { createLogger, errorFields } from "@admetos/sdk/trace";

const log = createLogger("events");

/**
 * Failed deliveries (specs/events.md, "Failed deliveries"). A delivery that
 * fails for good, retries exhausted or a failure retrying cannot fix, becomes
 * a dead letter the subscribing app can list and ask to redeliver. A
 * subscription that keeps failing is paused (ADR 0024, backpressure.ts): its
 * deliveries wait instead of failing, a probe tests the endpoint, and a
 * success resumes it. The bus says so with an event in the org's log.
 */

/** Attempts per delivery: the first and the queue's max_retries (4, wrangler.toml). */
export const MAX_DELIVERY_ATTEMPTS = 5;
/** Exhausted deliveries in a row that pause a subscription. */
export const PAUSE_AFTER_FAILURES = 10;
/** Failing this long with no success in between also pauses it. */
export const PAUSE_AFTER_FAILING_MS = 24 * 60 * 60 * 1000;

/** The bus's own app id: the source and system actor of the notices it publishes. */
export const BUS_APP = "events";
export const SUBSCRIPTION_PAUSED_TYPE = "com.admetos.events.subscription.paused";
export const SUBSCRIPTION_RESUMED_TYPE = "com.admetos.events.subscription.resumed";

/** A retry retains the slot. A late result after settlement cannot start a new failure clock. */
export async function noteFailedAttempt(db: D1Database, t: DeliveryTarget, now: number): Promise<boolean> {
  const claim = deliveryClaim(t);
  const updated = await db.prepare(
    `UPDATE subscriptions SET failing_since = COALESCE(failing_since, ?)
     WHERE id = ? AND orgid = ? AND ${claim.exists}`,
  ).bind(now, t.subscriptionId, t.orgid, ...claim.args).run();
  return updated.meta.changes > 0;
}

/**
 * Every accepted POST really did hand the app the event, including a
 * duplicate. Keep that receipt. Only the current owner can reset health,
 * settle a dead letter and end the delivery, all in one transaction.
 */
export async function noteDelivered(db: D1Database, t: DeliveryTarget, now: number): Promise<boolean> {
  const claim = deliveryClaim(t);
  const result = await db.batch([
    noteWebhookReceipt(db, t, now),
    db.prepare(
      `UPDATE subscriptions SET consecutive_failures = 0, failing_since = NULL
       WHERE id = ? AND orgid = ? AND ${claim.exists}`,
    ).bind(t.subscriptionId, t.orgid, ...claim.args),
    db.prepare(
      `DELETE FROM dead_letters WHERE orgid = ? AND subscription_id = ? AND event_id = ? AND ${claim.exists}`,
    ).bind(t.orgid, t.subscriptionId, t.eventId, ...claim.args),
    claim.remove(db),
  ]);
  // Deleting a waiting probe can count twice on D1, including its trigger.
  return result[3]!.meta.changes > 0;
}

/**
 * Record a delivery that failed for good, count it against the subscription,
 * and pause the subscription when it has failed `PAUSE_AFTER_FAILURES` times
 * in a row or for `PAUSE_AFTER_FAILING_MS`. Returns whether this call
 * settled a current claim.
 */
export async function deadLetter(
  db: D1Database,
  queue: Queue<QueueMessage>,
  t: DeliveryTarget,
  last: { attempts: number; status: number | null; error: string | null },
  now: number,
): Promise<boolean> {
  const claim = deliveryClaim(t);
  const result = await db.batch([
    db.prepare(
      `INSERT INTO dead_letters (orgid, subscription_id, event_id, attempts, status, error, failed_at)
       SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${claim.exists}
       ON CONFLICT (orgid, subscription_id, event_id) DO UPDATE SET
         attempts = excluded.attempts, status = excluded.status, error = excluded.error,
         failed_at = excluded.failed_at, redelivered_at = NULL`,
    ).bind(t.orgid, t.subscriptionId, t.eventId, last.attempts, last.status,
      last.error?.slice(0, 500) ?? null, now, ...claim.args),
    db.prepare(
      `UPDATE subscriptions SET consecutive_failures = consecutive_failures + 1,
       failing_since = COALESCE(failing_since, ?) WHERE id = ? AND orgid = ? AND ${claim.exists}`,
    ).bind(now, t.subscriptionId, t.orgid, ...claim.args),
    claim.remove(db),
  ]);
  if (!result[2]!.meta.changes) return false;

  // One conditional update decides, so two consumers cannot both pause it and both announce it.
  const paused = await db
    .prepare(
      `UPDATE subscriptions SET paused_until = ${PAUSE_UNTIL_SQL}, pause_count = pause_count + 1, probe_claim = ''
       WHERE id = ? AND orgid = ? AND disabled_at IS NULL AND paused_until IS NULL
         AND (consecutive_failures >= ? OR failing_since <= ?)
       RETURNING app, consecutive_failures AS failures, failing_since AS since, paused_until AS until`,
    )
    .bind(now, t.subscriptionId, t.orgid, PAUSE_AFTER_FAILURES, now - PAUSE_AFTER_FAILING_MS)
    .first<{ app: string; failures: number; since: number; until: number }>();
  if (!paused) return true;
  await announce(
    db,
    queue,
    {
      orgid: t.orgid,
      type: SUBSCRIPTION_PAUSED_TYPE,
      subject: t.subscriptionId,
      data: {
        subscriptionId: t.subscriptionId,
        app: paused.app,
        reason: "failing",
        consecutiveFailures: paused.failures,
        failingSince: new Date(paused.since).toISOString(),
        probeAt: new Date(paused.until).toISOString(),
      },
    },
    now,
  );
  return true;
}

/**
 * A notice from the bus itself (`com.admetos.events.subscription.*`),
 * published into the org's log through the outbox, so it fans out and shows
 * in activity like any event. It names the subscription, never its endpoint.
 */
export async function announce(
  db: D1Database,
  queue: Queue<QueueMessage>,
  n: { orgid: string; type: string; subject: string; data: Record<string, unknown>; id?: string },
  now: number,
): Promise<void> {
  const e = createEvent({
    // A notice given an id is published once per id: a second announce of it stores nothing and sends nothing (ADR 0039).
    ...(n.id ? { id: n.id } : {}),
    source: `adm://${BUS_APP}`,
    type: n.type,
    time: new Date(now).toISOString(),
    subject: n.subject,
    orgid: n.orgid,
    actortype: "system",
    actorid: BUS_APP,
    data: n.data,
  });
  const [stored] = await db.batch([insertEvent(db, e, e.orgid, BUS_APP, now), outboxInsert(db, e.orgid, e.id, now)]);
  // Already stored under that id: its outbox row was written with it, and sent or left for the cron then.
  if (n.id && !stored?.meta.changes) return;
  try {
    await sendOutbox(db, queue, [{ orgid: e.orgid, event_id: e.id }], now);
  } catch (err) {
    // The notice is on record; the cron sends it once the lease lapses.
    log.error("notice send failed; left in outbox", errorFields(err));
  }
}
