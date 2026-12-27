import type { Context, Hono } from "hono";
import { z } from "zod";
import { TypeFilter, mayReceiveEvent, parseAppWildcard, type EventEnvelope, type InstallationGrant, type Scope } from "@admetos/contracts";
import { grantCovers } from "./installations.js";
import type { AuditRedelivery, BusClaims } from "./app.js";
import { notePullReceipts } from "./receipts.js";

/**
 * Pull consumers (ADR 0024, specs/events.md "Pull consumers"): a named,
 * durable position in the org's log for one app, for workers that would
 * rather ask for work than receive webhooks. The worker pulls a batch, each
 * event under a lease; it acknowledges what it finished, nacks what should
 * come back later, and extends a lease it needs longer. An event not
 * acknowledged before its lease lapses is handed out again; after
 * `maxAttempts` it is dead-lettered so it stops blocking its subject.
 *
 * Order: at most one event per subject is out at a time, and a subject's
 * events are handed out in log order, so a worker sees one record's events in
 * the order they happened. Events without a subject have no such constraint.
 *
 * Backpressure: a consumer holds at most `MAX_UNACKED` events out (leased, or
 * nacked and waiting out their delay); beyond that a pull answers nothing
 * until some are acknowledged or their leases lapse. The lag (events matching
 * the filter after the acknowledged floor, and dead letters put back) is on
 * every read.
 *
 * Redelivery (ADR 0024 amendment): the app can put dead letters back, one
 * (with its subject's earlier dead letters) or up to 100 at a time, oldest
 * first. A dead letter put back is pending again with fresh attempts and
 * rejoins its subject at its place in log order: the subject's later events
 * not yet handed out wait for it. Asking again changes nothing until it is
 * dead-lettered again.
 */

export const MAX_CONSUMERS_PER_APP = 20;
export const MAX_UNACKED = 1000;
/** Events one pull or one floor move looks at. */
const SCAN = 500;
/** Lag is counted up to this many, then reported as capped. */
const LAG_CAP = 10_000;
const DEFAULT_LEASE_SECONDS = 60;
const DEFAULT_MAX_ATTEMPTS = 5;
/** Dead letters one redelivery request puts back, as for webhook subscriptions. */
export const REDELIVER_BATCH = 100;

const Name = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,62}$/);
const CreateBody = z.object({
  filter: TypeFilter,
  maxAttempts: z.number().int().min(1).max(20).default(DEFAULT_MAX_ATTEMPTS),
  leaseSeconds: z.number().int().min(5).max(3600).default(DEFAULT_LEASE_SECONDS),
  start: z.enum(["now", "beginning"]).default("now"),
});
const PullBody = z.object({ max: z.number().int().min(1).max(100).default(10), leaseSeconds: z.number().int().min(5).max(3600).optional() });
const Handle = z.string().regex(/^\d{1,15}\.[0-9a-f]{16}$/);
const AckBody = z.object({ ids: z.array(Handle).min(1).max(100) });
const NackBody = AckBody.extend({ delaySeconds: z.number().int().min(0).max(3600).default(0) });
const ExtendBody = AckBody.extend({ leaseSeconds: z.number().int().min(5).max(3600).optional() });
const DeadLettersQuery = z.object({
  after: z.string().regex(/^dl_\d{1,15}$/).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(100),
});

type Env = { Variables: { claims: BusClaims } };
type Mw = (c: Context<Env>, next: () => Promise<void>) => Promise<Response | void>;

export interface ConsumerRouteDeps {
  db: D1Database;
  clock: () => number;
  requires: (...scopes: Scope[]) => Mw;
  managing: Mw;
  consuming: Mw;
  installed: (c: Context<Env>) => Promise<InstallationGrant | Response>;
  notGranted: (c: Context<Env>, app: string, filter: string, grant: InstallationGrant) => Response;
  audit: AuditRedelivery;
}

type ConsumerRow = {
  id: string; orgid: string; app: string; name: string; filter: string; ack_floor: number;
  max_attempts: number; lease_ms: number; created_at: number; position_token: string; claim_time: number;
};
type Candidate = {
  seq: number; type: string; subject: string | null;
  attempts: number | null; leased_until: number | null; acked_at: number | null;
};

/** SQL matching `type` against subscription filters, and its parameters. Empty for `com.admetos.*`. */
export function filterSql(filters: readonly string[]): { sql: string; params: (string | number)[] } {
  if (filters.includes("com.admetos.*")) return { sql: "", params: [] };
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  for (const filter of filters) {
    if (parseAppWildcard(filter)) {
      // Types have five segments and no `*`, so GLOB's `*` here stands for exactly one app.
      clauses.push("type GLOB ?");
      params.push(filter);
    } else if (filter.endsWith(".*")) {
      const prefix = filter.slice(0, -1);
      clauses.push("substr(type, 1, ?) = ?");
      params.push(prefix.length, prefix);
    } else {
      clauses.push("type = ?");
      params.push(filter);
    }
  }
  return { sql: ` AND (${clauses.join(" OR ")})`, params };
}

