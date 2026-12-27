import type { QueueMessage } from "./app.js";
import { MAX_HELD, pump, waiting } from "./backpressure.js";
import { createLogger, errorFields } from "@admetos/sdk/trace";

const log = createLogger("events");

export type ReplaySelection = { sql: string; params: string[] };

/**
 * A replay is already a dead letter. Leave the original failure unmarked
 * when there is no room. Recheck which candidates are still eligible, put
 * them in the queue in their original order, audit and mark only those now
 * present. D1 runs all four statements in one transaction before any send.
 */
export async function replayWebhooks(
  db: D1Database, queue: Queue<QueueMessage>,
  target: { orgid: string; app: string; subscriptionId: string; among: number[] },
  audit: (accepted: ReplaySelection) => D1PreparedStatement,
  cap: number, now: number,
): Promise<string[]> {
  const { orgid, app, subscriptionId, among } = target;
  const eligible = `FROM dead_letters d
    JOIN subscriptions s ON s.orgid = d.orgid AND s.id = d.subscription_id
    WHERE d.orgid = ? AND d.subscription_id = ? AND s.app = ? AND s.disabled_at IS NULL
      AND d.redelivered_at IS NULL AND d.seq IN (SELECT value FROM json_each(?))`;
  const present = `EXISTS (
    SELECT 1 FROM held_deliveries h WHERE h.orgid = d.orgid AND h.subscription_id = d.subscription_id
      AND h.event_id = d.event_id
  )`;
  const params = [orgid, subscriptionId, app, JSON.stringify(among)];
  const sql = `SELECT d.seq ${eligible} AND ${present} ORDER BY d.seq`;
  const result = await db.batch<{seq: number}>([
    db.prepare(
      `INSERT INTO held_deliveries (orgid, subscription_id, event_id, held_at)
       SELECT ?1, ?2, d.event_id, ?3 ${eligible} AND NOT ${present} ORDER BY d.seq
       LIMIT max(0, ${MAX_HELD} - ${waiting("?2")})`,
    ).bind(orgid, subscriptionId, now, ...params),
    db.prepare(sql).bind(...params),
    audit({sql, params}),
    db.prepare(`UPDATE dead_letters SET redelivered_at = ? WHERE seq IN (${sql})`).bind(now, ...params),
  ]);
  const ids = result[1]!.results.map(r => `dl_${r.seq}`);
  if (ids.length) {
    try {
      await pump(db, queue, orgid, subscriptionId, cap, now);
    } catch (err) {
      // The request committed. A send failure cannot revoke admission or
      // erase the audit. The next tick can recover its waiting work.
      log.error("redelivery queued for cron", { subscription: subscriptionId, ...errorFields(err) });
    }
  }
  return ids;
}
