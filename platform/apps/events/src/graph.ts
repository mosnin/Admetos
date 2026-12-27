import { EventObjectData, RECORD_VIEW_SCHEMA, ObjectAudience, ObjectCard, parseUrn, type EventEnvelope, type Link } from "@admetos/contracts";
import { READABLE_SQL, mayRead, readableArgs, type Reader } from "./audience.js";

/**
 * The workspace's shared graph (specs/events.md, "Objects and links"): the
 * newest card per record and what each record's owner says it relates to,
 * indexed from accepted events.
 *
 * An event is indexed only when its `subject` is an object URN of the app that
 * published it: an app describes its own records, never another's. A
 * `.deleted` event drops the card (leaving a tombstone, so an older event that
 * arrives late cannot bring it back; it keeps the card's audience, so a
 * private record does not become the workspace's by being deleted) and the
 * record's outgoing links; links
 * other records hold to it stay, because they are other products' statements.
 * Otherwise `data` must pass `EventObjectData`; when it does not, the event is
 * still accepted and nothing is indexed.
 *
 * Order is the envelope's `time`, not arrival: a write lands only when its
 * event is at least as new as what the row reflects. A subject upgraded
 * to a complete view stays on the owner revision protocol (0014).
 */

export function isDeleteType(type: string): boolean {
  return type.endsWith(".deleted");
}

/** The graph writes for one accepted event, to run in the same batch as its insert. Empty when it indexes nothing. */
export function graphStatements(db: D1Database, e: EventEnvelope, publisherApp: string, now: number): D1PreparedStatement[] {
  if (e.dataschema === RECORD_VIEW_SCHEMA) return []; // Indexed by the log insert in 0014.
  const urn = e.subject;
  const owner = urn ? parseUrn(urn) : null;
  if (!urn || !owner || owner.app !== publisherApp) return [];
  const time = Date.parse(e.time);
  if (!Number.isFinite(time)) return [];

  if (isDeleteType(e.type)) {
    // A delete may name the record's audience too, for when it arrives before the card that did.
    const named = ObjectAudience.safeParse((e.data as { audience?: unknown } | undefined)?.audience);
    return [
      db
        .prepare(
          `INSERT INTO objects (orgid, urn, app, is_kind, card, audience, deleted, event_id, event_time, updated_at)
           VALUES (?, ?, ?, NULL, NULL, ?, 1, ?, ?, ?)
           ON CONFLICT (orgid, urn) DO UPDATE SET
             is_kind = NULL, card = NULL, deleted = 1, audience = COALESCE(excluded.audience, objects.audience),
             event_id = excluded.event_id, event_time = excluded.event_time, updated_at = excluded.updated_at
           WHERE objects.view_revision IS NULL AND excluded.event_time >= objects.event_time`,
        )
        .bind(e.orgid, urn, owner.app, named.success ? JSON.stringify(named.data) : null, e.id, time, now),
      db.prepare(`DELETE FROM links WHERE orgid = ? AND from_urn = ? AND event_time <= ?
                  AND NOT EXISTS (SELECT 1 FROM objects WHERE orgid = ? AND urn = ? AND view_revision IS NOT NULL)`)
        .bind(e.orgid, urn, time, e.orgid, urn),
    ];
  }

  const parsed = EventObjectData.safeParse(e.data ?? {});
  if (!parsed.success) return [];
  const out: D1PreparedStatement[] = [];
  const card = parsed.data.object;
  if (card) {
    // A newer statement wins; at the same time a live card takes the later arrival and a tombstone stays.
    out.push(
      db
        .prepare(
          `INSERT INTO objects (orgid, urn, app, is_kind, card, audience, deleted, event_id, event_time, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
           ON CONFLICT (orgid, urn) DO UPDATE SET
             is_kind = excluded.is_kind, card = excluded.card, audience = excluded.audience, deleted = 0,
             event_id = excluded.event_id, event_time = excluded.event_time, updated_at = excluded.updated_at
           WHERE objects.view_revision IS NULL AND (excluded.event_time > objects.event_time
              OR (excluded.event_time = objects.event_time AND objects.deleted = 0))`,
        )
        .bind(e.orgid, urn, owner.app, card.is, JSON.stringify(card), parsed.data.audience ? JSON.stringify(parsed.data.audience) : null, e.id, time, now),
    );
    // A restricted card that arrives after the record's delete still restricts the tombstone that delete left
    // without an audience: the record was private, and its links and events stay so.
    if (parsed.data.audience) {
      out.push(
        db
          .prepare("UPDATE objects SET audience = ? WHERE orgid = ? AND urn = ? AND view_revision IS NULL AND deleted = 1 AND audience IS NULL AND event_time > ?")
          .bind(JSON.stringify(parsed.data.audience), e.orgid, urn, time),
      );
    }
  }
  const links = dedupeLinks(parsed.data.links ?? []);
  if (links.length) {
    // One statement for all of an event's links, so a batch stays small. Not written past a newer delete of the record.
    out.push(
      db
        .prepare(
          `INSERT INTO links (orgid, from_urn, rel, to_urn, to_is, to_title, event_id, event_time)
           SELECT ?, ?, json_extract(value, '$.rel'), json_extract(value, '$.urn'),
                  json_extract(value, '$.is'), json_extract(value, '$.title'), ?, ?
           FROM json_each(?)
           WHERE NOT EXISTS (SELECT 1 FROM objects WHERE orgid = ? AND urn = ?
                             AND (view_revision IS NOT NULL OR (deleted = 1 AND event_time >= ?)))
           ON CONFLICT (orgid, from_urn, rel, to_urn) DO UPDATE SET
             to_is = excluded.to_is, to_title = excluded.to_title,
             event_id = excluded.event_id, event_time = excluded.event_time
           WHERE excluded.event_time >= links.event_time`,
        )
        .bind(e.orgid, urn, e.id, time, JSON.stringify(links), e.orgid, urn, time),
    );
  }
  return out;
}

