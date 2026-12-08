import { generateRandomString } from "better-auth/crypto";
import { ACCOUNTS_APP, EVENTS_AUDIENCE, EventEnvelope, type AccountsEventType } from "@admetos/contracts";
import { createLogger, errorFields, outboundTraceparent } from "@admetos/sdk/trace";
import { sql } from "kysely";
import type { Sql } from "./limits.js";

/**
 * Accounts' platform events on the bus (specs/events.md, "Platform
 * publishers"): a member removed or leaving, a workspace deleted, an app
 * removed, an agent revoked. Each is written to `eventOutbox` in the request
 * that made the change and sent by that request (best effort) and by the cron
 * until the bus takes it. The event id is the outbox id, so a resend after a
 * lost response is a duplicate the bus ignores.
 *
 * Payloads are ids only. Accounts publishes as itself: `source: adm://accounts`,
 * `actortype: system`, `actorid: accounts`, with a bus token it signs for the
 * workspace (auth.ts `platformBusToken`), which the bus accepts without an
 * installation because Accounts is a platform publisher.
 */

const log = createLogger("accounts");

export interface OutboxOrg {
  id: string;
  slug: string;
  name: string;
}

/** The port the outbox publishes through: one workspace's events per call. Throws when the bus refuses or cannot be reached. */
export interface BusPublisher {
  publish(org: OutboxOrg, events: EventEnvelope[]): Promise<void>;
}

interface Row {
  id: string;
  organizationId: string;
  orgSlug: string;
  orgName: string;
  envelope: string;
  attempts: number;
}

/** After this many failed sends a row waits for the cron at most once an hour. */
const MAX_BACKOFF_MS = 60 * 60 * 1000;
/** Sent rows older than this are deleted by default (OUTBOX_RETENTION_DAYS, retention.ts); the bus keeps the event. */
export const OUTBOX_RETENTION_MS = 7 * 24 * 3600 * 1000;

export class EventOutbox {
  constructor(private readonly db: Sql) {}

  /**
   * Record one event about `org`. `subject` is the record's URN. A step that
   * may run twice passes a fixed `id`: the second enqueue is ignored.
   */
  async enqueue(
    org: OutboxOrg,
    type: AccountsEventType,
    subject: string,
    data: Record<string, unknown>,
    opts: { id?: string } = {},
  ): Promise<string> {
    const id = opts.id ?? `acc_${generateRandomString(24, "a-z", "A-Z", "0-9")}`;
    const now = Date.now();
    const traceparent = outboundTraceparent();
    const envelope = EventEnvelope.parse({
      specversion: "1.0",
      id,
      source: `adm://${ACCOUNTS_APP}`,
      type,
      time: new Date(now).toISOString(),
      subject,
      datacontenttype: "application/json",
      data,
      orgid: org.id,
      actortype: "system",
      actorid: ACCOUNTS_APP,
      ...(traceparent ? { traceparent } : {}),
    });
    await sql`
      insert into "eventOutbox" ("id", "organizationId", "orgSlug", "orgName", "envelope", "createdAt", "attempts", "nextAttemptAt")
      values (${id}, ${org.id}, ${org.slug}, ${org.name}, ${JSON.stringify(envelope)}, ${now}, 0, ${now})
      on conflict ("id") do nothing`.execute(this.db);
    return id;
  }

  /** Unsent events, oldest first; events written in the same millisecond in the order they were written. */
  async pending(limit = 100, now = Date.now()): Promise<{ id: string; org: OutboxOrg; envelope: EventEnvelope; attempts: number }[]> {
    const { rows } = await sql<Row>`
      select "id", "organizationId", "orgSlug", "orgName", "envelope", "attempts" from "eventOutbox"
       where "sentAt" is null and "nextAttemptAt" <= ${now} order by "createdAt", rowid limit ${limit}`.execute(this.db);
    return rows.map((r) => ({
      id: r.id,
      org: { id: r.organizationId, slug: r.orgSlug, name: r.orgName },
      envelope: JSON.parse(r.envelope) as EventEnvelope,
      attempts: Number(r.attempts),
    }));
  }