function randomHex(bytes: number): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Only the candidate metadata crosses the D1 boundary. A single snapshot
 * covers the active leases, earlier put-backs and the next log window.
 * A pull rechecks the position and the floor before writing its decision. */
async function candidates(db: D1Database, c: ConsumerRow, now: number) {
  const f = filterSql([c.filter]);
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
         FROM (SELECT seq, type, subject FROM events WHERE orgid = ? AND seq > ?${f.sql} ORDER BY seq LIMIT ?) e
         LEFT JOIN consumer_pending p ON p.consumer_id = ? AND p.seq = e.seq ORDER BY e.seq`,
      )
      .bind(c.orgid, c.ack_floor, ...f.params, SCAN, c.id),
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
  const f = filterSql([c.filter]);
  const { results } = await db
    .prepare(
      `SELECT e.seq, p.acked_at
       FROM (SELECT seq FROM events WHERE orgid = ? AND seq > ?${f.sql} ORDER BY seq LIMIT ?) e
       LEFT JOIN consumer_pending p ON p.consumer_id = ? AND p.seq = e.seq ORDER BY e.seq`,
    )
    .bind(c.orgid, c.ack_floor, ...f.params, SCAN, c.id)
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
  const f = filterSql([c.filter]);
  const [count, pending, oldest, dead, back] = await db.batch<Record<string, number | null>>([
    db
      .prepare(`SELECT count(*) AS n FROM (SELECT 1 FROM events WHERE orgid = ? AND seq > ?${f.sql} LIMIT ?)`)
      .bind(c.orgid, c.ack_floor, ...f.params, LAG_CAP + 1),
    db
      .prepare(
        `SELECT sum(seq > ?1 AND acked_at IS NOT NULL) AS acked, sum(acked_at IS NULL AND lease_id IS NOT NULL AND leased_until > ?2) AS inflight,
                sum(acked_at IS NULL AND lease_id IS NULL AND leased_until > ?2) AS delayed, sum(seq <= ?1 AND acked_at IS NULL) AS putback
         FROM consumer_pending WHERE consumer_id = ?3 AND (seq > ?1 OR acked_at IS NULL)`,
      )
      .bind(c.ack_floor, now, c.id),
    db
      .prepare(
        `SELECT min(received_at) AS at FROM (SELECT received_at FROM events WHERE orgid = ? AND seq > ?${f.sql}
           AND seq NOT IN (SELECT seq FROM consumer_pending WHERE consumer_id = ? AND acked_at IS NOT NULL) ORDER BY seq LIMIT 1)`,
      )
      .bind(c.orgid, c.ack_floor, ...f.params, c.id),
    db.prepare("SELECT count(*) AS n FROM dead_letters WHERE orgid = ? AND subscription_id = ? AND redelivered_at IS NULL").bind(c.orgid, c.id),
    db
      .prepare(
        `SELECT min(e.received_at) AS at FROM consumer_pending p JOIN events e ON e.seq = p.seq AND e.orgid = ?
         WHERE p.consumer_id = ? AND p.seq <= ? AND p.acked_at IS NULL`,
      )
      .bind(c.orgid, c.id, c.ack_floor),
  ]);
  const total = Number(count!.results[0]?.n ?? 0);
  const acked = Number(pending!.results[0]?.acked ?? 0);
  const putback = Number(pending!.results[0]?.putback ?? 0);
  const ats = [oldest!.results[0]?.at, back!.results[0]?.at].filter((x): x is number => x != null).map(Number);
  const at = ats.length ? Math.min(...ats) : null;
  return {
    pending: Math.max(0, Math.min(total, LAG_CAP) - acked) + putback,
    capped: total > LAG_CAP,
    inFlight: Number(pending!.results[0]?.inflight ?? 0),
    delayed: Number(pending!.results[0]?.delayed ?? 0),
    oldestPendingAgeMs: at == null ? null : Math.max(0, now - Number(at)),
    deadLettered: Number(dead!.results[0]?.n ?? 0),
  };
}

function view(c: ConsumerRow, lag: Awaited<ReturnType<typeof lagOf>>) {
  return { name: c.name, filter: c.filter, maxAttempts: c.max_attempts, leaseSeconds: c.lease_ms / 1000, createdAt: c.created_at, lag };
}

async function readBody(c: Context<Env>): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return {};
  }
}

export function consumerRoutes(app: Hono<Env>, d: ConsumerRouteDeps): void {
  const { db, clock } = d;

  const load = async (c: Context<Env>): Promise<ConsumerRow | null> => {
    const name = Name.safeParse(c.req.param("name"));
    if (!name.success) return null;
    const { org, app: who } = c.get("claims");
    return db.prepare("SELECT * FROM consumers WHERE orgid = ? AND app = ? AND name = ?").bind(org.id, who, name.data).first<ConsumerRow>();
  };

  app.put("/v1/consumers/:name", d.requires("events:subscribe"), d.managing, async (c) => {
    const claims = c.get("claims");
    const name = Name.safeParse(c.req.param("name"));
    if (!name.success) return c.json({ error: "name must be 1 to 63 lowercase letters, digits, - or _" }, 400);
    const body = CreateBody.safeParse(await readBody(c));
    if (!body.success) return c.json({ error: "body must be {filter, maxAttempts?, leaseSeconds?, start?}", issues: body.error.issues }, 400);
    const grant = await d.installed(c);
    if (grant instanceof Response) return grant;
    if (!grantCovers(grant, body.data.filter)) return d.notGranted(c, claims.app, body.data.filter, grant);
    const existing = await load(c);
    if (existing) {
      if (existing.filter !== body.data.filter) return c.json({ error: "a consumer by that name exists with another filter" }, 409);
      return c.json(view(existing, await lagOf(db, existing, clock())));
    }
    const count = await db.prepare("SELECT count(*) AS n FROM consumers WHERE orgid = ? AND app = ?").bind(claims.org.id, claims.app).first<{ n: number }>();
    if ((count?.n ?? 0) >= MAX_CONSUMERS_PER_APP) return c.json({ error: "consumer limit reached" }, 409);
    const head =
      body.data.start === "now"
        ? ((await db.prepare("SELECT max(seq) AS s FROM events WHERE orgid = ?").bind(claims.org.id).first<{ s: number | null }>())?.s ?? 0)
        : 0;
    const row: ConsumerRow = {
      id: `con_${randomHex(16)}`,
      orgid: claims.org.id,
      app: claims.app,
      name: name.data,
      filter: body.data.filter,
      ack_floor: head,
      position_token: "",
      claim_time: 0,
      max_attempts: body.data.maxAttempts,
      lease_ms: body.data.leaseSeconds * 1000,
      created_at: clock(),
    };
    await db
      .prepare(
        "INSERT INTO consumers (id, orgid, app, name, filter, ack_floor, max_attempts, lease_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (orgid, app, name) DO NOTHING",
      )
      .bind(row.id, row.orgid, row.app, row.name, row.filter, row.ack_floor, row.max_attempts, row.lease_ms, row.created_at)
      .run();
    const stored = (await load(c))!;
    return c.json(view(stored, await lagOf(db, stored, clock())), 201);
  });

  app.get("/v1/consumers", d.requires("events:subscribe"), d.managing, async (c) => {
    const { org, app: who } = c.get("claims");
    const { results } = await db.prepare("SELECT * FROM consumers WHERE orgid = ? AND app = ? ORDER BY created_at").bind(org.id, who).all<ConsumerRow>();
    const now = clock();
    const consumers = [];
    for (const r of results) consumers.push(view(r, await lagOf(db, r, now)));
    return c.json({ consumers });
  });

  app.get("/v1/consumers/:name", d.requires("events:subscribe"), d.consuming, async (c) => {
    const row = await load(c);
    if (!row) return c.json({ error: "not found" }, 404);
    return c.json(view(row, await lagOf(db, row, clock())));
  });

  app.delete("/v1/consumers/:name", d.requires("events:subscribe"), d.managing, async (c) => {
    const row = await load(c);
    if (!row) return c.json({ error: "not found" }, 404);
    await db.batch([
      db.prepare("DELETE FROM consumer_pending WHERE consumer_id = ?").bind(row.id),
      db.prepare("DELETE FROM dead_letters WHERE orgid = ? AND subscription_id = ?").bind(row.orgid, row.id),
      db.prepare("DELETE FROM consumers WHERE id = ?").bind(row.id),
    ]);
    return c.body(null, 204);
  });

  app.post("/v1/consumers/:name/pull", d.requires("events:subscribe"), d.consuming, async (c) => {
    const row = await load(c);
    if (!row) return c.json({ error: "not found" }, 404);
    const body = PullBody.safeParse(await readBody(c));
    if (!body.success) return c.json({ error: "body must be {max?, leaseSeconds?}", issues: body.error.issues }, 400);
    // Pulling is receiving: the installation must still grant the consumer's filter.
    const grant = await d.installed(c);
    if (grant instanceof Response) return grant;
    if (!grantCovers(grant, row.filter)) return d.notGranted(c, row.app, row.filter, grant);
    const now = clock();
    const out = await pull(db, row, body.data.max, (body.data.leaseSeconds ?? row.lease_ms / 1000) * 1000, now);
    const fresh = (await db.prepare("SELECT * FROM consumers WHERE id = ?").bind(row.id).first<ConsumerRow>()) ?? row;
    return c.json({ events: out.events, full: out.full, lag: await lagOf(db, fresh, now) });
  });

  const settle = (kind: "ack" | "nack" | "extend") => async (c: Context<Env>) => {
    const row = await load(c);
    if (!row) return c.json({ error: "not found" }, 404);
    const schema = kind === "ack" ? AckBody : kind === "nack" ? NackBody : ExtendBody;
    const body = schema.safeParse(await readBody(c));
    if (!body.success) return c.json({ error: "body must be {ids: [1..100]}", issues: body.error.issues }, 400);
    const now = clock();
    const data = body.data as { ids: string[]; delaySeconds?: number; leaseSeconds?: number };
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
    return c.json({ [kind === "ack" ? "acked" : kind === "nack" ? "nacked" : "extended"]: done, stale });
  };
  app.post("/v1/consumers/:name/ack", d.requires("events:subscribe"), d.consuming, settle("ack"));
  app.post("/v1/consumers/:name/nack", d.requires("events:subscribe"), d.consuming, settle("nack"));
  app.post("/v1/consumers/:name/extend", d.requires("events:subscribe"), d.consuming, settle("extend"));

  app.get("/v1/consumers/:name/dead-letters", d.requires("events:subscribe"), d.consuming, async (c) => {
    const row = await load(c);
    if (!row) return c.json({ error: "not found" }, 404);
    const q = DeadLettersQuery.safeParse(c.req.query());
    if (!q.success) return c.json({ error: "invalid query", issues: q.error.issues }, 400);
    const { results } = await db
      .prepare(
        `SELECT d.seq, d.event_id AS eventId, e.type, e.subject, d.attempts, d.error, d.failed_at AS failedAt, d.redelivered_at AS redeliveredAt
         FROM dead_letters d LEFT JOIN events e ON e.orgid = d.orgid AND e.id = d.event_id
         WHERE d.orgid = ? AND d.subscription_id = ? AND d.seq > ? ORDER BY d.seq LIMIT ?`,
      )
      .bind(row.orgid, row.id, q.data.after ? Number(q.data.after.slice(3)) : 0, q.data.limit)
      .all<{ seq: number } & Record<string, unknown>>();
    const failures = results.map(({ seq, ...r }) => ({ id: `dl_${seq}`, ...r }));
    return c.json({ failures, next: results.length === q.data.limit ? failures[failures.length - 1]!.id : null });
  });

  /**
   * Put dead letters back (ADR 0024 amendment): the same shape, scope, rate
   * class and checks as redelivering a subscription's. The installation must
   * still grant the consumer's filter. Audited in the same batch.
   */
  const redeliver = async (c: Context<Env>, which: number | null) => {
    const row = await load(c);
    if (!row) return c.json({ error: "not found" }, 404);
    if (which !== null) {
      const dl = await db.prepare("SELECT seq FROM dead_letters WHERE orgid = ? AND subscription_id = ? AND seq = ?").bind(row.orgid, row.id, which).first();
      if (!dl) return c.json({ error: "not found" }, 404);
    }
    const grant = await d.installed(c);
    if (grant instanceof Response) return grant;
    if (!grantCovers(grant, row.filter)) return d.notGranted(c, row.app, row.filter, grant);
    const claims = c.get("claims");
    const now = clock();
    const marked = await redeliverDeadLetters(db, row, which, now, (among, positionToken) =>
      d.audit(db, claims, { kind: "consumer", id: row.id }, { positionToken, among }, now));
    if (marked === null) return c.json({ error: "consumer changed, read the dead letters again" }, 409);
    return c.json({ redelivered: marked.map((seq) => `dl_${seq}`) }, 202);
  };
  app.post("/v1/consumers/:name/redeliver", d.requires("events:subscribe"), d.managing, (c) => redeliver(c, null));
  app.post("/v1/consumers/:name/dead-letters/:id/redeliver", d.requires("events:subscribe"), d.managing, async (c) => {
    const m = /^dl_(\d{1,15})$/.exec(c.req.param("id") ?? "");
    if (!m) return c.json({ error: "not found" }, 404);
    return redeliver(c, Number(m[1]));
  });
}
