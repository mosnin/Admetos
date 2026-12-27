import { ActivityItem, GRAPH_LIMITS, ObjectCard, compareGraphNames, parseUrn } from "@admetos/contracts";
import { READABLE_SQL, RESTRICTED_ARGS, RESTRICTED_SQL, hiddenAmong, mayRead, readableArgs, readableSql, type Reader } from "./audience.js";

/**
 * The Graph (ADR 0067): the shared graph's cards and links (`graph.ts`, ADR
 * 0004's tables) read as nodes. A node is one thing however many products
 * record it: the records joined by `same_as`, in either direction and
 * transitively, read as one, named by a canonical URN (Govern's record when
 * one is in the group, then the agent layer's, then the smallest URN, the
 * same order as the agent registry). Nothing here writes or stores anything:
 * identity, neighbours and search are derived on read from what the publish
 * path already indexed, so the event log stays the only truth and no text
 * beyond a card is kept.
 *
 * Every query is bound to one org. There is no read that takes two. Every read
 * is also for one reader (audience.ts): a record whose audience leaves them
 * out is not part of any node, neighbourhood, search or claim list they get,
 * and a node asked for by such a record's URN is not found.
 */

/** Most records one identity reads as. A group past this is cut, and says so. */
export const MAX_IDENTITY = GRAPH_LIMITS.identityNames;
/** Deepest neighbourhood a caller may ask for. */
export const MAX_DEPTH = GRAPH_LIMITS.walkDepth;
/** Most nodes a neighbourhood holds, the root included. */
export const MAX_NODES = GRAPH_LIMITS.walkNodes;
/** Most link rows read per step of a walk, so one busy record cannot make a walk unbounded. */
const ROWS_PER_STEP = GRAPH_LIMITS.stepEdges;
// A link either end of which the reader may not read (a tombstone keeps its
// audience) is left out in the query, so hidden neighbours never use up a step.
const visibleEnd = (end: string, first = 4) =>
  `NOT EXISTS (SELECT 1 FROM objects o WHERE o.orgid = ?1 AND o.urn = ${end} AND NOT ${readableSql(first)})`;

// Each side has a covering index ordered by its free endpoints. No row
// after the first k for one name can enter the first k of their union.
// Bound both sides *before* the merge so a single busy hub stays cheap.
function edgeCandidates(out: boolean) {
  const here = out ? "from_urn" : "to_urn";
  const there = out ? "to_urn" : "from_urn";
  return `SELECT pick.value AS id FROM json_each(?2) AS u
    CROSS JOIN json_each((
      SELECT json_group_array(id) FROM (
        SELECT l.rowid AS id FROM links l WHERE l.orgid = ?1 AND l.${here} = u.value
          AND l.rel != 'same_as' AND ${visibleEnd("l." + there)}
          ORDER BY ${out ? "l.rel, l.to_urn" : "l.from_urn, l.rel"} LIMIT ?3
      )
    )) AS pick WHERE ${visibleEnd("u.value")}`;
}

const SELECT_EDGES = `WITH candidates AS (${edgeCandidates(true)} UNION ALL ${edgeCandidates(false)})
  SELECT DISTINCT l.from_urn, l.rel, l.to_urn FROM candidates c
    CROSS JOIN links l ON l.rowid = c.id AND l.orgid = ?1
    ORDER BY l.from_urn, l.rel, l.to_urn LIMIT ?3`;
/** Most recent events and open claims a node carries. */
export const MAX_RECENT = GRAPH_LIMITS.nodeEvents;
export const MAX_CLAIMS = GRAPH_LIMITS.openClaims;

export interface NodeRecord {
  urn: string;
  app: string;
  kind: string;
  card: ObjectCard;
  time: string;
}

export interface GraphNode {
  /** The canonical URN of the identity. */
  id: string;
  /** Every URN the identity reads as, sorted, the canonical one included. */
  urns: string[];
  /** The canonical record's card, else the newest live one. Absent when no record of the group has a live card. */
  card?: ObjectCard;
  /** The live records of the group, sorted by URN. */
  records: NodeRecord[];
  /** A limit cut the identity or, in a NodeView, its recent activity or open claims. */
  truncated?: true;
}

