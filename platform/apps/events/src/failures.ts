import { createEvent } from "@admetos/sdk/events";
import type { QueueMessage } from "./app.js";
import { outboxInsert, sendOutbox } from "./outbox.js";
import { createLogger, errorFields } from "@admetos/sdk/trace";

const log = createLogger("events");

/**
 * Failed deliveries (specs/events.md, "Failed deliveries"). A delivery that
 * fails for good, retries exhausted or a failure retrying cannot fix, becomes
 * a dead letter the subscribing app can list and ask to redeliver. A
 * subscription that keeps failing is turned off, and the bus says so with an
 * event in the org's log; only the app turns it back on.
 */

/** Attempts per delivery: the first and the queue's max_retries (4, wrangler.toml). */
export const MAX_DELIVERY_ATTEMPTS = 5;
/** Exhausted deliveries in a row that turn a subscription off. */
export const DISABLE_AFTER_FAILURES = 10;
/** Failing this long with no success in between also turns it off. */
export const DISABLE_AFTER_FAILING_MS = 24 * 60 * 60 * 1000;

/** The bus's own app id: the source and system actor of the notices it publishes. */
export const BUS_APP = "events";
export const SUBSCRIPTION_DISABLED_TYPE = "com.admetos.events.subscription.disabled";

type Target = { orgid: string; eventId: string; subscriptionId: string };

/** A failed attempt that will be retried: start the failure clock if it is not running. */
export async function noteFailedAttempt(db: D1Database, t: Target, now: number): Promise<void> {
  await db
    .prepare("UPDATE subscriptions SET failing_since = COALESCE(failing_since, ?) WHERE id = ? AND orgid = ?")
    .bind(now, t.subscriptionId, t.orgid)
    .run();
}

/** A delivered event: the subscription is healthy again, and a dead letter for this event is settled. */
export async function noteDelivered(db: D1Database, t: Target): Promise<void> {
  await db.batch([
    db
      .prepare("UPDATE subscriptions SET consecutive_failures = 0, failing_since = NULL WHERE id = ? AND orgid = ?")
      .bind(t.subscriptionId, t.orgid),
    db
      .prepare("DELETE FROM dead_letters WHERE orgid = ? AND subscription_id = ? AND event_id = ?")
      .bind(t.orgid, t.subscriptionId, t.eventId),
  ]);
}

/**
 * Record a delivery that failed for good, count it against the subscription,
 * and turn the subscription off when it has failed `DISABLE_AFTER_FAILURES`
 * times in a row or for `DISABLE_AFTER_FAILING_MS`. Returns whether this call
 * turned it off.
 */
export async function deadLetter(
  db: D1Database,
  queue: Queue<QueueMessage>,
  t: Target,
  last: { attempts: number; status: number | null; error: string | null },
  now: number,
): Promise<boolean> {
  await db.batch([
    db
      .prepare(
        `INSERT INTO dead_letters (orgid, subscription_id, event_id, attempts, status, error, failed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (orgid, subscription_id, event_id) DO UPDATE SET
           attempts = excluded.attempts, status = excluded.status, error = excluded.error,
           failed_at = excluded.failed_at, redelivered_at = NULL`,
      )
      .bind(t.orgid, t.subscriptionId, t.eventId, last.attempts, last.status, last.error?.slice(0, 500) ?? null, now),
    db
      .prepare(
        "UPDATE subscriptions SET consecutive_failures = consecutive_failures + 1, failing_since = COALESCE(failing_since, ?) WHERE id = ? AND orgid = ?",
      )
      .bind(now, t.subscriptionId, t.orgid),
  ]);

  // One conditional update decides, so two consumers cannot both turn it off and both announce it.
  const off = await db
    .prepare(
      `UPDATE subscriptions SET disabled_at = ?, disabled_reason = 'failing'
       WHERE id = ? AND orgid = ? AND disabled_at IS NULL
         AND (consecutive_failures >= ? OR failing_since <= ?)
       RETURNING app, consecutive_failures AS failures, failing_since AS since`,
    )
    .bind(now, t.subscriptionId, t.orgid, DISABLE_AFTER_FAILURES, now - DISABLE_AFTER_FAILING_MS)
    .first<{ app: string; failures: number; since: number }>();
  if (!off) return false;
  await announceDisabled(db, queue, { orgid: t.orgid, subscriptionId: t.subscriptionId, app: off.app, failures: off.failures, since: off.since }, now);
  return true;
}

/**
 * The notice: `com.admetos.events.subscription.disabled`, published by the bus
 * itself into the org's log through the outbox, so it fans out and shows in
 * activity like any event. It names the subscription, never its endpoint.
 */
async function announceDisabled(
  db: D1Database,
  queue: Queue<QueueMessage>,
  n: { orgid: string; subscriptionId: string; app: string; failures: number; since: number },
  now: number,
): Promise<void> {
  const e = createEvent({
    source: `adm://${BUS_APP}`,
    type: SUBSCRIPTION_DISABLED_TYPE,
    time: new Date(now).toISOString(),
    subject: n.subscriptionId,
    orgid: n.orgid,
    actortype: "system",
    actorid: BUS_APP,
    data: {
      subscriptionId: n.subscriptionId,
      app: n.app,
      reason: "failing",
      consecutiveFailures: n.failures,
      failingSince: new Date(n.since).toISOString(),
    },
  });
  await db.batch([
    db
      .prepare(
        `INSERT INTO events (orgid, id, type, source, publisher_org, publisher_app, envelope, received_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (orgid, id) DO NOTHING`,
      )
      .bind(e.orgid, e.id, e.type, e.source, e.orgid, BUS_APP, JSON.stringify(e), now),
    outboxInsert(db, e.orgid, e.id, now),
  ]);
  try {
    await sendOutbox(db, queue, [{ orgid: e.orgid, event_id: e.id }], now);
  } catch (err) {
    // The notice is on record; the cron sends it once the lease lapses.
    log.error("notice send failed; left in outbox", errorFields(err));
  }
}
