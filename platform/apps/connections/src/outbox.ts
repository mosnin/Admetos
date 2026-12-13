import { CONNECTIONS_APP, EVENTS_AUDIENCE, EventEnvelope, type ActorType } from "@admetos/contracts";
import { appToken } from "@admetos/sdk/auth";
import { createLogger, errorFields, outboundTraceparent } from "@admetos/sdk/trace";
import { newId } from "./store.js";

const log = createLogger("connections");

/**
 * `com.admetos.connections.*` events go through a transactional outbox: the
 * row is written in the change's own batch and the cron publishes it. The
 * event id is the row id, so a republish after a lost answer is a duplicate
 * the bus ignores. Payloads are ids, toolkit and tool names and outcome
 * codes: never arguments, results or names.
 */
export interface PendingEvent {
  orgId: string;
  type: string;
  subject: string;
  data: Record<string, unknown>;
  actor: { type: ActorType; id: string };
}

/** A condition an event row is written under, inside the same batch: `sql` is a boolean SQL expression. */
export interface EventGuard {
  sql: string;
  binds: unknown[];
}

/**
 * `id`: a fixed event id (a provider delivery's), so writing the same event twice keeps one row.
 * `guard`: write the row only if the condition holds when the statement runs, so an event never
 * outlives a change its batch's own conditional write refused.
 */
export function eventStatement(db: D1Database, e: PendingEvent, now: number, id?: string, guard?: EventGuard): D1PreparedStatement {
  const values = [id ?? newId("evt"), e.orgId, e.type, e.subject, JSON.stringify(e.data), e.actor.type, e.actor.id, outboundTraceparent() ?? null, now];
  const columns = "INSERT INTO outbox (id, org_id, type, subject, data, actor_type, actor_id, traceparent, created_at)";
  if (guard) return db.prepare(`${columns} SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard.sql} ON CONFLICT (id) DO NOTHING`).bind(...values, ...guard.binds);
  return db.prepare(`${columns} VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`).bind(...values);
}

interface Row {
  id: string;
  org_id: string;
  type: string;
  subject: string;
  data: string;
  actor_type: ActorType;
  actor_id: string;
  traceparent: string | null;
  created_at: number;
}

export function envelopeFor(r: Row): EventEnvelope {
  return EventEnvelope.parse({
    specversion: "1.0",
    id: r.id,
    source: `adm://${CONNECTIONS_APP}`,
    type: r.type,
    time: new Date(r.created_at).toISOString(),
    subject: r.subject,
    datacontenttype: "application/json",
    data: JSON.parse(r.data) as Record<string, unknown>,
    orgid: r.org_id,
    // The service publishes as itself; who acted is in data.actor, by id.
    actortype: "system",
    actorid: CONNECTIONS_APP,
    ...(r.traceparent ? { traceparent: r.traceparent } : {}),
  });
}

export interface BusPublisher {
  publish(orgId: string, events: EventEnvelope[]): Promise<void>;
}

/** Publish unsent rows, oldest first, one org at a time. A failing org is retried next run. */
export async function drainOutbox(db: D1Database, bus: BusPublisher, now: number, limit = 200): Promise<number> {
  const { results } = await db.prepare("SELECT * FROM outbox WHERE sent_at IS NULL ORDER BY created_at LIMIT ?").bind(limit).all<Row>();
  const byOrg = new Map<string, Row[]>();
  for (const r of results) byOrg.set(r.org_id, [...(byOrg.get(r.org_id) ?? []), r]);
  let sent = 0;
  for (const [orgId, rows] of byOrg) {
    const ids = rows.map((r) => r.id);
    const marks = ids.map(() => "?").join(",");
    try {
      await bus.publish(orgId, rows.map(envelopeFor));
      await db.prepare(`UPDATE outbox SET sent_at = ?, attempts = attempts + 1 WHERE id IN (${marks})`).bind(now, ...ids).run();
      sent += rows.length;
    } catch (err) {
      log.error("publishing events failed", { events: rows.length, orgId, ...errorFields(err) });
      await db.prepare(`UPDATE outbox SET attempts = attempts + 1 WHERE id IN (${marks})`).bind(...ids).run();
    }
  }
  return sent;
}

export const OUTBOX_RETENTION_MS = 7 * 24 * 3600 * 1000;

export async function pruneOutbox(db: D1Database, now: number): Promise<void> {
  await db.prepare("DELETE FROM outbox WHERE sent_at IS NOT NULL AND sent_at < ?").bind(now - OUTBOX_RETENTION_MS).run();
}

/** The bus over HTTP with the service's own machine token per org, as a platform publisher. */
export function httpBusPublisher(opts: { issuer: string; clientId: string; clientSecret: string; eventsUrl: string; fetch: typeof fetch }): BusPublisher {
  const tokens = new Map<string, { token: string; until: number }>();
  const tokenFor = async (orgId: string) => {
    const cached = tokens.get(orgId);
    if (cached && cached.until > Date.now()) return cached.token;
    const t = await appToken({ issuer: opts.issuer, clientId: opts.clientId, clientSecret: opts.clientSecret, org: orgId, resource: EVENTS_AUDIENCE, scopes: ["events:publish"], fetch: opts.fetch, signal: AbortSignal.timeout(10_000) });
    tokens.set(orgId, { token: t.access_token, until: Date.now() + Math.max(0, t.expires_in - 30) * 1000 });
    return t.access_token;
  };
  return {
    async publish(orgId, events) {
      const res = await opts.fetch(`${opts.eventsUrl.replace(/\/$/, "")}/v1/events`, {
        method: "POST",
        headers: { authorization: `Bearer ${await tokenFor(orgId)}`, "content-type": "application/json" },
        body: JSON.stringify({ events }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`bus HTTP ${res.status}`);
    },
  };
}