function dedupeLinks(links: Link[]): Link[] {
  const seen = new Map<string, Link>();
  for (const l of links) seen.set(`${l.rel} ${l.urn}`, l);
  return [...seen.values()];
}

// ---- reads ---------------------------------------------------------------

export interface StoredObject {
  urn: string;
  app: string;
  kind: string;
  card: ObjectCard;
  eventId: string;
  time: string;
}

export interface LinkView {
  rel: string;
  urn: string;
  /** The publisher's hint for an outgoing link; absent for an incoming one. */
  is?: string;
  title?: string;
  /** The other record's current card, when the graph has one. */
  object?: ObjectCard;
  eventId: string;
  time: string;
}

interface ObjectRow {
  urn: string;
  app: string;
  card: string | null;
  audience: string | null;
  deleted: number;
  event_id: string;
  event_time: number;
}

/** The record's current card in the org, or null when unknown, deleted, or not the reader's to read. */
export async function readObject(db: D1Database, orgid: string, urn: string, reader: Reader): Promise<StoredObject | null> {
  const row = await db
    .prepare("SELECT urn, app, card, audience, deleted, event_id, event_time FROM objects WHERE orgid = ? AND urn = ?")
    .bind(orgid, urn)
    .first<ObjectRow>();
  if (!row || row.deleted || !row.card || !mayRead(reader, row)) return null;
  const card = parseCard(row.card);
  if (!card) return null;
  return { urn: row.urn, app: row.app, kind: parseUrn(row.urn)?.kind ?? "", card, eventId: row.event_id, time: new Date(row.event_time).toISOString() };
}

export type Direction = "outgoing" | "incoming";

/**
 * One page of a record's links in one direction, in a stable order with a
 * keyset cursor: outgoing by (rel, to), incoming by (from, rel). A link whose
 * other record the reader may not read is left out, title hint and all, in the
 * query itself (`READABLE_SQL`), so a page is full and a cursor only ever names
 * a link the reader was shown. The caller checks the record itself.
 */
export async function readLinks(
  db: D1Database,
  orgid: string,
  urn: string,
  direction: Direction,
  limit: number,
  after: [string, string] | null,
  reader: Reader,
): Promise<{ links: LinkView[]; next: string | null }> {
  const outgoing = direction === "outgoing";
  const [k1, k2] = outgoing ? ["l.rel", "l.to_urn"] : ["l.from_urn", "l.rel"];
  const other = outgoing ? "l.to_urn" : "l.from_urn";
  const params: (string | number)[] = [orgid, urn, ...readableArgs(reader)];
  // A tombstone still says who may read the record; only a live record contributes its card.
  let sql = `SELECT l.rel, l.from_urn, l.to_urn, l.to_is, l.to_title, l.event_id, l.event_time,
                    CASE WHEN o.deleted = 0 THEN o.card END AS card
             FROM links l LEFT JOIN objects o ON o.orgid = l.orgid AND o.urn = ${other}
             WHERE l.orgid = ? AND ${outgoing ? "l.from_urn" : "l.to_urn"} = ? AND ${READABLE_SQL}`;
  if (after) {
    // A row-value seek lets SQLite start at the exact pair in the
    // covering order. The disjunction scanned every earlier link.
    sql += ` AND (${k1}, ${k2}) > (?, ?)`;
    params.push(after[0], after[1]);
  }
  sql += ` ORDER BY ${k1}, ${k2} LIMIT ?`;
  params.push(limit + 1);
  const { results } = await db
    .prepare(sql)
    .bind(...params)
    .all<{ rel: string; from_urn: string; to_urn: string; to_is: string | null; to_title: string | null; event_id: string; event_time: number; card: string | null }>();
  const page = results.slice(0, limit);
  const links = page.map((r) => {
    const card = r.card ? parseCard(r.card) : null;
    return {
      rel: r.rel,
      urn: outgoing ? r.to_urn : r.from_urn,
      ...(outgoing && r.to_is ? { is: r.to_is } : {}),
      ...(outgoing && r.to_title ? { title: r.to_title } : {}),
      ...(card ? { object: card } : {}),
      eventId: r.event_id,
      time: new Date(r.event_time).toISOString(),
    } satisfies LinkView;
  });
  const last = page[page.length - 1];
  const next = results.length > limit && last ? encodeCursor(outgoing ? [last.rel, last.to_urn] : [last.from_urn, last.rel]) : null;
  return { links, next };
}

function parseCard(raw: string): ObjectCard | null {
  try {
    const card = ObjectCard.safeParse(JSON.parse(raw));
    return card.success ? card.data : null;
  } catch {
    return null;
  }
}

export function encodeCursor(key: [string, string]): string {
  return btoa(JSON.stringify(key)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeCursor(cursor: string): [string, string] | null {
  try {
    const b64 = cursor.replace(/-/g, "+").replace(/_/g, "/");
    const v = JSON.parse(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4))) as unknown;
    return Array.isArray(v) && v.length === 2 && v.every((s) => typeof s === "string" && s.length <= 256) ? [v[0], v[1]] : null;
  } catch {
    return null;
  }
}
