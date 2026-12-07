import type { Context, Hono } from "hono";
import { z } from "zod";
import { TypeFilter, type EventEnvelope, type InstallationGrant, type Scope } from "@admetos/contracts";
import { grantCovers } from "./installations.js";
import type { BusClaims } from "./app.js";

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
 * Backpressure: a consumer holds at most `MAX_UNACKED` unacknowledged events;
 * beyond that a pull answers nothing until some are acknowledged. The lag
 * (events matching the filter after the acknowledged floor) is on every read.
 */

export const MAX_CONSUMERS_PER_APP = 20;
export const MAX_UNACKED = 1000;
/** Events one pull or one floor move looks at. */
const SCAN = 500;
/** Lag is counted up to this many, then reported as capped. */
const LAG_CAP = 10_000;
const DEFAULT_LEASE_SECONDS = 60;
const DEFAULT_MAX_ATTEMPTS = 5;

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
}

type ConsumerRow = { id: string; orgid: string; app: string; name: string; filter: string; ack_floor: number; max_attempts: number; lease_ms: number; created_at: number };
type PendingRow = { seq: number; subject: string | null; attempts: number; leased_until: number; lease_id: string | null; acked_at: number | null };

/** SQL matching `type` against subscription filters, and its parameters. Empty for `com.admetos.*`. */
export function filterSql(filters: readonly string[]): { sql: string; params: (string | number)[] } {
  if (filters.includes("com.admetos.*")) return { sql: "", params: [] };
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  for (const filter of filters) {
    if (filter.endsWith(".*")) {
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

async function scan(db: D1Database, c: ConsumerRow, after: number): Promise<{ seq: number; id: string; subject: string | null; envelope: string }[]> {
  const f = filterSql([c.filter]);
  const { results } = await db
    .prepare(`SELECT seq, id, subject, envelope FROM events WHERE orgid = ? AND seq > ?${f.sql} ORDER BY seq LIMIT ?`)
    .bind(c.orgid, after, ...f.params, SCAN)
    .all<{ seq: number; id: string; subject: string | null; envelope: string }>();
  return results;
}

async function pendingOf(db: D1Database, c: ConsumerRow): Promise<Map<number, PendingRow>> {
  const { results } = await db
    .prepare("SELECT seq, subject, attempts, leased_until, lease_id, acked_at FROM consumer_pending WHERE consumer_id = ? AND seq > ?")
    .bind(c.id, c.ack_floor)
    .all<PendingRow>();
  return new Map(results.map((r) => [r.seq, r]));
}

/** Move the floor over every acknowledged event at its head, and forget the pending rows under it. */
export async function advanceFloor(db: D1Database, c: ConsumerRow): Promise<number> {
  const pending = await pendingOf(db, c);
  let floor = c.ack_floor;
  for (const ev of await scan(db, c, c.ack_floor)) {
    if (pending.get(ev.seq)?.acked_at == null) break;
    floor = ev.seq;
  }
  if (floor > c.ack_floor) {
    await db.batch([
      db.prepare("UPDATE consumers SET ack_floor = ? WHERE id = ? AND ack_floor < ?").bind(floor, c.id, floor),
      db.prepare("DELETE FROM consumer_pending WHERE consumer_id = ? AND seq <= ?").bind(c.id, floor),
    ]);
  }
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
 * whose lease lapsed after its last attempt is dead-lettered here.
 */
export async function pull(db: D1Database, c: ConsumerRow, max: number, leaseMs: number, now: number): Promise<{ events: Pulled[]; deadLettered: number; full: boolean }> {
  const pending = await pendingOf(db, c);
  let unacked = 0;
  for (const p of pending.values()) if (p.acked_at === null) unacked++;
  if (unacked >= MAX_UNACKED) return { events: [], deadLettered: 0, full: true };

  const blocked = new Set<string>();
  const picks: { seq: number; id: string; subject: string | null; envelope: string; attempt: number; lease: string }[] = [];
  const dead: { seq: number; id: string; attempts: number }[] = [];
  const room = Math.min(max, MAX_UNACKED - unacked);
  for (const ev of await scan(db, c, c.ack_floor)) {
    if (picks.length >= room) break;
    const p = pending.get(ev.seq);
    if (p && p.acked_at !== null) continue;
    if (p && p.leased_until > now) {
      if (ev.subject !== null) blocked.add(ev.subject);
      continue;
    }
    if (ev.subject !== null && blocked.has(ev.subject)) continue;
    if (p && p.attempts >= c.max_attempts) {
      dead.push({ seq: ev.seq, id: ev.id, attempts: p.attempts });
      continue;
    }
    picks.push({ ...ev, attempt: (p?.attempts ?? 0) + 1, lease: randomHex(8) });
    if (ev.subject !== null) blocked.add(ev.subject);
  }

  if (dead.length) {
    await db.batch(
      dead.flatMap((d) => [
        db
          .prepare("UPDATE consumer_pending SET acked_at = ?, dead_lettered_at = ?, lease_id = NULL WHERE consumer_id = ? AND seq = ? AND acked_at IS NULL")
          .bind(now, now, c.id, d.seq),
        db
          .prepare(
            `INSERT INTO dead_letters (orgid, subscription_id, event_id, attempts, status, error, failed_at)
             VALUES (?, ?, ?, ?, NULL, ?, ?)
             ON CONFLICT (orgid, subscription_id, event_id) DO UPDATE SET attempts = excluded.attempts, error = excluded.error, failed_at = excluded.failed_at`,
          )
          .bind(c.orgid, c.id, d.id, d.attempts, `not acknowledged after ${d.attempts} attempts`, now),
      ]),
    );
  }

  let granted: typeof picks = [];
  if (picks.length) {
    // Conditional on the row being free, so two pulls racing for one event hand it out once.
    const res = await db.batch(
      picks.map((p) =>
        db
          .prepare(
            `INSERT INTO consumer_pending (consumer_id, seq, event_id, subject, attempts, leased_until, lease_id)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (consumer_id, seq) DO UPDATE SET attempts = excluded.attempts, leased_until = excluded.leased_until, lease_id = excluded.lease_id
             WHERE consumer_pending.acked_at IS NULL AND consumer_pending.leased_until <= ?`,
          )
          .bind(c.id, p.seq, p.id, p.subject, p.attempt, now + leaseMs, p.lease, now),
      ),
    );
    granted = picks.filter((_, i) => (res[i]?.meta.changes ?? 0) > 0);
  }
  if (dead.length) await advanceFloor(db, c);
  return {
    events: granted.map((p) => ({ id: `${p.seq}.${p.lease}`, attempt: p.attempt, event: JSON.parse(p.envelope) as EventEnvelope })),
    deadLettered: dead.length,
    full: false,
  };
}

/** How far behind the consumer is: the lag signal a worker (or an autoscaler) reads. */
export async function lagOf(db: D1Database, c: ConsumerRow, now: number) {
  const f = filterSql([c.filter]);
  const [count, pending, oldest, dead] = await db.batch<Record<string, number | null>>([
    db
      .prepare(`SELECT count(*) AS n FROM (SELECT 1 FROM events WHERE orgid = ? AND seq > ?${f.sql} LIMIT ?)`)
      .bind(c.orgid, c.ack_floor, ...f.params, LAG_CAP + 1),
    db
      .prepare(
        `SELECT sum(acked_at IS NOT NULL) AS acked, sum(acked_at IS NULL AND lease_id IS NOT NULL AND leased_until > ?) AS inflight,
                sum(acked_at IS NULL AND lease_id IS NULL AND leased_until > ?) AS delayed
         FROM consumer_pending WHERE consumer_id = ? AND seq > ?`,
      )
      .bind(now, now, c.id, c.ack_floor),
    db
      .prepare(
        `SELECT min(received_at) AS at FROM (SELECT received_at FROM events WHERE orgid = ? AND seq > ?${f.sql}
           AND seq NOT IN (SELECT seq FROM consumer_pending WHERE consumer_id = ? AND acked_at IS NOT NULL) ORDER BY seq LIMIT 1)`,
      )
      .bind(c.orgid, c.ack_floor, ...f.params, c.id),
    db.prepare("SELECT count(*) AS n FROM dead_letters WHERE orgid = ? AND subscription_id = ?").bind(c.orgid, c.id),
  ]);
  const total = Number(count!.results[0]?.n ?? 0);
  const acked = Number(pending!.results[0]?.acked ?? 0);
  const at = oldest!.results[0]?.at;
  return {
    pending: Math.max(0, Math.min(total, LAG_CAP) - acked),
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
    const stmts = data.ids.map((h) => {
      const [seq, lease] = h.split(".") as [string, string];
      if (kind === "ack") {
        return db
          .prepare("UPDATE consumer_pending SET acked_at = ?, lease_id = NULL WHERE consumer_id = ? AND seq = ? AND lease_id = ? AND acked_at IS NULL")
          .bind(now, row.id, Number(seq), lease);
      }
      // A nack gives the lease up and holds the event (and so its subject) until the delay passes.
      if (kind === "nack") {
        return db
          .prepare("UPDATE consumer_pending SET leased_until = ?, lease_id = NULL WHERE consumer_id = ? AND seq = ? AND lease_id = ? AND acked_at IS NULL")
          .bind(now + (data.delaySeconds ?? 0) * 1000, row.id, Number(seq), lease);
      }
      return db
        .prepare("UPDATE consumer_pending SET leased_until = ? WHERE consumer_id = ? AND seq = ? AND lease_id = ? AND acked_at IS NULL")
        .bind(now + (data.leaseSeconds ?? row.lease_ms / 1000) * 1000, row.id, Number(seq), lease);
    });
    const res = await db.batch(stmts);
    const done = data.ids.filter((_, i) => (res[i]?.meta.changes ?? 0) > 0);
    // A handle that changed nothing is stale: already acknowledged, or its lease went to another pull.
    const stale = data.ids.filter((_, i) => (res[i]?.meta.changes ?? 0) === 0);
    if (kind === "ack" && done.length) await advanceFloor(db, row);
    return c.json({ [kind === "ack" ? "acked" : kind === "nack" ? "nacked" : "extended"]: done, stale });
  };
  app.post("/v1/consumers/:name/ack", d.requires("events:subscribe"), d.consuming, settle("ack"));
  app.post("/v1/consumers/:name/nack", d.requires("events:subscribe"), d.consuming, settle("nack"));
  app.post("/v1/consumers/:name/extend", d.requires("events:subscribe"), d.consuming, settle("extend"));

  app.get("/v1/consumers/:name/dead-letters", d.requires("events:subscribe"), d.consuming, async (c) => {
    const row = await load(c);
    if (!row) return c.json({ error: "not found" }, 404);
    const { results } = await db
      .prepare(
        `SELECT d.event_id AS eventId, e.type, d.attempts, d.error, d.failed_at AS failedAt FROM dead_letters d
         LEFT JOIN events e ON e.orgid = d.orgid AND e.id = d.event_id
         WHERE d.orgid = ? AND d.subscription_id = ? ORDER BY d.seq LIMIT 100`,
      )
      .bind(row.orgid, row.id)
      .all();
    return c.json({ failures: results });
  });
}
