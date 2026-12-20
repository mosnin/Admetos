import { claimDelivery, DEFAULT_DELIVERY_POLICY, EVENTS_AUDIENCE, EventEnvelope, type Scope, newDelivery, publishVerdict, redriveDelivery, settleDelivery, type DeadLetter, type DeliveryState, type OutboxStatus } from "@admetos/contracts";
import { appToken } from "@admetos/sdk/auth";
import { createLogger } from "@admetos/sdk/trace";
import { iso, randomBase62 } from "./ids.js";

const log = createLogger("candor");

/**
 * Candor's outbox (ADR 0060, ADR 0078 decision 15). An event row is written
 * in the same batch as the change it reports (`enqueue` returns the
 * statement), keeps one envelope id and one idempotency key for life, and is
 * drained by the cron: claimed with a lease, published, and settled with the
 * delivery rules from `@admetos/contracts`, so it ends published or as a dead
 * letter a person can list and redrive.
 */

/** The port the drain publishes through: one event, the bus's HTTP status (null: the call failed) and body. */
export interface BusPublisher {
  publish(orgId: string, event: EventEnvelope): Promise<{ status: number | null; body?: unknown; error?: string }>;
}

/** The statement that queues `event`; run it in the batch that makes the change. */
export function enqueue(db: D1Database, event: EventEnvelope, now: number): D1PreparedStatement {
  const e = EventEnvelope.parse(event);
  const d = newDelivery(now);
  return db
    .prepare("INSERT INTO outbox (org_id, event_id, type, subject, envelope, status, attempts, next_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(e.orgid, e.id, e.type, e.subject ?? null, JSON.stringify(e), d.status, d.attempts, iso(d.nextAttemptAt), iso(now));
}

/**
 * The statement that queues `event` only while `guard` (an SQL expression,
 * with its own bound values) holds. Put it in the batch before the change
 * the guard watches, so that of two writers racing to make one change only
 * the one that made it reports it.
 */
export function enqueueIf(db: D1Database, event: EventEnvelope, now: number, guard: { sql: string; args: (string | number)[] }): D1PreparedStatement {
  const e = EventEnvelope.parse(event);
  const d = newDelivery(now);
  return db
    .prepare(`INSERT INTO outbox (org_id, event_id, type, subject, envelope, status, attempts, next_at, created_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard.sql}`)
    .bind(e.orgid, e.id, e.type, e.subject ?? null, JSON.stringify(e), d.status, d.attempts, iso(d.nextAttemptAt), iso(now), ...guard.args);
}

interface Row {
  org_id: string;
  event_id: string;
  envelope: string;
  status: OutboxStatus;
  attempts: number;
  next_at: string;
  claim_id: string | null;
  last_error: string | null;
}

const stateOf = (r: Row): DeliveryState => ({ status: r.status, attempts: r.attempts, nextAttemptAt: Date.parse(r.next_at), claimId: r.claim_id ?? undefined, lastError: r.last_error ?? undefined });

/** Publish what is due, oldest first. Returns how many were published. */
export async function drainOutbox(db: D1Database, bus: BusPublisher, now: number, limit = 100): Promise<number> {
  const { results } = await db
    .prepare("SELECT org_id, event_id, envelope, status, attempts, next_at, claim_id, last_error FROM outbox WHERE status = 'pending' AND next_at <= ? ORDER BY created_at LIMIT ?")
    .bind(iso(now), limit)
    .all<Row>();
  let sent = 0;
  for (const row of results) {
    const claimId = randomBase62(16);
    const claimed = claimDelivery(stateOf(row), now, claimId);
    if (!claimed) continue;
    // Compare-and-set on the next_at read: a second drain that read the same row claims nothing.
    const took = await db.prepare("UPDATE outbox SET claim_id = ?, next_at = ? WHERE event_id = ? AND status = 'pending' AND next_at = ?").bind(claimId, iso(claimed.nextAttemptAt), row.event_id, row.next_at).run();
    if (!took.meta.changes) continue;
    let answer: { status: number | null; body?: unknown; error?: string };
    try {
      answer = await bus.publish(row.org_id, EventEnvelope.parse(JSON.parse(row.envelope)));
    } catch (err) {
      answer = { status: null, error: err instanceof Error ? err.message : "publish failed" };
    }
    const verdict = publishVerdict(answer.status, answer.body);
    const settled = settleDelivery(claimed, claimId, verdict, now, answer.error ?? (answer.status === null ? "no answer" : `bus answered ${answer.status}`));
    if (!settled) continue;
    await db
      .prepare("UPDATE outbox SET status = ?, attempts = ?, next_at = ?, claim_id = NULL, last_error = ?, sent_at = ?, dead_at = ? WHERE event_id = ? AND claim_id = ?")
      .bind(settled.status, settled.attempts, iso(settled.nextAttemptAt), settled.lastError ?? null, settled.sentAt ? iso(settled.sentAt) : null, settled.deadAt ? iso(settled.deadAt) : null, row.event_id, claimId)
      .run();
    // One line per call, in the drain's trace (ADR 0060's delivery.calls-logged); ids only, never data or a token.
    if (settled.status === "sent") {
      sent++;
      log.info("published an event", { event: "candor.outbox_sent", eventId: row.event_id, orgId: row.org_id, attempts: settled.attempts });
    } else log.warn("publishing an event failed", { event: "candor.outbox_failed", eventId: row.event_id, orgId: row.org_id, verdict, attempts: settled.attempts, dead: settled.status === "dead" });
  }
  return sent;
}

/** Dead letters, newest first, never the envelope's data. */
export async function deadLetters(db: D1Database, org?: string): Promise<DeadLetter[]> {
  const { results } = await db
    .prepare(`SELECT org_id, event_id, type, subject, attempts, last_error, dead_at, redriven_at FROM outbox WHERE status = 'dead'${org ? " AND org_id = ?" : ""} ORDER BY dead_at DESC LIMIT 200`)
    .bind(...(org ? [org] : []))
    .all<{ org_id: string; event_id: string; type: string; subject: string | null; attempts: number; last_error: string | null; dead_at: string; redriven_at: string | null }>();
  return results.map((r) => ({
    eventId: r.event_id,
    type: r.type,
    ...(r.subject ? { subject: r.subject } : {}),
    orgid: r.org_id,
    attempts: r.attempts,
    error: r.last_error ?? "",
    failedAt: Date.parse(r.dead_at),
    ...(r.redriven_at ? { redrivenAt: Date.parse(r.redriven_at) } : {}),
  }));
}

/** Put a dead letter back: pending, due now, a fresh set of attempts, the same envelope. */
export async function redrive(db: D1Database, eventId: string, now: number): Promise<boolean> {
  const row = await db.prepare("SELECT org_id, event_id, envelope, status, attempts, next_at, claim_id, last_error FROM outbox WHERE event_id = ?").bind(eventId).first<Row>();
  if (!row) return false;
  const back = redriveDelivery(stateOf(row), now);
  if (!back) return false;
  const r = await db
    .prepare("UPDATE outbox SET status = 'pending', attempts = 0, next_at = ?, claim_id = NULL, dead_at = NULL, redriven_at = ? WHERE event_id = ? AND status = 'dead'")
    .bind(iso(back.nextAttemptAt), iso(now), eventId)
    .run();
  return (r.meta.changes ?? 0) > 0;
}

export const OUTBOX_RETENTION_MS = 7 * 24 * 3600 * 1000;

/** Sent rows go after 7 days; dead letters stay until redriven and sent. */
export async function pruneOutbox(db: D1Database, now: number): Promise<number> {
  const r = await db.prepare("DELETE FROM outbox WHERE status = 'sent' AND sent_at < ?").bind(iso(now - OUTBOX_RETENTION_MS)).run();
  return r.meta.changes ?? 0;
}

/** Workspace tokens for Candor's own client, cached until shortly before they expire. */
export function appTokens(opts: { issuer: string; clientId: string; clientSecret: string; fetch: typeof fetch }) {
  const cache = new Map<string, { token: string; until: number }>();
  return async (org: string, resource: string, scopes: Scope[]): Promise<string> => {
    const key = `${org} ${resource} ${scopes.join(" ")}`;
    const hit = cache.get(key);
    if (hit && hit.until > Date.now()) return hit.token;
    const t = await appToken({ issuer: opts.issuer, clientId: opts.clientId, clientSecret: opts.clientSecret, org, resource, scopes, fetch: opts.fetch, signal: AbortSignal.timeout(DEFAULT_DELIVERY_POLICY.callTimeoutMs) });
    cache.set(key, { token: t.access_token, until: Date.now() + Math.max(0, t.expires_in - 30) * 1000 });
    return t.access_token;
  };
}

/** The bus over HTTP: `POST /v1/events` with Candor's publish-only token for the workspace. */
export function httpBusPublisher(opts: { eventsUrl: string; tokenFor: (org: string) => Promise<string>; fetch: typeof fetch }): BusPublisher {
  return {
    async publish(orgId, event) {
      const res = await opts.fetch(`${opts.eventsUrl.replace(/\/$/, "")}/v1/events`, {
        method: "POST",
        headers: { authorization: `Bearer ${await opts.tokenFor(orgId)}`, "content-type": "application/json" },
        body: JSON.stringify({ events: [event] }),
        redirect: "manual",
        signal: AbortSignal.timeout(DEFAULT_DELIVERY_POLICY.callTimeoutMs),
      });
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        body = undefined;
      }
      return { status: res.status, body };
    },
  };
}

export { EVENTS_AUDIENCE };
