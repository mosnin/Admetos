import { matchesFilter, parseAppWildcard } from "@admetos/contracts";

/** SQL matching `type` against subscription filters, and its parameters. Empty for `com.admetos.*`. */
export function filterSql(filters: readonly string[]): { sql: string; params: (string | number)[] } {
  if (filters.includes("com.admetos.*")) return { sql: "", params: [] };
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  for (const filter of filters) {
    if (parseAppWildcard(filter)) {
      // Types have five segments and no `*`, so GLOB's `*` here stands for exactly one app.
      clauses.push("type GLOB ?");
      params.push(filter);
    } else if (filter.endsWith(".*")) {
      const prefix = filter.slice(0, -1);
      // A log read can have 50 prefixes plus a caller, floor and limit.
      // One parameter per filter keeps the complete query under D1's 100.
      clauses.push("instr(type, ?) = 1");
      params.push(prefix);
    } else {
      clauses.push("type = ?");
      params.push(filter);
    }
  }
  return { sql: ` AND (${clauses.join(" OR ")})`, params };
}

/** Enumerate at most this many distinct keys in the index. Large product
 * catalogues fall back to the ordered log. No cursor or type is persisted. */
const MAX_TYPES = 128;
/** Local D1 accepts at most five terms in a compound SELECT. Above that
 * limit use the ordered log. Four parameters per branch stay below 100. */
const MAX_BRANCHES = 5;

type Position = { orgid: string; filter: string; ack_floor: number };
type Range = { sql: string; params: (string | number)[] };

/** A sparse multi-type filter can be answered by merging exact ranges.
 * Use a successor seek on (orgid,type,seq) rather than walking repeated
 * entries for the same type. Enumerate only inside the relevant prefix.
 * A trailing NULL proves this bounded list covers the whole prefix. */
async function topics(db: D1Database, c: Position) {
  const cross = parseAppWildcard(c.filter);
  if (c.filter === "com.admetos.*" || (!cross && !c.filter.endsWith(".*"))) return null;
  const prefix = cross ? "com.admetos." : c.filter.slice(0, -1);
  // Every legal prefix ends in '.'. Its exclusive ASCII successor is '/'.
  // Without this index, every successor could sort the full workspace.
  // Require it on both seeks. Only the missing-index case can use the
  // direct scan. A different storage failure must reach the caller.
  const query = () => db
    .prepare(
      `SELECT type, (SELECT max(seq) FROM events WHERE orgid = ?1) AS head FROM (
         WITH RECURSIVE topics(type) AS (
           SELECT (SELECT type FROM events INDEXED BY pull_topic WHERE orgid = ?1 AND type >= ?2 AND type < ?3 ORDER BY type LIMIT 1)
           UNION ALL
           SELECT (SELECT type FROM events INDEXED BY pull_topic WHERE orgid = ?1 AND type > topics.type AND type < ?3 ORDER BY type LIMIT 1)
           FROM topics WHERE type IS NOT NULL LIMIT ?4
         )
         SELECT type FROM topics
       )`,
    )
    .bind(c.orgid, prefix, prefix.slice(0, -1) + "/", MAX_TYPES + 1)
    .all<{ type: string | null; head: number | null }>();
  let rows;
  try {
    rows = await query();
  } catch (error) {
    if (error instanceof Error && /no such index: pull_topic\b/i.test(error.message)) return null;
    throw error;
  }
  const { results } = rows;
  if (!results.some(r => r.type === null)) return null;
  const types = results.flatMap(r => r.type && matchesFilter(c.filter, r.type) ? [r.type] : []);
  if (types.length > MAX_BRANCHES) return null;
  return { types, head: results[0]?.head ?? 0 };
}

/** An ordered range of matching sequence numbers. Bound any merge by the
 * head from the same statement that read its type set. A newly arriving
 * type must never be skipped by moving the floor over a later known type.
 * Exact, global and fallback scans see their own statement's snapshot. */
export async function logRange(
  db: D1Database, c: Position, columns: "seq" | "seq, type, subject", limit?: number,
): Promise<Range> {
  const keys = await topics(db, c);
  const params: Range["params"] = [];
  const source = `SELECT ${columns} FROM events WHERE orgid = ? AND seq > ?`;
  let sql: string;
  if (keys === null) {
    const f = filterSql([c.filter]);
    params.push(c.orgid, c.ack_floor, ...f.params);
    sql = source + f.sql;
  } else if (!keys.types.length) {
    return { sql: `SELECT ${columns} FROM events WHERE 0`, params };
  } else {
    sql = keys.types.map(type => {
      params.push(c.orgid, c.ack_floor, keys.head, type);
      // This upper bound protects a snapshot. Unary +
      // keeps SQLite from using it to prefer the broad org/sequence index
      // over the type range. Both operands are bound integers.
      return source + " AND +seq <= ? AND type = ?";
    }).join(" UNION ALL ");
  }
  sql += " ORDER BY seq";
  if (limit !== undefined) {
    sql += " LIMIT ?";
    params.push(limit);
  }
  return { sql, params };
}