export interface NodeView extends GraphNode {
  /** The URN that was asked for. */
  urn: string;
  /** The newest events whose subject is any URN of the node, newest first. */
  recent: ActivityItem[];
  /** Open claims about any URN of the node, newest first. */
  claims: { urn: string; card: ObjectCard; time: string }[];
}

export interface Edge {
  from: string;
  rel: string;
  to: string;
}

export interface Neighbourhood {
  root: string;
  nodes: (GraphNode & { depth: number })[];
  edges: Edge[];
  /** True when a bound (nodes or rows per step) cut the walk. */
  truncated: boolean;
}

/**
 * The gateway checks root aliases against the separate node response.
 * Only neighbours need the selected card. All identities, cuts and edge
 * decisions come from the same read as the regular neighbourhood view.
 */
export function forBrief({ root, nodes, edges, truncated }: Neighbourhood) {
  return {
    root, edges, truncated,
    nodes: nodes.map(({ id, depth, urns, card }) =>
      depth === 0 ? { id, depth, urns } : { id, depth, ...(card ? { card } : {}) }),
  };
}

export function canonical(urns: readonly string[]): string {
  return [...urns].sort(compareGraphNames)[0]!;
}

// Each directed lookup needs at most 33 distinct visible endpoints to
// decide any 32-member identity, even with a self-link. Examine both sides
// independently. A hidden bridge cannot connect two readable records.
function aliases(out: boolean) {
  const here = out ? "from_urn" : "to_urn";
  const there = out ? "to_urn" : "from_urn";
  return `(SELECT json_group_array(name) FROM (
    SELECT a.${there} AS name FROM links a
      WHERE a.orgid = ?1 AND a.${here} = u.value AND a.rel = 'same_as'
        AND ${visibleEnd("a." + there, 3)}
      ORDER BY a.${there} LIMIT ${MAX_IDENTITY + 1}
  ))`;
}

// One bind for names. Keep the indexed seek over (org, urn) and get both
// visible adjacency and the current card for the same name in one statement.
const PAGE_NAMES = 256;
const SELECT_NAMES = (source: string) => `SELECT u.value AS urn, o.app, CASE WHEN o.deleted = 0 THEN o.card END AS card,
  o.event_time, o.audience, ${aliases(true)} AS outgoing, ${aliases(false)} AS incoming
  FROM ${source} AS u LEFT JOIN objects o ON o.orgid = ?1 AND o.urn = u.value
  WHERE ${readableSql(3)}`;
const DIRECT_NAMES = SELECT_NAMES("json_each(?2)");
// When an alias chain continues past the first two waves, read ahead.
// This limit bounds prefetch only. The outer union always includes the
// requested names. A separate walk below checks actual reachability,
// visibility and the maximum identity size for each individual root.
const CHAIN_NAMES = `WITH RECURSIVE walk(value) AS (
    SELECT root.value FROM json_each(?2) root WHERE ${visibleEnd("root.value", 3)}
    UNION SELECT v.value FROM walk u CROSS JOIN json_each(${aliases(true)}) v
    UNION SELECT v.value FROM walk u CROSS JOIN json_each(${aliases(false)}) v
    LIMIT ${PAGE_NAMES}
  ) ${SELECT_NAMES("(SELECT value FROM json_each(?2) UNION SELECT value FROM walk)")}`;

interface NameRow {
  urn: string;
  app: string | null;
  card: string | null;
  event_time: number | null;
  audience: string | null;
  outgoing: string;
  incoming: string;
}
type Name = { adjacent: string[]; record?: NodeRecord };

async function loadNames(
  db: D1Database, orgid: string, missing: Set<string>, found: Map<string, Name | null>, reader: Reader, wave: number,
) {
  const input = [...missing];
  for (let at = 0; at < input.length; at += PAGE_NAMES) {
    const slice = input.slice(at, at + PAGE_NAMES);
    // Prefetch only when one page can hold every requested component
    // at its independent maximum. Wider chains use the normal wave.
    const ahead = wave >= 2 && slice.length * MAX_IDENTITY <= PAGE_NAMES;
    const { results } = await db.prepare(ahead ? CHAIN_NAMES : DIRECT_NAMES)
      .bind(orgid, JSON.stringify(slice), ...readableArgs(reader)).all<NameRow>();
    for (const row of results) {
      if (found.has(row.urn)) continue;
      const { urn, app, audience, event_time: time } = row;
      if (app && !mayRead(reader, { app, audience })) continue;
      const adjacent: string[] = [...JSON.parse(row.outgoing), ...JSON.parse(row.incoming)];
      const entry: Name = { adjacent };
      const card = row.card && parseCard(row.card);
      if (card && app && time !== null) {
        entry.record = { urn, app, kind: parseUrn(urn)?.kind ?? "", card, time: new Date(time).toISOString() };
      }
      found.set(urn, entry);
    }
    for (const u of slice) if (!found.has(u)) found.set(u, null);
  }
}

