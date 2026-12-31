import type { EventEnvelope } from "@admetos/contracts";
import { UNLINKED_WINDOW_MS } from "./limits.js";

/**
 * Unlinked follow-ups (ADR 0024, "Amendment: the deferred slice"). The bus
 * cannot see a cause nobody names, so an agent that reacts to an event and
 * publishes without `causationid` starts a new chain the hop limit never sees.
 * What the bus can see is that the app was handed an event about a record
 * (a pull lease, or a webhook its endpoint accepted) and then published an
 * agent event about the same record soon after, naming no cause.
 *
 * Such an event is never refused for that and its lineage is never changed:
 * linking it to a guessed cause could turn a legitimate first event into a
 * "cycle" or a hop over the limit. It is flagged (`suspected_cause` on the
 * stored row, `unlinked` in the publish answer) and counted against the
 * agent's unlinked budget; only past that budget is the request refused.
 *
 * A receipt is kept per (org, app, record, actor of the handed event), the
 * newest only, so the rule is a lookup, not a scan, and the publisher's own
 * events coming back to it never count: an agent continuing its own work on a
 * record is not reacting to someone.
 */

/** Note that a subscription's app was handed an event: in the batch that records the delivery. */
export function noteWebhookReceipt(db: D1Database, t: { orgid: string; eventId: string; subscriptionId: string }, now: number): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO receipts (orgid, app, subject, actortype, actorid, event_id, received_at)
       SELECT e.orgid, s.app, e.subject, json_extract(e.envelope, '$.actortype'), json_extract(e.envelope, '$.actorid'), e.id, ?1
       FROM events e JOIN subscriptions s ON s.id = ?2 AND s.orgid = e.orgid
       WHERE e.orgid = ?3 AND e.id = ?4 AND e.subject IS NOT NULL
       ON CONFLICT (orgid, app, subject, actortype, actorid) DO UPDATE SET event_id = excluded.event_id, received_at = excluded.received_at
       WHERE excluded.received_at >= receipts.received_at`,
    )
    .bind(now, t.subscriptionId, t.orgid, t.eventId);
}

/** Receipt rows for exactly the grants made in this D1 batch. The caller
 * joins json_each(picks) to the committed leases using the same predicate
 * for this write and for the response. An unconfirmed pull can still have
 * these receipts, just as it can still hold its leases. */
export function notePullReceipts(
  db: D1Database,
  grants: { sql: string; params: string[] },
  now: number,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO receipts (orgid, app, subject, actortype, actorid, event_id, received_at)
       SELECT e.orgid, c.app, e.subject, json_extract(e.envelope, '$.actortype'), json_extract(e.envelope, '$.actorid'), e.id, ?
       ${grants.sql} AND e.subject IS NOT NULL
       ON CONFLICT (orgid, app, subject, actortype, actorid) DO UPDATE SET event_id = excluded.event_id, received_at = excluded.received_at
       WHERE excluded.received_at >= receipts.received_at`,
    )
    .bind(now, ...grants.params);
}

/** Whether the bus looks for a cause behind `e`: an agent's event about a record, naming no cause. */
export function mayBeUnlinked(e: Pick<EventEnvelope, "actortype" | "causationid" | "subject">): boolean {
  return e.actortype === "agent" && !e.causationid && e.subject !== undefined;
}

/**
 * The event each of `events` most likely followed: the newest event about the
 * same record, by another actor, handed to `app` within the window before
 * `now`. Events that `mayBeUnlinked` rules out are skipped. Keyed by event id.
 */
export async function suspectedCauses(db: D1Database, app: string, events: readonly EventEnvelope[], now: number, windowMs = UNLINKED_WINDOW_MS): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const asked = events.filter(mayBeUnlinked);
  if (!asked.length) return out;
  const found = await db.batch<{ event_id: string }>(
    asked.map((e) =>
      db
        .prepare(
          `SELECT event_id FROM receipts
           WHERE orgid = ? AND app = ? AND subject = ? AND received_at >= ? AND received_at <= ?
             AND NOT (actortype = ? AND actorid = ?) AND event_id <> ?
           ORDER BY received_at DESC, event_id DESC LIMIT 1`,
        )
        .bind(e.orgid, app, e.subject!, now - windowMs, now, e.actortype, e.actorid, e.id),
    ),
  );
  for (const [i, r] of found.entries()) {
    const id = r.results[0]?.event_id;
    if (id) out.set(asked[i]!.id, id);
  }
  return out;
}

/** Cron: forget receipts older than the window; they can no longer flag anything. Returns how many. */
export async function pruneReceipts(db: D1Database, now: number, windowMs = UNLINKED_WINDOW_MS): Promise<number> {
  const r = await db
    .prepare("DELETE FROM receipts WHERE rowid IN (SELECT rowid FROM receipts WHERE received_at < ? LIMIT 5000)")
    .bind(now - windowMs)
    .run();
  return r.meta.changes ?? 0;
}
