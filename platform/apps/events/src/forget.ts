import { ACCOUNTS_APP, ACCOUNTS_EVENT_TYPES, OrganizationDeletedData, PersonErasedData, accountsUrn, type EventEnvelope } from "@admetos/contracts";
import { HELD_MAX_AGE_MS } from "./backpressure.js";

/**
 * What the bus forgets when Accounts says to (ADR 0020, specs/events.md
 * "Forgetting"). Two of Accounts' events, and only from Accounts with a token
 * for the org they are published in, about that org:
 *
 * - `organization.deleted`: everything the bus holds for the workspace is
 *   deleted once `ORG_PURGE_GRACE_MS` has passed, so the workspace's last
 *   events (this one included) are delivered or shed first. From then on the
 *   bus refuses events into it.
 * - `person.erased`: in that workspace, every event the person acted in, or
 *   that names them in its origin chain, has them replaced by `ERASED`; their
 *   receipts and the redeliveries they asked for stop naming them; their
 *   Accounts record leaves the graph.
 *
 * Both are recorded in the publish batch and done by the cron in bounded
 * steps, so neither makes a publish slow and a large workspace takes several
 * runs. Every step is idempotent.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** A day past the week a held delivery may wait, so nothing still owed to an app is deleted under it. */
export const ORG_PURGE_GRACE_MS = HELD_MAX_AGE_MS + DAY_MS;
/** What an erased person's id is replaced with. */
export const ERASED = "erased";
/** Rows one step deletes or rewrites, per table. */
export const FORGET_BATCH = 500;
/** Workspaces and erasures one cron run works on. */
const PER_RUN = 10;

/**
 * The rows that record what to forget, to run in the publish batch after the event's insert. Empty for anything else,
 * including Accounts' word about a workspace published from another one's token under a consent grant.
 */
export function forgetStatements(db: D1Database, e: EventEnvelope, publisherApp: string, publisherOrg: string, now: number): D1PreparedStatement[] {
  if (publisherApp !== ACCOUNTS_APP || publisherOrg !== e.orgid) return [];
  if (e.type === ACCOUNTS_EVENT_TYPES.organizationDeleted) {
    const data = OrganizationDeletedData.safeParse(e.data);
    if (!data.success || data.data.org !== e.orgid) return [];
    return [
      db
        .prepare("INSERT INTO org_purges (orgid, requested_at, purge_after) VALUES (?, ?, ?) ON CONFLICT (orgid) DO NOTHING")
        .bind(e.orgid, now, now + ORG_PURGE_GRACE_MS),
    ];
  }
  if (e.type === ACCOUNTS_EVENT_TYPES.personErased) {
    const data = PersonErasedData.safeParse(e.data);
    if (!data.success || data.data.org !== e.orgid) return [];
    // Up to the newest event now, this one included: the person can act in nothing after it.
    return [
      db
        .prepare(
          `INSERT INTO erasures (orgid, user_id, requested_at, upto_seq, cursor_seq)
           SELECT ?1, ?2, ?3, COALESCE((SELECT MAX(seq) FROM events WHERE orgid = ?1), 0), 0
           ON CONFLICT (orgid, user_id) DO NOTHING`,
        )
        .bind(e.orgid, data.data.userId, now),
    ];
  }
  return [];
}

/** Whether any of `orgids` was deleted and its purge is due: the bus then takes no more events into it. */
export async function deletedOrgs(db: D1Database, orgids: readonly string[], now: number): Promise<Set<string>> {
  const { results } = await db
    .prepare("SELECT orgid FROM org_purges WHERE purge_after <= ? AND orgid IN (SELECT value FROM json_each(?))")
    .bind(now, JSON.stringify([...new Set(orgids)]))
    .all<{ orgid: string }>();
  return new Set(results.map((r) => r.orgid));
}

/** Every table the bus keeps per workspace, as a bounded delete of up to `?2` rows for org `?1`. */
const PURGES: readonly string[] = [
  // Pending rows are reached only through their consumer, so a consumer goes only once none are left.
  "DELETE FROM consumer_pending WHERE rowid IN (SELECT p.rowid FROM consumer_pending p JOIN consumers c ON c.id = p.consumer_id WHERE c.orgid = ?1 LIMIT ?2)",
  "DELETE FROM consumers WHERE rowid IN (SELECT c.rowid FROM consumers c WHERE c.orgid = ?1 AND NOT EXISTS (SELECT 1 FROM consumer_pending p WHERE p.consumer_id = c.id) LIMIT ?2)",
  ...[
    "events",
    "outbox",
    "deliveries",
    "dead_letters",
    "held_deliveries",
    "subscriptions",
    "pending_webhooks",
    "objects",
    "links",
    "receipts",
    "redelivery_audit",
    "agent_holds",
    "erasures",
  ].map((t) => `DELETE FROM ${t} WHERE rowid IN (SELECT rowid FROM ${t} WHERE orgid = ?1 LIMIT ?2)`),
  // Consents the workspace gave, and consents it was given.
  "DELETE FROM consent_grants WHERE rowid IN (SELECT rowid FROM consent_grants WHERE orgid = ?1 OR grantee_org = ?1 LIMIT ?2)",
];

