import { EVENTS_AUDIENCE, EventEnvelope, MESSAGING_APP, type Scope } from "@admetos/contracts";
import { appToken } from "@admetos/sdk/auth";
import { createLogger, errorFields, outboundTraceparent } from "@admetos/sdk/trace";
import { newId } from "./store.js";

const log = createLogger("messaging");

/**
 * `com.admetos.messaging.*` events go through a transactional outbox: the row
 * is written in the change's own batch and the cron publishes it. The event
 * id is the row id, so a republish after a lost answer is a duplicate the bus
 * ignores. Payloads are ids, channels and outcome codes: never text,
 * addresses or names.
 */
export interface PendingEvent {
  orgId: string;
  type: string;
  subject: string;
  data: Record<string, unknown>;
}

export function eventStatement(db: D1Database, e: PendingEvent, now: number, when?: { sql: string; binds: unknown[] }): D1PreparedStatement {
  const values = [newId("evt"), e.orgId, e.type, e.subject, JSON.stringify({ org: e.orgId, ...e.data }), outboundTraceparent() ?? null, now];
  // With `when`, written only if the condition holds inside the same batch: an event for a change that lost its race is never published.
  if (when) return db.prepare(`INSERT INTO outbox (id, org_id, type, subject, data, traceparent, created_at) SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${when.sql}`).bind(...values, ...when.binds);
  return db.prepare("INSERT INTO outbox (id, org_id, type, subject, data, traceparent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(...values);
}

interface Row {
  id: string;
  org_id: string;
  type: string;
  subject: string;
  data: string;
  traceparent: string | null;
  created_at: number;
}

export function envelopeFor(r: Row): EventEnvelope {
  return EventEnvelope.parse({
    specversion: "1.0",
    id: r.id,
    source: `adm://${MESSAGING_APP}`,
    type: r.type,
    time: new Date(r.created_at).toISOString(),
    subject: r.subject,
    datacontenttype: "application/json",
    data: JSON.parse(r.data) as Record<string, unknown>,
    orgid: r.org_id,
    // The service publishes as itself; who did what is in data, by id.
    actortype: "system",
    actorid: MESSAGING_APP,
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

/** A machine token per org from the service's own client, cached until 30 s before it expires. */
export function busTokens(opts: { issuer: string; clientId: string; clientSecret: string; fetch: typeof fetch }) {
  const tokens = new Map<string, { token: string; until: number }>();
  return async (orgId: string, scopes: string[]): Promise<string> => {
    const key = `${orgId} ${scopes.join(" ")}`;
    const cached = tokens.get(key);
    if (cached && cached.until > Date.now()) return cached.token;
    const t = await appToken({ issuer: opts.issuer, clientId: opts.clientId, clientSecret: opts.clientSecret, org: orgId, resource: EVENTS_AUDIENCE, scopes: scopes as Scope[], fetch: opts.fetch, signal: AbortSignal.timeout(10_000) });
    tokens.set(key, { token: t.access_token, until: Date.now() + Math.max(0, t.expires_in - 30) * 1000 });
    return t.access_token;
  };
}

/** The bus over HTTP, with the installation's machine token for each org. */
export function httpBusPublisher(opts: { eventsUrl: string; token: (orgId: string, scopes: string[]) => Promise<string>; fetch: typeof fetch }): BusPublisher {
  return {
    async publish(orgId, events) {
      const res = await opts.fetch(`${opts.eventsUrl.replace(/\/$/, "")}/v1/events`, {
        method: "POST",
        headers: { authorization: `Bearer ${await opts.token(orgId, ["events:publish"])}`, "content-type": "application/json" },
        body: JSON.stringify({ events }),
        signal: AbortSignal.timeout(10_000),
        redirect: "error",
      });
      if (!res.ok) throw new Error(`bus HTTP ${res.status}`);
    },
  };
}
