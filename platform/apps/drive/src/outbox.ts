import { DRIVE_APP, EVENTS_AUDIENCE, EventEnvelope } from "@admetos/contracts";
import { appToken } from "@admetos/sdk/auth";
import { createLogger } from "@admetos/sdk/trace";
import { fileDiagnostic } from "./diagnostics.js";

const log = createLogger("drive");

/**
 * Drive's events on the bus (`com.admetos.drive.*`). Each is written to
 * the outbox in the change's own batch and sent by the cron, as Drive
 * itself (a platform publisher, like billing). The event id is the outbox id,
 * so a resend after a lost response is a duplicate the bus ignores. Payloads
 * are ids only, checked against a strict schema when written.
 */

interface Row {
  id: string;
  org_id: string;
  type: string;
  subject: string;
  data: string;
  trace_id: string | null;
  created_at: number;
}

export function envelopeFor(r: Row): EventEnvelope {
  return EventEnvelope.parse({
    specversion: "1.0",
    id: r.id,
    source: `adm://${DRIVE_APP}`,
    type: r.type,
    time: new Date(r.created_at).toISOString(),
    subject: r.subject,
    datacontenttype: "application/json",
    data: JSON.parse(r.data),
    orgid: r.org_id,
    actortype: "system",
    actorid: DRIVE_APP,
    ...(r.trace_id ? { traceparent: r.trace_id } : {}),
  });
}

/** The port the cron publishes through: one org's events per call. */
export interface BusPublisher {
  publish(orgId: string, events: EventEnvelope[]): Promise<void>;
}

/** Publish older work first. Rotate a failed chunk behind other workspaces
 * without sending newer events from that workspace ahead of the retry. */
export async function drainOutbox(db: D1Database, bus: BusPublisher, now: number, limit = 200, deadline?: AbortSignal): Promise<number> {
  const { results } = await db
    .prepare(
      `SELECT id,org_id,type,subject,data,trace_id,created_at FROM outbox AS o
   WHERE o.sent_at IS NULL AND NOT EXISTS(
     SELECT 1 FROM outbox older WHERE older.org_id=o.org_id AND older.sent_at IS NULL
      AND older.attempted_at IS NOT NULL AND older.attempted_at>coalesce(o.attempted_at,o.created_at)
      AND (older.created_at,older.rowid)<(o.created_at,o.rowid))
   ORDER BY coalesce(o.attempted_at,o.created_at),o.created_at,o.rowid LIMIT ?`,
    )
    .bind(limit)
    .all<Row>();
  const byOrg = new Map<string, Row[]>();
  for (const r of results) byOrg.set(r.org_id, [...(byOrg.get(r.org_id) ?? []), r]);
  let sent = 0;
  for (const [orgId, rows] of byOrg) {
    for (let i = 0; i < rows.length; i += 100) {
      if (deadline?.aborted) return sent;
      const chunk = rows.slice(i, i + 100);
      // The timestamp plus a hundred ids would exceed D1's bind limit.
      const ids = JSON.stringify(chunk.map((r) => r.id));
      try {
        await bus.publish(orgId, chunk.map(envelopeFor));
        const result = await db
          .prepare(
            `UPDATE outbox SET sent_at=?1,attempted_at=?1,attempts=attempts+1
          WHERE sent_at IS NULL AND id IN (SELECT value FROM json_each(?2))`,
          )
          .bind(now, ids)
          .run();
        sent += result.meta.changes;
      } catch (err) {
        log.error("publishing events failed", { events: chunk.length, orgId, ...fileDiagnostic(err) });
        await db
          .prepare(
            `UPDATE outbox SET attempted_at=max(coalesce(attempted_at,created_at),?1),attempts=attempts+1
          WHERE sent_at IS NULL AND id IN (SELECT value FROM json_each(?2))`,
          )
          .bind(now, ids)
          .run();
        break;
      }
    }
  }
  return sent;
}

/** Sent rows older than this are deleted; the bus and the audit log keep the record. */
export const OUTBOX_RETENTION_MS = 7 * 24 * 3600 * 1000;

export async function pruneOutbox(db: D1Database, now: number): Promise<void> {
  await db
    .prepare("DELETE FROM outbox WHERE sent_at IS NOT NULL AND sent_at < ?")
    .bind(now - OUTBOX_RETENTION_MS)
    .run();
}

/** The bus over HTTP with Drive's own machine token per org, cached until shortly before it expires. */
export function httpBusPublisher(opts: {
  issuer: string;
  clientId: string;
  clientSecret: string;
  eventsUrl: string;
  fetch: typeof fetch;
}): BusPublisher {
  const tokens = new Map<string, { token: string; until: number }>();
  const tokenFor = async (orgId: string) => {
    const cached = tokens.get(orgId);
    if (cached && cached.until > Date.now()) return cached.token;
    const t = await appToken({
      issuer: opts.issuer,
      clientId: opts.clientId,
      clientSecret: opts.clientSecret,
      org: orgId,
      resource: EVENTS_AUDIENCE,
      scopes: ["events:publish"],
      fetch: opts.fetch,
      signal: AbortSignal.timeout(10_000),
    });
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
      if (!res.ok) throw new Error(`bus HTTP ${res.status}`);
      const body = (await res.json().catch(() => null)) as { accepted?: unknown } | null;
      const accepted = body?.accepted;
      if (!Array.isArray(accepted) || accepted.length !== events.length || events.some((event, i) => accepted[i] !== event.id))
        throw new Error("Incomplete Files event receipt");
    },
  };
}
