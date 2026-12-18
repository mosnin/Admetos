import { APP_ROLE, AGENT_ROLE, EVENT_RECEIVERS, ObjectAudience, agentIdFromSubject, type AccessTokenClaims } from "@admetos/contracts";

/**
 * Who reads the shared graph, and which records they may read (specs/events.md,
 * "Shared graph"). A record whose card names an `audience` is served only to
 * someone in it, or to its own app; every other card is the whole workspace's.
 *
 * A person is named by their token's `sub` and their teams (`org.teams`), an
 * agent by its `sub` and its `agt_` id. A machine token speaks for an app, not
 * for anyone, so it is in no audience: it reads only the workspace's cards and
 * its own app's. That is the case for the MCP gateway's graph token and for an
 * installation reading on someone's behalf (a Slack unfurl).
 */
export interface Reader {
  app: string;
  principals: readonly string[];
  teams: readonly string[];
}

export function readerOf(claims: AccessTokenClaims & { app: string }): Reader {
  const role = claims.org.role;
  if (role === APP_ROLE) return { app: claims.app, principals: [], teams: [] };
  if (role === AGENT_ROLE) {
    const agent = agentIdFromSubject(claims.sub);
    return { app: claims.app, principals: agent ? [claims.sub, agent] : [claims.sub], teams: [] };
  }
  return { app: claims.app, principals: [claims.sub], teams: claims.org.teams ?? [] };
}

/** A record as the graph stores it: its owning app and its `audience` column (JSON, or null for the workspace). */
export interface Audienced {
  app: string;
  audience: string | null;
}

/**
 * Whether `reader` may read the record. A stored audience that no longer parses
 * is read as naming no one: a record never becomes the workspace's by mistake.
 */
export function mayRead(reader: Reader, row: Audienced): boolean {
  if (row.audience === null) return true;
  if (row.app === reader.app) return true;
  let audience: ObjectAudience;
  try {
    const parsed = ObjectAudience.safeParse(JSON.parse(row.audience));
    if (!parsed.success) return false;
    audience = parsed.data;
  } catch {
    return false;
  }
  return audience.principals.some((p) => reader.principals.includes(p)) || audience.teams.some((t) => reader.teams.includes(t));
}

/**
 * The URNs among `urns` that `reader` may not read: records, live or deleted,
 * whose audience leaves them out (a tombstone keeps its audience). A URN the
 * graph holds no row for is not hidden (it is a bare reference). One query,
 * the URNs as one JSON array.
 */
export async function hiddenAmong(db: D1Database, orgid: string, urns: readonly string[], reader: Reader): Promise<Set<string>> {
  const out = new Set<string>();
  if (!urns.length) return out;
  const { results } = await db
    .prepare(`SELECT urn, app, audience FROM objects WHERE orgid = ? AND audience IS NOT NULL AND urn IN (SELECT value FROM json_each(?))`)
    .bind(orgid, JSON.stringify(urns))
    .all<{ urn: string } & Audienced>();
  for (const r of results) if (!mayRead(reader, r)) out.add(r.urn);
  return out;
}

/**
 * `mayRead` as SQL over a joined `objects o` (absent: a bare reference, which
 * anyone may read), for reads that page: filtering after the query would let a
 * page's cursor name a record the reader was not shown. The graph writes an
 * audience only from a parsed `ObjectAudience`, so it is valid JSON. Bind
 * `readableArgs(reader)` in its place (numbered from `at` when given).
 */
export function readableSql(at?: number): string {
  const [app, principals, teams] = at === undefined ? ["?", "?", "?"] : [`?${at}`, `?${at + 1}`, `?${at + 2}`];
  return `(o.audience IS NULL OR o.app = ${app}
  OR EXISTS (SELECT 1 FROM json_each(o.audience, '$.principals') a WHERE a.value IN (SELECT value FROM json_each(${principals})))
  OR EXISTS (SELECT 1 FROM json_each(o.audience, '$.teams') t WHERE t.value IN (SELECT value FROM json_each(${teams}))))`;
}
/** `readableSql()` with plain `?` placeholders; a query with numbered ones uses `readableSql(n)`. */
export const READABLE_SQL = readableSql();

export function readableArgs(reader: Reader): string[] {
  return [reader.app, JSON.stringify(reader.principals), JSON.stringify(reader.teams)];
}

/**
 * The org-wide views leave out events only named apps may receive
 * (`EVENT_RECEIVERS`, a remembered Drive folder's events): no one app's own.
 * Append to a `WHERE` on `events` and bind `RESTRICTED_ARGS` in its place.
 */
export const RESTRICTED_SQL = EVENT_RECEIVERS.map(() => " AND substr(type, 1, length(?)) <> ?").join("");
export const RESTRICTED_ARGS: readonly string[] = EVENT_RECEIVERS.flatMap((r) => [r.prefix, r.prefix]);
