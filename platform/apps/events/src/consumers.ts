import type { Context, Hono } from "hono";
import { z } from "zod";
import {
  CONSUMER_LIMITS as limits, ConsumerBinding, ConsumerName as Name, ConsumerRequest, TypeFilter,
  type InstallationGrant, type Scope,
} from "@admetos/contracts";
import { lagOf, pull, randomHex, redeliverDeadLetters, settleLeases, type ConsumerRow } from "./consumer-store.js";
import { grantCovers } from "./installations.js";
import type { AuditRedelivery, BusClaims } from "./app.js";

export { advanceFloor, lagOf, MAX_UNACKED, pull, type Pulled, redeliverDeadLetters, REDELIVER_BATCH } from "./consumer-store.js";
export { filterSql } from "./consumer-log.js";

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

export const MAX_CONSUMERS_PER_APP = limits.positions;
const seconds = z.number().int().min(limits.leaseMinSeconds).max(limits.leaseMaxSeconds);
const CreateBody = z.object({
  filter: TypeFilter,
  maxAttempts: z.number().int().min(1).max(limits.attempts).default(limits.defaultAttempts),
  leaseSeconds: seconds.default(limits.defaultLeaseSeconds),
  start: z.enum(["now", "beginning"]).default("now"),
});
const PullBody = z.object({ max: z.number().int().min(1).max(limits.batch).default(limits.defaultBatch), leaseSeconds: seconds.optional() });
const Handle = z.string().regex(/^\d{1,15}\.[0-9a-f]{16}$/);
const AckBody = z.object({ ids: z.array(Handle).min(1).max(limits.batch) });
const NackBody = AckBody.extend({ delaySeconds: z.number().int().min(0).max(limits.delayMaxSeconds).default(0) });
const ExtendBody = AckBody.extend({ leaseSeconds: seconds.optional() });
const DeadLettersQuery = z.object({
  after: z.string().regex(/^dl_\d{1,15}$/).optional(),
  limit: z.coerce.number().int().min(1).max(limits.batch).default(limits.batch),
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

function view(c: ConsumerRow, lag: Awaited<ReturnType<typeof lagOf>>) {
  return { name: c.name, filter: c.filter, maxAttempts: c.max_attempts, leaseSeconds: c.lease_ms / 1000, createdAt: c.created_at, lag };
}

function binding(c: ConsumerRow): ConsumerBinding {
  return {
    consumerVersion: 1, id: c.id, orgId: c.orgid, appId: c.app, name: c.name, filter: c.filter,
    maxAttempts: c.max_attempts, leaseSeconds: c.lease_ms / 1000, createdAt: c.created_at,
  };
}

// Old deployments do not know the distinct path. An exact operation
// cannot accidentally be interpreted as an action on a reusable name.
const named = "/v1/consumers/:name";
const current = named + "/instance";
const exact = current + "/:instanceId";
const paths = (suffix: string) => [named + suffix, exact + suffix];
const pinned = (c: Context<Env>) => c.req.param("instanceId") !== undefined;
const identify = (c: Context<Env>, row: ConsumerRow) => pinned(c) ? { binding: binding(row) } : {};

async function readBody(c: Context<Env>): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return pinned(c) ? null : {};
  }
}