/** Share lookups within a batch, never a name budget, answer or authorization between readers. */
async function readNodes(db: D1Database, orgid: string, roots: string[], reader: Reader) {
  if (roots.length > PAGE_NAMES) throw new RangeError("Too many graph roots");
  const found = new Map<string, Name | null>();
  const walks = roots.map(root => ({ root, frontier: [root], seen: new Set([root]), truncated: false }));
  for (let round = 0; ; round++) {
    const missing = new Set<string>();
    let active = false;
    for (const walk of walks) {
      if (walk.frontier.length) active = true;
      for (const u of walk.frontier) if (!found.has(u)) missing.add(u);
    }
    if (!active) break;
    await loadNames(db, orgid, missing, found, reader, round);
    for (const walk of walks) {
      const { frontier, seen } = walk;
      walk.frontier = [];
      // A cut still loads the cards of the last names admitted.
      if (!frontier.length || walk.truncated) continue;
      const wave = new Set<string>();
      for (const u of frontier) {
        const name = found.get(u);
        if (name) for (const v of name.adjacent) if (!seen.has(v)) wave.add(v);
      }
      for (const v of [...wave].sort()) {
        if (seen.size >= MAX_IDENTITY) {
          walk.truncated = true;
          break;
        }
        seen.add(v);
        walk.frontier.push(v);
      }
    }
  }
  return walks.map(({ root, seen, truncated }) => {
    if (!found.get(root)) return null;
    const names = [...seen].filter(u => found.get(u)).sort();
    const records = names.flatMap(u => found.get(u)?.record ?? []);
    return nodeOf(names, records, truncated);
  });
}

/** Most URNs `identities` reads in one call, all groups together. Past this the groups are cut, and say so. */
export const MAX_GROUPED = 4000;

/**
 * The agent ranking groups many seeds by visible `same_as` edges, both ways,
 * as groups that partition every URN reached. One query per step of the walk
 * whatever the number of URNs (the frontier goes in as one JSON array), so a
 * reader that groups hundreds of agents stays a handful of queries. A group
 * may be larger than `MAX_IDENTITY` here; the walk as a whole stops at
 * `MAX_GROUPED` URNs or `MAX_IDENTITY` steps, and says so.
 */
export async function identities(
  db: D1Database, orgid: string, urns: readonly string[], reader: Reader,
): Promise<{ groups: string[][]; truncated: boolean }> {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r)! !== r) r = parent.get(r)!;
    for (let c = x; c !== r; ) {
      const n = parent.get(c)!;
      parent.set(c, r);
      c = n;
    }
    return r;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra < rb ? rb : ra, ra < rb ? ra : rb);
  };
  const hidden = await hiddenAmong(db, orgid, urns, reader);
  const visible = [...new Set(urns)].filter(u => !hidden.has(u));
  let frontier = visible.slice(0, MAX_GROUPED);
  for (const u of frontier) parent.set(u, u);
  let truncated = visible.length > MAX_GROUPED;
  const step = MAX_GROUPED + 1;
  for (let level = 0; frontier.length && level < MAX_IDENTITY; level++) {
    const { results } = await db
      .prepare(
        `SELECT l.from_urn AS a, l.to_urn AS b FROM json_each(?2) u
           CROSS JOIN links l ON l.orgid = ?1 AND l.from_urn = u.value AND l.rel = 'same_as'
           WHERE ${visibleEnd("u.value")} AND ${visibleEnd("l.to_urn")}
         UNION SELECT l.from_urn AS a, l.to_urn AS b FROM json_each(?2) u
           CROSS JOIN links l ON l.orgid = ?1 AND l.to_urn = u.value AND l.rel = 'same_as'
           WHERE ${visibleEnd("u.value")} AND ${visibleEnd("l.from_urn")}
         ORDER BY 1, 2 LIMIT ?3`,
      )
      .bind(orgid, JSON.stringify(frontier), step, ...readableArgs(reader))
      .all<{ a: string; b: string }>();
    if (results.length >= step) truncated = true;
    const next: string[] = [];
    for (const r of results.slice(0, MAX_GROUPED)) {
      for (const u of [r.a, r.b]) {
        if (parent.has(u)) continue;
        if (parent.size >= MAX_GROUPED) {
          truncated = true;
          continue;
        }
        parent.set(u, u);
        next.push(u);
      }
      if (parent.has(r.a) && parent.has(r.b)) union(r.a, r.b);
    }
    frontier = next;
    if (level === MAX_IDENTITY - 1 && frontier.length) truncated = true;
  }
  const byRoot = new Map<string, string[]>();
  for (const u of parent.keys()) {
    const r = find(u);
    const g = byRoot.get(r);
    if (g) g.push(u);
    else byRoot.set(r, [u]);
  }
  return { groups: [...byRoot.values()].map((g) => g.sort()), truncated };
}