/**
 * One step of each due purge: up to `batch` rows per table. A workspace with
 * nothing left is marked done; its row stays, so the bus keeps refusing events
 * into it. Done rows are checked again for a day, for anything that was in
 * flight when the purge began.
 */
async function purgeDeletedOrgs(db: D1Database, now: number, batch: number): Promise<number> {
  const { results } = await db
    // Unfinished purges first: a finished workspace's recheck must never hold up another's deletion.
    .prepare("SELECT orgid FROM org_purges WHERE purge_after <= ?1 AND (done_at IS NULL OR done_at > ?2) ORDER BY done_at IS NOT NULL, purge_after LIMIT ?3")
    .bind(now, now - DAY_MS, PER_RUN)
    .all<{ orgid: string }>();
  let rows = 0;
  for (const { orgid } of results) {
    const done = await db.batch(PURGES.map((sql) => db.prepare(sql).bind(orgid, batch)));
    const deleted = done.reduce((n, r) => n + (r.meta.changes ?? 0), 0);
    rows += deleted;
    if (!deleted) await db.prepare("UPDATE org_purges SET done_at = COALESCE(done_at, ?) WHERE orgid = ?").bind(now, orgid).run();
  }
  return rows;
}

/**
 * One step of each pending erasure: the next `batch` events of the workspace
 * up to the erasure's, rewritten where they name the person; once past the
 * last, the rest (receipts, redelivery audit, the graph) and the erasure is
 * done.
 */
async function eraseOnePerson(db: D1Database, e: { orgid: string; user_id: string; upto_seq: number; cursor_seq: number }, now: number, batch: number): Promise<number> {
  const chainEntry = `user:${encodeURIComponent(e.user_id)}#`;
  const step = await db
    .prepare("SELECT MAX(seq) AS last FROM (SELECT seq FROM events WHERE orgid = ? AND seq > ? AND seq <= ? ORDER BY seq LIMIT ?)")
    .bind(e.orgid, e.cursor_seq, e.upto_seq, batch)
    .first<{ last: number | null }>();
  const last = step?.last ?? null;
  if (last !== null) {
    const r = await db.batch([
      db
        .prepare(
          `UPDATE events SET envelope = json_set(
             CASE WHEN instr(COALESCE(json_extract(envelope, '$.originchain'), ''), ?3) > 0
                  THEN json_set(envelope, '$.originchain', replace(json_extract(envelope, '$.originchain'), ?3, 'user:${ERASED}#'))
                  ELSE envelope END,
             '$.actorid',
             CASE WHEN json_extract(envelope, '$.actortype') = 'user' AND json_extract(envelope, '$.actorid') = ?2 THEN '${ERASED}'
                  ELSE json_extract(envelope, '$.actorid') END)
           WHERE orgid = ?1 AND seq > ?4 AND seq <= ?5
             AND ((json_extract(envelope, '$.actortype') = 'user' AND json_extract(envelope, '$.actorid') = ?2)
               OR instr(COALESCE(json_extract(envelope, '$.originchain'), ''), ?3) > 0)`,
        )
        .bind(e.orgid, e.user_id, chainEntry, e.cursor_seq, last),
      db.prepare("UPDATE erasures SET cursor_seq = ? WHERE orgid = ? AND user_id = ?").bind(last, e.orgid, e.user_id),
    ]);
    return r[0]!.meta.changes ?? 0;
  }
  const person = accountsUrn("person", e.user_id);
  await db.batch([
    db.prepare("DELETE FROM receipts WHERE orgid = ? AND actortype = 'user' AND actorid = ?").bind(e.orgid, e.user_id),
    db.prepare("UPDATE redelivery_audit SET principal = ? WHERE orgid = ? AND principal = ?").bind(ERASED, e.orgid, e.user_id),
    db.prepare("UPDATE redelivery_audit SET actor = ? WHERE orgid = ? AND actor = ?").bind(ERASED, e.orgid, e.user_id),
    db.prepare("DELETE FROM objects WHERE orgid = ? AND urn = ?").bind(e.orgid, person),
    db.prepare("DELETE FROM links WHERE orgid = ? AND (from_urn = ? OR to_urn = ?)").bind(e.orgid, person, person),
    db.prepare("UPDATE erasures SET done_at = ? WHERE orgid = ? AND user_id = ?").bind(now, e.orgid, e.user_id),
  ]);
  return 0;
}

/** The cron's share: purges that are due, then erasures, each a bounded step. */
export async function forget(db: D1Database, now: number, batch = FORGET_BATCH): Promise<{ purged: number; erased: number }> {
  const purged = await purgeDeletedOrgs(db, now, batch);
  const { results } = await db
    .prepare("SELECT orgid, user_id, upto_seq, cursor_seq FROM erasures WHERE done_at IS NULL ORDER BY requested_at LIMIT ?")
    .bind(PER_RUN)
    .all<{ orgid: string; user_id: string; upto_seq: number; cursor_seq: number }>();
  let erased = 0;
  for (const e of results) erased += await eraseOnePerson(db, e, now, batch);
  return { purged, erased };
}