export function consumerRoutes(app: Hono<Env>, d: ConsumerRouteDeps): void {
  const { db, clock } = d;

  const find = async (c: Context<Env>): Promise<ConsumerRow | null> => {
    const name = Name.safeParse(c.req.param("name"));
    if (!name.success) return null;
    const { org, app: who } = c.get("claims");
    return db.prepare("SELECT * FROM consumers WHERE orgid = ? AND app = ? AND name = ?")
      .bind(org.id, who, name.data).first<ConsumerRow>();
  };

  const load = async (c: Context<Env>, checkGrant = false): Promise<ConsumerRow | Response> => {
    const row = await find(c);
    if (!row || (pinned(c) && c.req.param("instanceId") !== row.id)) return c.json({ error: "not found" }, 404);
    if (checkGrant || pinned(c)) {
      const grant = await d.installed(c);
      if (grant instanceof Response) return grant;
      if (!grant.scopes.includes("events:subscribe") || !grantCovers(grant, row.filter)) {
        return d.notGranted(c, row.app, row.filter, grant);
      }
    }
    if (pinned(c) && !ConsumerBinding.safeParse(binding(row)).success) {
      return c.json({ error: "consumer has no compatible binding" }, 409);
    }
    return row;
  };

  const put = (bind: boolean) => async (c: Context<Env>) => {
    const claims = c.get("claims");
    const name = Name.safeParse(c.req.param("name"));
    if (!name.success) return c.json({ error: "invalid consumer name" }, 400);
    const body = (bind ? ConsumerRequest : CreateBody).safeParse(await readBody(c));
    if (!body.success) return c.json({ error: "invalid consumer settings", issues: body.error.issues }, 400);
    const request = body.data;
    if (bind && (!("appId" in request) || !("orgId" in request) || request.appId !== claims.app || request.orgId !== claims.org.id)) {
      return c.json({ error: "consumer owner does not match caller" }, 403);
    }
    const grant = await d.installed(c);
    if (grant instanceof Response) return grant;
    if (!grant.scopes.includes("events:subscribe") || !grantCovers(grant, request.filter)) {
      return d.notGranted(c, claims.app, request.filter, grant);
    }
    let issued: string | undefined;
    let row = await find(c);
    if (!row) {
      issued = `con_${randomHex(16)}`;
      // Choose the start and enforce the per-workspace limit at insertion.
      // Another simultaneous creator can win the name or the last slot.
      await db
        .prepare(
          `INSERT INTO consumers (id, orgid, app, name, filter, ack_floor, max_attempts, lease_ms, created_at)
           SELECT ?1, ?2, ?3, ?4, ?5,
             CASE WHEN ?6 = 'now' THEN coalesce((SELECT max(seq) FROM events WHERE orgid = ?2), 0) ELSE 0 END,
             ?7, ?8, ?9
           WHERE (SELECT count(*) FROM consumers WHERE orgid = ?2 AND app = ?3) < ?10
           ON CONFLICT (orgid, app, name) DO NOTHING`,
        )
        .bind(issued, claims.org.id, claims.app, name.data, request.filter, request.start, request.maxAttempts,
          request.leaseSeconds * 1000, clock(), MAX_CONSUMERS_PER_APP)
        .run();
      row = await find(c);
      if (!row) return c.json({ error: "consumer limit reached or position removed" }, 409);
    }
    if (row.filter !== request.filter || (bind &&
        (row.max_attempts !== request.maxAttempts || row.lease_ms !== request.leaseSeconds * 1000))) {
      return c.json({ error: "a consumer by that name has different settings" }, 409);
    }
    const created = row.id === issued;
    const lag = await lagOf(db, row, clock());
    return c.json(bind ? { binding: binding(row), lag, created } : view(row, lag), created ? 201 : 200);
  };
  app.put(named, d.requires("events:subscribe"), d.managing, put(false));
  app.put(current, d.requires("events:subscribe"), d.managing, put(true));

  app.get("/v1/consumers", d.requires("events:subscribe"), d.managing, async (c) => {
    const { org, app: who } = c.get("claims");
    const { results } = await db.prepare("SELECT * FROM consumers WHERE orgid = ? AND app = ? ORDER BY created_at, name")
      .bind(org.id, who).all<ConsumerRow>();
    if (c.req.query("view") === "bindings") {
      // An inventory does not need a lag query per consumer.
      const grant = await d.installed(c);
      if (grant instanceof Response) return grant;
      if (!grant.scopes.includes("events:subscribe")) return c.json({ error: "not granted" }, 403);
      const bindings = results.filter(r => grantCovers(grant, r.filter)).map(binding);
      if (!bindings.every(b => ConsumerBinding.safeParse(b).success)) return c.json({ error: "unsupported consumer settings" }, 409);
      return c.json({ consumerVersion: 1, orgId: org.id, appId: who, bindings });
    }
    const now = clock();
    const consumers = [];
    for (const r of results) consumers.push(view(r, await lagOf(db, r, now)));
    return c.json({ consumers });
  });

  app.get(named, d.requires("events:subscribe"), d.consuming, async (c) => {
    const row = await load(c);
    if (row instanceof Response) return row;
    return c.json(view(row, await lagOf(db, row, clock())));
  });

  app.on("GET", [current, exact], d.requires("events:subscribe"), d.consuming, async (c) => {
    const row = await load(c, true);
    if (row instanceof Response) return row;
    const key = ConsumerBinding.safeParse(binding(row));
    if (!key.success) return c.json({ error: "unsupported consumer settings" }, 409);
    return c.json({ binding: key.data, lag: await lagOf(db, row, clock()) });
  });

  app.on("DELETE", paths(""), d.requires("events:subscribe"), d.managing, async (c) => {
    const row = await load(c);
    if (row instanceof Response) return row;
    const removed = await db.batch([
      db.prepare("DELETE FROM consumer_pending WHERE consumer_id = ?").bind(row.id),
      db.prepare("DELETE FROM dead_letters WHERE orgid = ? AND subscription_id = ?").bind(row.orgid, row.id),
      db.prepare("DELETE FROM consumers WHERE id = ?").bind(row.id),
    ]);
    if (pinned(c)) {
      return removed[2]?.meta.changes ? c.json({ removed: binding(row) }) : c.json({ error: "not found" }, 404);
    }
    return c.body(null, 204);
  });

  app.on("POST", paths("/pull"), d.requires("events:subscribe"), d.consuming, async (c) => {
    const row = await load(c, true);
    if (row instanceof Response) return row;
    const body = PullBody.safeParse(await readBody(c));
    if (!body.success) return c.json({ error: "body must be {max?, leaseSeconds?}", issues: body.error.issues }, 400);
    const now = clock();
    const out = await pull(db, row, body.data.max, (body.data.leaseSeconds ?? row.lease_ms / 1000) * 1000, now);
    const fresh = await db.prepare("SELECT * FROM consumers WHERE id = ?").bind(row.id).first<ConsumerRow>();
    if (!fresh && pinned(c)) return c.json({ error: "not found" }, 404);
    return c.json({
      ...(pinned(c) ? { binding: binding(row), contended: !!out.contended } : {}),
      events: out.events, full: out.full, lag: await lagOf(db, fresh ?? row, now),
    });
  });

  const settle = (kind: "ack" | "nack" | "extend") => async (c: Context<Env>) => {
    const row = await load(c);
    if (row instanceof Response) return row;
    const schema = kind === "ack" ? AckBody : kind === "nack" ? NackBody : ExtendBody;
    const body = schema.safeParse(await readBody(c));
    if (!body.success) return c.json({ error: "body must be {ids: [1..100]}", issues: body.error.issues }, 400);
    const now = clock();
    const data = body.data as { ids: string[]; delaySeconds?: number; leaseSeconds?: number };
    const { done, stale } = await settleLeases(db, row, now, kind, data);
    return c.json({ ...identify(c, row), [kind === "ack" ? "acked" : kind === "nack" ? "nacked" : "extended"]: done, stale });
  };
  app.on("POST", paths("/ack"), d.requires("events:subscribe"), d.consuming, settle("ack"));
  app.on("POST", paths("/nack"), d.requires("events:subscribe"), d.consuming, settle("nack"));
  app.on("POST", paths("/extend"), d.requires("events:subscribe"), d.consuming, settle("extend"));

  app.on("GET", paths("/dead-letters"), d.requires("events:subscribe"), d.consuming, async (c) => {
    const row = await load(c);
    if (row instanceof Response) return row;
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
    return c.json({ ...identify(c, row), failures, next: results.length === q.data.limit ? failures[failures.length - 1]!.id : null });
  });

  /**
   * Put dead letters back (ADR 0024 amendment): the same shape, scope, rate
   * class and checks as redelivering a subscription's. The installation must
   * still grant the consumer's filter. Audited in the same batch.
   */
  const redeliver = async (c: Context<Env>, which: number | null) => {
    const row = await load(c, true);
    if (row instanceof Response) return row;
    if (which !== null) {
      const dl = await db.prepare("SELECT seq FROM dead_letters WHERE orgid = ? AND subscription_id = ? AND seq = ?").bind(row.orgid, row.id, which).first();
      if (!dl) return c.json({ error: "not found" }, 404);
    }
    const claims = c.get("claims");
    const now = clock();
    const marked = await redeliverDeadLetters(db, row, which, now, (among, positionToken) =>
      d.audit(db, claims, { kind: "consumer", id: row.id }, { positionToken, among }, now));
    if (marked === null) return c.json({ error: "consumer changed, read the dead letters again" }, 409);
    return c.json({ ...identify(c, row), redelivered: marked.map((seq) => `dl_${seq}`) }, 202);
  };
  app.on("POST", paths("/redeliver"), d.requires("events:subscribe"), d.managing, (c) => redeliver(c, null));
  app.on("POST", paths("/dead-letters/:id/redeliver"), d.requires("events:subscribe"), d.managing, async (c) => {
    const m = /^dl_(\d{1,15})$/.exec(c.req.param("id") ?? "");
    if (!m) return c.json({ error: "not found" }, 404);
    return redeliver(c, Number(m[1]));
  });
}