interface CardRow {
  urn: string;
  app: string;
  card: string;
  audience: string | null;
  event_time: number;
}

function parseCard(raw: string): ObjectCard | null {
  try {
    const card = ObjectCard.safeParse(JSON.parse(raw));
    return card.success ? card.data : null;
  } catch {
    return null;
  }
}

/** The live records among `urns` the reader may read, sorted by URN. The URNs go in as one JSON array, so any number stays one parameter. */
export async function liveRecords(db: D1Database, orgid: string, urns: readonly string[], reader: Reader): Promise<NodeRecord[]> {
  if (!urns.length) return [];
  const { results } = await db
    .prepare(`SELECT urn, app, card, audience, event_time FROM objects WHERE orgid = ? AND deleted = 0 AND card IS NOT NULL AND urn IN (SELECT value FROM json_each(?)) ORDER BY urn`)
    .bind(orgid, JSON.stringify(urns))
    .all<CardRow>();
  const out: NodeRecord[] = [];
  for (const r of results) {
    if (!mayRead(reader, r)) continue;
    const card = parseCard(r.card);
    if (card) out.push({ urn: r.urn, app: r.app, kind: parseUrn(r.urn)?.kind ?? "", card, time: new Date(r.event_time).toISOString() });
  }
  return out;
}

function nodeOf(urns: string[], records: NodeRecord[], truncated: boolean): GraphNode {
  const id = canonical(urns);
  const named = records.find((r) => r.urn === id) ?? [...records].sort((a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : 0))[0];
  return { id, urns, ...(named ? { card: named.card } : {}), records, ...(truncated ? { truncated: true as const } : {}) };
}

/**
 * The node `urn` belongs to, as the reader may see it: its identity and live
 * records, without the records they may not read. Null when `urn` is one.
 */
export async function readNode(db: D1Database, orgid: string, urn: string, reader: Reader): Promise<GraphNode | null> {
  return (await readNodes(db, orgid, [urn], reader))[0] ?? null;
}

/**
 * The node with its recent events and the open claims about it. Null when no
 * record of the node has a live card and no event names it (the org knows
 * nothing about it), or when the reader may not read `urn`.
 */