  /**
   * Send what is due, one workspace at a time. A workspace whose send fails is
   * retried later with backoff; the others still go. Returns how many were sent.
   */
  async drain(bus: BusPublisher, now = Date.now(), limit = 100): Promise<number> {
    const due = await this.pending(limit, now);
    const byOrg = new Map<string, typeof due>();
    for (const r of due) byOrg.set(r.org.id, [...(byOrg.get(r.org.id) ?? []), r]);
    let sent = 0;
    for (const rows of byOrg.values()) {
      const org = rows[0]!.org;
      try {
        await bus.publish(org, rows.map((r) => r.envelope));
        for (const r of rows) {
          await sql`update "eventOutbox" set "sentAt" = ${now}, "attempts" = "attempts" + 1, "lastError" = null where "id" = ${r.id}`.execute(this.db);
        }
        sent += rows.length;
      } catch (err) {
        log.warn("platform events not published", { orgId: org.id, count: rows.length, ...errorFields(err) });
        for (const r of rows) {
          const wait = Math.min(MAX_BACKOFF_MS, 30_000 * 2 ** r.attempts);
          const reason = err instanceof Error ? err.message.slice(0, 200) : "failed";
          await sql`update "eventOutbox" set "attempts" = "attempts" + 1, "nextAttemptAt" = ${now + wait}, "lastError" = ${reason} where "id" = ${r.id}`.execute(this.db);
        }
      }
    }
    return sent;
  }

  /** Delete at most `limit` rows the bus took more than `retentionMs` ago (retention.ts). Unsent rows always stay. */
  async prune(now = Date.now(), retentionMs = OUTBOX_RETENTION_MS, limit = 500): Promise<number> {
    const r = await sql`
      delete from "eventOutbox" where "id" in (
        select "id" from "eventOutbox" where "sentAt" is not null and "sentAt" < ${now - retentionMs} order by "sentAt" limit ${limit})`.execute(this.db);
    return Number(r.numAffectedRows ?? 0);
  }

  /** Rename a workspace on its rows (an erased person's personal workspace loses their name, rights.ts). */
  async renameOrg(orgId: string, name: string): Promise<void> {
    await sql`update "eventOutbox" set "orgName" = ${name} where "organizationId" = ${orgId}`.execute(this.db);
  }
}

/** Bus tokens Accounts signs for itself live this long. */
export const PLATFORM_BUS_TOKEN_TTL_SECONDS = 120;

/** Claims of Accounts' own bus token for one workspace (auth.ts `platformBusToken`): publish only. */
export function platformBusClaims(issuer: string, org: OutboxOrg, jti: string) {
  const iat = Math.floor(Date.now() / 1000);
  return {
    iss: issuer,
    aud: EVENTS_AUDIENCE,
    sub: ACCOUNTS_APP,
    client_id: ACCOUNTS_APP,
    app: ACCOUNTS_APP,
    scope: "events:publish",
    org: { id: org.id, slug: org.slug, name: org.name, role: "app" },
    iat,
    exp: iat + PLATFORM_BUS_TOKEN_TTL_SECONDS,
    jti,
  };
}

/** The bus over HTTP, with a token from `token` per call. */
export function httpBusPublisher(opts: { eventsUrl: string; token: (org: OutboxOrg) => Promise<string>; fetch: typeof fetch }): BusPublisher {
  return {
    async publish(org, events) {
      const res = await opts.fetch(new URL("/v1/events", opts.eventsUrl), {
        method: "POST",
        headers: { authorization: `Bearer ${await opts.token(org)}`, "content-type": "application/json" },
        body: JSON.stringify({ events }),
        signal: AbortSignal.timeout(10_000),
        redirect: "error",
      });
      if (!res.ok) throw new Error(`bus HTTP ${res.status}`);
    },
  };
}
