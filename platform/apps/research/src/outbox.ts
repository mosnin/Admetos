import { EVENTS_AUDIENCE, EventEnvelope } from "@admetos/contracts";
import { appToken } from "@admetos/sdk/auth";
import { createLogger, errorFields } from "@admetos/sdk/trace";

const log = createLogger("research");

/** The port the cron publishes through: one org's events per call. */
export interface BusPublisher {
  publish(orgId: string, events: EventEnvelope[]): Promise<void>;
}

/**
 * Publish queued completion events, oldest first, one org at a time (ADR
 * 0033, decision 9). The event id is the final receipt id, so a republish
 * after a lost response is a duplicate the bus ignores.
 */
export async function drainOutbox(db: D1Database, bus: BusPublisher, now: number, limit = 200): Promise<number> {
  const { results } = await db.prepare("SELECT event_id, org_id, envelope FROM outbox WHERE sent_at IS NULL ORDER BY created_at LIMIT ?").bind(limit).all<{ event_id: string; org_id: string; envelope: string }>();
  const byOrg = new Map<string, { event_id: string; envelope: string }[]>();
  for (const r of results) byOrg.set(r.org_id, [...(byOrg.get(r.org_id) ?? []), r]);
  let sent = 0;
  for (const [orgId, rows] of byOrg) {
    const ids = rows.map((r) => r.event_id);
    const marks = ids.map(() => "?").join(",");
    try {
      await bus.publish(orgId, rows.map((r) => EventEnvelope.parse(JSON.parse(r.envelope))));
      await db.prepare(`UPDATE outbox SET sent_at = ?, attempts = attempts + 1 WHERE event_id IN (${marks})`).bind(now, ...ids).run();
      sent += rows.length;
    } catch (err) {
      log.error("publishing events failed", { events: rows.length, orgId, ...errorFields(err) });
      await db.prepare(`UPDATE outbox SET attempts = attempts + 1 WHERE event_id IN (${marks})`).bind(...ids).run();
    }
  }
  return sent;
}

export const OUTBOX_RETENTION_MS = 7 * 24 * 3600 * 1000;

export async function pruneOutbox(db: D1Database, now: number): Promise<number> {
  const r = await db.prepare("DELETE FROM outbox WHERE sent_at IS NOT NULL AND sent_at < ?").bind(now - OUTBOX_RETENTION_MS).run();
  return r.meta.changes ?? 0;
}

/** The bus over HTTP with research's own publish-only token per org (a platform publisher, no installation). */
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
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`bus answered ${res.status}`);
      await res.body?.cancel();
    },
  };
}