export async function readNodeView(db: D1Database, orgid: string, urn: string, reader: Reader): Promise<NodeView | null> {
  const node = await readNode(db, orgid, urn, reader);
  if (!node) return null;
  const names = JSON.stringify(node.urns);
  // An event after the first k on its own subject cannot be in the top k
  // for the component. The publisher assigns subject_seq in arrival order.
  // Seek the existing (org, subject, subject_seq) index once per name, remove
  // restricted event types before the limit, then merge by global sequence.
  // At most 32 * 11 row ids participate in the merge. Only summaries leave SQL.
  const pick = `SELECT e.id, e.type, e.source, e.subject,
              json_extract(e.envelope, '$.time') AS time,
              json_extract(e.envelope, '$.actortype') AS actortype,
              substr(json_extract(e.envelope, '$.traceparent'), 4, 32) AS traceId`;
  const recentQuery = node.urns.length === 1
    ? db.prepare(`${pick} FROM events e WHERE orgid = ? AND subject = ?${RESTRICTED_SQL}
        ORDER BY subject_seq DESC, seq DESC LIMIT ?`).bind(orgid, urn, ...RESTRICTED_ARGS, MAX_RECENT + 1)
    : db.prepare(`${pick}
        FROM json_each(?2) AS u
        CROSS JOIN json_each((
          SELECT json_group_array(seq) FROM (
            SELECT seq FROM events
            WHERE orgid = ?1 AND subject = u.value${RESTRICTED_SQL}
            ORDER BY subject_seq DESC, seq DESC LIMIT ${MAX_RECENT + 1}
          )
        )) AS recent
        CROSS JOIN events e ON e.orgid = ?1 AND e.seq = recent.value
        ORDER BY e.seq DESC LIMIT ?`)
        .bind(orgid, names, ...RESTRICTED_ARGS, MAX_RECENT + 1);
  const recentRows = await recentQuery.all<Record<string, unknown>>();
  const recent: ActivityItem[] = [];
  let truncated = node.truncated || recentRows.results.length > MAX_RECENT;
  for (const r of recentRows.results.slice(0, MAX_RECENT)) {
    const item = ActivityItem.safeParse({ ...r, traceId: r.traceId ?? null });
    if (item.success) recent.push(item.data);
    else truncated = true;
  }
  if (!node.records.length && !recent.length) return null;

  const claimRows = await db
    .prepare(
      `SELECT DISTINCT o.urn, o.card, o.event_time FROM json_each(?2) AS u
       CROSS JOIN links l ON l.orgid = ?1 AND l.to_urn = u.value AND l.rel = 'about'
       CROSS JOIN objects o ON o.orgid = l.orgid AND o.urn = l.from_urn
       WHERE o.deleted = 0 AND o.is_kind = 'claim' AND json_extract(o.card, '$.state') = 'open'
         AND ${READABLE_SQL}
       ORDER BY o.event_time DESC, o.urn LIMIT ?`,
    )
    .bind(orgid, names, ...readableArgs(reader), MAX_CLAIMS + 1)
    .all<{ urn: string; card: string; event_time: number }>();
  const claims: NodeView["claims"] = [];
  if (claimRows.results.length > MAX_CLAIMS) truncated = true;
  for (const r of claimRows.results.slice(0, MAX_CLAIMS)) {
    // Claims the reader may not read are left out in the query, so they do not use up the page.
    const card = parseCard(r.card);
    if (card) claims.push({ urn: r.urn, card, time: new Date(r.event_time).toISOString() });
    else truncated = true;
  }
  return { urn, ...node, recent, claims, ...(truncated ? { truncated: true as const } : {}) };
}

/**
 * The nodes within `depth` links of `urn`, either direction, `same_as`
 * collapsed into nodes. Breadth first, so a cut keeps the nearest. Edges are
 * between node ids, deduplicated; an edge to a node the cut left out is left
 * out with it, and so is an edge to a record the reader may not read. Null when
 * the reader may not read `urn` itself.
 */
