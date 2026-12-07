import { BILLING_APP, BILLING_EVENT_TYPES, EVENTS_AUDIENCE, EventEnvelope, type BillingEventData, type LedgerKind } from "@admetos/contracts";
import { appToken } from "@admetos/sdk/auth";
import { createLogger, errorFields } from "@admetos/sdk/trace";

const log = createLogger("billing");

/**
 * Every ledger line becomes one bus event (`com.admetos.billing.*`), so
 * Govern, the console and any subscribed product see spending as it
 * happens. The outbox row is written in the ledger line's batch; the cron
 * builds the envelope from the line and publishes it. The event id is the
 * ledger id, so a republish after a lost response is a duplicate the bus
 * ignores. Payloads are ids and amounts only.
 */

export { BILLING_APP };

interface Row {
  ledger_id: string;
  org_id: string;
  kind: LedgerKind;
  amount_micros: number;
  held_delta_micros: number;
  balance_after: number;
  held_after: number;
  app: string | null;
  agent_id: string | null;
  hold_id: string | null;
  meter: string | null;
  /** For a reversal, the line it reverses. */
  ref?: string | null;
  created_at: number;
}

export function envelopeFor(r: Row): EventEnvelope {
  const data: BillingEventData & { links?: unknown[] } = {
    kind: r.kind,
    app: r.app,
    agentId: r.agent_id,
    holdId: r.hold_id,
    meter: r.meter,
    amountMicros: r.amount_micros,
    heldMicros: r.held_delta_micros,
    balanceAfterMicros: r.balance_after,
    heldAfterMicros: r.held_after,
  };
  // Shared model: the line is about the agent that spent, by its Govern record; a reversal is about the line it reverses.
  const links: { urn: string; is?: string; rel: string }[] = [];
  if (r.agent_id) links.push({ urn: `urn:admetos:govern:agent:${r.agent_id}`, is: "agent", rel: "about" });
  if (r.kind === "reversal" && r.ref) links.push({ urn: `urn:admetos:${BILLING_APP}:entry:${r.ref}`, rel: "about" });
  if (links.length) data.links = links;
  return EventEnvelope.parse({
    specversion: "1.0",
    id: r.ledger_id,
    source: `adm://${BILLING_APP}`,
    type: BILLING_EVENT_TYPES[r.kind],
    time: new Date(r.created_at).toISOString(),
    subject: `urn:admetos:${BILLING_APP}:entry:${r.ledger_id}`,
    datacontenttype: "application/json",
    data,
    orgid: r.org_id,
    actortype: "system",
    actorid: BILLING_APP,
  });
}

/** The port the cron publishes through: one org's events per call. */
export interface BusPublisher {
  publish(orgId: string, events: EventEnvelope[]): Promise<void>;
}

/** Publish unsent outbox rows, oldest first, one org at a time. A failing org is retried next run; others still go. */
export async function drainOutbox(db: D1Database, bus: BusPublisher, now: number, limit = 200): Promise<number> {
  const { results } = await db
    .prepare(
      `SELECT o.ledger_id, o.org_id, l.kind, l.amount_micros, l.held_delta_micros, l.balance_after, l.held_after,
              l.app, l.agent_id, l.hold_id, l.meter, l.ref, l.created_at
         FROM outbox o JOIN ledger l ON l.id = o.ledger_id
        WHERE o.sent_at IS NULL ORDER BY o.created_at LIMIT ?`,
    )
    .bind(limit)
    .all<Row>();
  const byOrg = new Map<string, Row[]>();
  for (const r of results) byOrg.set(r.org_id, [...(byOrg.get(r.org_id) ?? []), r]);
  let sent = 0;
  for (const [orgId, rows] of byOrg) {
    for (let i = 0; i < rows.length; i += 100) {
      const chunk = rows.slice(i, i + 100);
      const ids = chunk.map((r) => r.ledger_id);
      const marks = ids.map(() => "?").join(",");
      try {
        await bus.publish(orgId, chunk.map(envelopeFor));
        await db.prepare(`UPDATE outbox SET sent_at = ?, attempts = attempts + 1 WHERE ledger_id IN (${marks})`).bind(now, ...ids).run();
        sent += chunk.length;
      } catch (err) {
        log.error("publishing events failed", { events: chunk.length, orgId, ...errorFields(err) });
        await db.prepare(`UPDATE outbox SET attempts = attempts + 1 WHERE ledger_id IN (${marks})`).bind(...ids).run();
        break;
      }
    }
  }
  return sent;
}

/** Sent rows older than this are deleted; the ledger keeps the record. */
export const OUTBOX_RETENTION_MS = 7 * 24 * 3600 * 1000;

export async function pruneOutbox(db: D1Database, now: number): Promise<number> {
  const r = await db.prepare("DELETE FROM outbox WHERE sent_at IS NOT NULL AND sent_at < ?").bind(now - OUTBOX_RETENTION_MS).run();
  return r.meta.changes ?? 0;
}

/**
 * The bus over HTTP with billing's own machine token per org (client
 * credentials, `resource` = the bus audience), cached until shortly before
 * it expires.
 */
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
