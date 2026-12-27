import {
  chainAfter,
  RECORD_VIEW_SCHEMA,
  closesCycle,
  formatOriginChain,
  parseOriginChain,
  type ChainRefusal,
  type EventEnvelope,
  type OriginChainEntry,
} from "@admetos/contracts";

/**
 * Event safety at publish (ADR 0024, specs/events.md "Hops, cycles and
 * idempotency"). The bus does not take a derived event's word for how far it
 * is from its origin: when the cause named by `causationid` is in its log (or
 * earlier in the same request), it recomputes the hop count, the origin chain
 * and the correlation id from the cause, never lowering the hop count. Then it
 * refuses the event if the hop count passes the org's limit, or if the actor
 * already did the same type of thing to the same subject earlier in the chain.
 */

/** The fields of a stored cause that its effects inherit. */
export type Cause = Pick<EventEnvelope, "id" | "type" | "subject" | "actortype" | "actorid" | "hopcount" | "originchain" | "correlationid">;

export type Stamped = { ok: true; event: EventEnvelope } | { ok: false; code: ChainRefusal; hop: number; limit: number };

/**
 * The event as the bus stores it, or the refusal. `cause` is the stored cause
 * when the bus holds it. Without one, a named cause still makes the event at
 * least one hop, and the chain the publisher sent is checked as given. An
 * origin event (no cause, no hop, no chain) is returned unchanged.
 */
export function stampChain(e: EventEnvelope, cause: Cause | undefined, limit: number): Stamped {
  const claimedHop = e.hopcount ?? 0;
  let hop = claimedHop;
  let chain: OriginChainEntry[] = parseOriginChain(e.originchain) ?? [];
  let correlation = e.correlationid;
  if (cause) {
    hop = Math.max(claimedHop, (cause.hopcount ?? 0) + 1);
    chain = chainAfter(cause);
    correlation = cause.correlationid ?? cause.id;
  } else if (e.causationid) {
    hop = Math.max(claimedHop, 1);
    correlation = e.correlationid ?? e.causationid;
  }
  if (hop > limit) return { ok: false, code: "hop_limit", hop, limit };
  if (closesCycle(e, chain)) return { ok: false, code: "cycle", hop, limit };
  // The sequence is the bus's to assign.
  const { subjectseq: _ignored, ...rest } = e;
  if (!e.causationid && hop === 0 && !chain.length) return { ok: true, event: rest as EventEnvelope };
  const originchain = formatOriginChain(chain);
  return {
    ok: true,
    event: {
      ...rest,
      hopcount: hop,
      ...(originchain ? { originchain } : {}),
      ...(correlation ? { correlationid: correlation } : {}),
    } as EventEnvelope,
  };
}

/**
 * The stored causes of `events`, by id: looked up in the event's org, then in
 * the publisher's (a consented cross-org event names a cause in its own org).
 */
export async function loadCauses(db: D1Database, events: readonly EventEnvelope[], publisherOrg: string): Promise<Map<string, Cause>> {
  const wanted = [...new Set(events.filter((e) => e.causationid).map((e) => `${e.orgid}\u0000${e.causationid}`))];
  const out = new Map<string, Cause>();
  if (!wanted.length) return out;
  const rows = await db.batch<{ envelope: string }>(
    wanted.map((w) => {
      const [orgid, id] = w.split("\u0000") as [string, string];
      return db
        .prepare("SELECT envelope FROM events WHERE id = ? AND orgid IN (?, ?) ORDER BY orgid = ? DESC LIMIT 1")
        .bind(id, orgid, publisherOrg, orgid);
    }),
  );
  for (const [i, r] of rows.entries()) {
    const raw = r.results[0]?.envelope;
    if (!raw) continue;
    out.set(wanted[i]!, JSON.parse(raw) as Cause);
  }
  return out;
}

export function causeKey(e: Pick<EventEnvelope, "orgid" | "causationid">): string {
  return `${e.orgid}\u0000${e.causationid}`;
}

/**
 * The insert of one accepted event. Fills the safety columns, and gives an
 * event with a subject the next position among that subject's events in the
 * org (`subject_seq`, also written into the stored envelope as `subjectseq`).
 * It runs inside the publish batch, which D1 executes as one serialized
 * transaction, so two events on one subject never share a position. Does
 * nothing on a repeat of the (org, id) or of the (org, app, idempotency key).
 * `suspectedCause` flags an unlinked follow-up (receipts.ts); it is stored
 * beside the event, never in its envelope.
 */
export function insertEvent(db: D1Database, e: EventEnvelope, publisherOrg: string, publisherApp: string, now: number, suspectedCause?: string): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO events (orgid, id, type, source, publisher_org, publisher_app, envelope, received_at, subject, subject_seq, hop_count, idempotency_key, suspected_cause, view_time)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6,
              CASE WHEN n.seq IS NULL THEN ?7 ELSE json_set(?7, '$.subjectseq', n.seq) END,
              ?8, ?9, n.seq, ?10, ?11, ?12, ?13
       FROM (SELECT CASE WHEN ?9 IS NULL THEN NULL
                         ELSE (SELECT COALESCE(MAX(subject_seq), 0) + 1 FROM events WHERE orgid = ?1 AND subject = ?9) END AS seq) AS n
       WHERE true
       ON CONFLICT DO NOTHING`,
    )
    .bind(e.orgid, e.id, e.type, e.source, publisherOrg, publisherApp, JSON.stringify(e), now, e.subject ?? null, e.hopcount ?? 0, e.idempotencykey ?? null, suspectedCause ?? null,
      e.dataschema === RECORD_VIEW_SCHEMA ? Date.parse(e.time) : null);
}