export async function readNeighbours(db: D1Database, orgid: string, urn: string, depth: number, maxNodes: number, reader: Reader): Promise<Neighbourhood | null> {
  const d = Math.max(1, Math.min(MAX_DEPTH, Math.floor(depth)));
  const cap = Math.max(1, Math.min(MAX_NODES, Math.floor(maxNodes)));
  const byUrn = new Map<string, string>(); // urn -> node id
  const nodes = new Map<string, GraphNode & { depth: number }>();
  const edges = new Map<string, Edge>();
  let truncated = false;

  const omitted = new Set<string>();
  async function admit(names: string[], at: number) {
    let pos = 0;
    while (pos < names.length) {
      const room = Math.min(PAGE_NAMES, cap - nodes.size);
      const seeds: string[] = [];
      while (pos < names.length && (!room || seeds.length < room)) {
        const u = names[pos++]!;
        if (byUrn.has(u) || omitted.has(u)) continue;
        if (!room) { truncated = true; return; }
        seeds.push(u);
      }
      const batch = await readNodes(db, orgid, seeds, reader);
      for (const [i, u] of seeds.entries()) {
        if (byUrn.has(u)) continue; // a previous seed resolved this same identity
        const node = batch[i];
        if (!node) { omitted.add(u); continue; }
        if (node.truncated) truncated = true;
        if (node.urns.some(v => byUrn.has(v))) {
          // Two different witnesses of an oversized or changing identity
          // overlap. Never give a published name two contradictory owners.
          omitted.add(u);
          truncated = true;
          continue;
        }
        for (const v of node.urns) byUrn.set(v, node.id);
        nodes.set(node.id, { ...node, depth: at });
      }
    }
  }

  await admit([urn], 0);
  const root = byUrn.get(urn);
  if (!root) return null;
  let frontier = [root];
  for (let level = 1; level <= d && frontier.length; level++) {
    // The frontier goes in as one JSON array: a wide frontier bound URN by URN
    // passes D1's 100 parameters a query.
    const urns = JSON.stringify(frontier.flatMap((id) => nodes.get(id)!.urns));
    const { results } = await db
      .prepare(SELECT_EDGES)
      .bind(orgid, urns, ROWS_PER_STEP + 1, ...readableArgs(reader))
      .all<{ from_urn: string; rel: string; to_urn: string }>();
    if (results.length > ROWS_PER_STEP) truncated = true;
    const rows = results.slice(0, ROWS_PER_STEP);
    const next = new Set<string>();
    await admit([...new Set(rows.flatMap(r => [r.from_urn, r.to_urn]))], level);
    for (const r of rows) {
      const from = byUrn.get(r.from_urn);
      const to = byUrn.get(r.to_urn);
      if (!from || !to || from === to) continue;
      edges.set(`${from} ${r.rel} ${to}`, { from, rel: r.rel, to });
      for (const id of [from, to]) if (nodes.get(id)!.depth === level) next.add(id);
    }
    frontier = [...next];
  }
  return {
    root,
    nodes: [...nodes.values()].sort((a, b) => a.depth - b.depth || (a.id < b.id ? -1 : 1)),
    edges: [...edges.values()].sort((a, b) => (a.from + a.rel + a.to < b.from + b.rel + b.to ? -1 : 1)),
    truncated,
  };
}

/**
 * Live records in the org by universal kind (`is`), owning app and words in
 * the title, newest first, collapsed into nodes. Matching is on the card's
 * title only, case-insensitive, every word required.
 */
export async function searchNodes(
  db: D1Database,
  orgid: string,
  q: { is?: string; app?: string; text?: string; limit: number },
  reader: Reader,
): Promise<GraphNode[]> {
  const where = ["orgid = ?", "deleted = 0", "card IS NOT NULL"];
  const params: (string | number)[] = [orgid];
  if (q.is) {
    where.push("is_kind = ?");
    params.push(q.is);
  }
  if (q.app) {
    where.push("app = ?");
    params.push(q.app);
  }
  for (const word of (q.text ?? "").toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8)) {
    where.push("lower(json_extract(card, '$.title')) LIKE ? ESCAPE '\\'");
    params.push(`%${word.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`);
  }
  // Records the reader may not read are left out here, so they use none of the scan below.
  where.push(READABLE_SQL);
  params.push(...readableArgs(reader));
  // Several records may collapse into one node, so read in pages until the
  // limit is met or the matches run out. A node holds at most MAX_IDENTITY
  // URNs, which bounds how far that can take.
  const page = Math.max(q.limit * 3, 30);
  const scanCap = q.limit * MAX_IDENTITY + page;
  const out: GraphNode[] = [];
  const seen = new Set<string>();
  for (let offset = 0; out.length < q.limit && offset < scanCap; offset += page) {
    const { results } = await db
      .prepare(`SELECT urn FROM objects o WHERE ${where.join(" AND ")} ORDER BY event_time DESC, urn LIMIT ? OFFSET ?`)
      .bind(...params, page, offset)
      .all<{ urn: string }>();
    for (let at = 0; at < results.length && out.length < q.limit;) {
      const width = Math.min(PAGE_NAMES, q.limit - out.length);
      const seeds: string[] = [];
      while (at < results.length && seeds.length < width) {
        const root = results[at++]!.urn;
        if (!seen.has(root)) seeds.push(root);
      }
      const batch = await readNodes(db, orgid, seeds, reader);
      for (const node of batch) {
        if (!node || node.urns.some(u => seen.has(u))) continue;
        for (const u of node.urns) seen.add(u);
        out.push(node);
      }
    }
    if (results.length < page) break;
  }
  return out;
}
