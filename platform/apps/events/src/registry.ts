import type { Context, Hono } from "hono";
import {
  AGENT_HOLD_TYPES,
  AgentHold,
  AgentHoldRequest,
  ObjectCard,
  ObjectUrn,
  accountsUrn,
  agentHoldNoticeId,
  buildRegistry,
  matchesFilter,
  type AgentHeldData,
  type AgentReleasedData,
  type RegistryLink,
  type RegistryRecord,
  type Scope,
} from "@admetos/contracts";
import { createLogger, errorFields } from "@admetos/sdk/trace";
import { announce } from "./failures.js";
import type { BusClaims, QueueMessage } from "./app.js";
import { READABLE_SQL, hiddenAmong, mayRead, readableArgs, readerOf, type Reader } from "./audience.js";

const log = createLogger("events");

/**
 * The agent registry (ADR 0055): one view of every agent recorded in the
 * workspace's shared graph, from every source, and the holds Admetos puts on
 * them. A read over `objects` and `links` (the graph the bus already keeps
 * from accepted events) plus one table of holds; nothing here asks a product.
 *
 *   GET    /v1/agents                (events:read)  the registry, grouped by identity
 *   POST   /v1/agents/holds          (events:read)  put a hold on one record: an org admin, or the agent's owner
 *   DELETE /v1/agents/holds?urn=...  (events:read)  release a pause; a stop is never released
 *
 * The registry is read as the graph is: a record whose card names an
 * audience is listed only for a reader in it (or its own app), and an
 * identity link to such a record is left out, so neither its card nor its URN
 * reaches anyone else.
 *
 * A hold is announced as a bus notice (`AGENT_HOLD_TYPES`) through the
 * outbox, with an id derived from the record and the hold's seq, so a retried
 * request publishes once and a source applies each change once.
 */

/** Most agent records the registry reads per org. A workspace past this is listed in part and says so. */
export const MAX_REGISTRY_RECORDS = 2000;

type Env = { Variables: { claims: BusClaims } };

interface RegistryDeps {
  db: D1Database;
  queue: Queue<QueueMessage>;
  clock: () => number;
  requires: (...scopes: Scope[]) => (c: Context<Env>, next: () => Promise<void>) => Promise<Response | undefined>;
  readJson: (c: Context<Env>) => Promise<unknown>;
}

type ObjectRow = { urn: string; app: string; card: string; event_time: number };
type CardRow = { card: string; app: string; audience: string | null };
type HoldRow = { urn: string; kind: string; reason: string; by_sub: string; at: number; seq: number; released_at: number | null };

function holdFrom(r: HoldRow): AgentHold | null {
  const h = AgentHold.safeParse({ urn: r.urn, kind: r.kind, reason: r.reason, by: r.by_sub, at: new Date(r.at).toISOString(), seq: r.seq });
  return h.success ? h.data : null;
}

/** The org's agent records `reader` may read, their `same_as` statements, live holds and the apps that honour holds. */
export async function readRegistryInput(db: D1Database, orgid: string, reader: Reader) {
  const { results: rows } = await db
    .prepare(`SELECT o.urn, o.app, o.card, o.event_time FROM objects o WHERE o.orgid = ? AND o.is_kind = 'agent' AND o.deleted = 0 AND ${READABLE_SQL} ORDER BY o.urn LIMIT ?`)
    .bind(orgid, ...readableArgs(reader), MAX_REGISTRY_RECORDS + 1)
    .all<ObjectRow>();
  const truncated = rows.length > MAX_REGISTRY_RECORDS;
  const records: RegistryRecord[] = [];
  for (const r of rows.slice(0, MAX_REGISTRY_RECORDS)) {
    const card = ObjectCard.safeParse(JSON.parse(r.card));
    if (card.success && card.data.is === "agent") records.push({ urn: r.urn, app: r.app, card: card.data, time: r.event_time });
  }
  const { results: linkRows } = await db
    .prepare(
      `SELECT l.from_urn, l.to_urn FROM links l
       JOIN objects o ON o.orgid = l.orgid AND o.urn = l.from_urn AND o.is_kind = 'agent' AND o.deleted = 0
       WHERE l.orgid = ? AND l.rel = 'same_as' AND ${READABLE_SQL}`,
    )
    .bind(orgid, ...readableArgs(reader))
    .all<{ from_urn: string; to_urn: string }>();
  // A statement that a readable record is the same as a hidden one would name the hidden one.
  const hidden = await hiddenAmong(db, orgid, [...new Set(linkRows.map((l) => l.to_urn))], reader);
  const links: RegistryLink[] = linkRows.filter((l) => !hidden.has(l.to_urn)).map((l) => ({ from: l.from_urn, to: l.to_urn }));
  const { results: holdRows } = await db
    .prepare("SELECT urn, kind, reason, by_sub, at, seq, released_at FROM agent_holds WHERE orgid = ? AND released_at IS NULL")
    .bind(orgid)
    .all<HoldRow>();
  const holds = holdRows.map(holdFrom).filter((h): h is AgentHold => h !== null);
  const { results: subs } = await db
    .prepare("SELECT DISTINCT app, filter FROM subscriptions WHERE orgid = ? AND disabled_at IS NULL")
    .bind(orgid)
    .all<{ app: string; filter: string }>();
  const honouring = new Set(subs.filter((s) => matchesFilter(s.filter, AGENT_HOLD_TYPES.held) && matchesFilter(s.filter, AGENT_HOLD_TYPES.released)).map((s) => s.app));
  return { records, links, holds, honouring, truncated };
}

export function registryRoutes(app: Hono<Env>, deps: RegistryDeps): void {
  const { db, clock, requires } = deps;

  app.get("/v1/agents", requires("events:read"), async (c) => {
    const orgid = c.get("claims").org.id;
    const input = await readRegistryInput(db, orgid, readerOf(c.get("claims")));
    const agents = buildRegistry({ ...input, now: clock() });
    return c.json({ agents, truncated: input.truncated });
  });

  /**
   * An org admin, who governs every agent in the workspace, or the person a card names as its owner. Anyone else is
   * refused, and told the record is not there when its audience leaves them out.
   */
  const mayHold = async (c: Context<Env>, urn: string): Promise<{ ok: true } | { ok: false; res: Response }> => {
    const claims = c.get("claims");
    const row = await db
      .prepare("SELECT card, app, audience FROM objects WHERE orgid = ? AND urn = ? AND is_kind = 'agent' AND deleted = 0")
      .bind(claims.org.id, urn)
      .first<CardRow>();
    if (!row) return { ok: false, res: c.json({ error: "no such agent" }, 404) };
    if (claims.org.role === "owner" || claims.org.role === "admin") return { ok: true };
    if (!mayRead(readerOf(claims), row)) return { ok: false, res: c.json({ error: "no such agent" }, 404) };
    const card = ObjectCard.safeParse(JSON.parse(row.card));
    const owner = card.success && card.data.is === "agent" ? card.data.owner?.urn : undefined;
    if (owner && owner === accountsUrn("person", claims.sub)) return { ok: true };
    return { ok: false, res: c.json({ error: "only an org admin or the agent's owner may hold it" }, 403) };
  };

  app.post("/v1/agents/holds", requires("events:read"), async (c) => {
    const claims = c.get("claims");
    if (claims.org.role === "app" || claims.org.role === "agent") return c.json({ error: "a person puts a hold on" }, 403);
    const body = AgentHoldRequest.safeParse(await deps.readJson(c));
    if (!body.success) return c.json({ error: "body must be {urn, kind, reason}", issues: body.error.issues }, 400);
    const allowed = await mayHold(c, body.data.urn);
    if (!allowed.ok) return allowed.res;
    const orgid = claims.org.id;
    const now = clock();
    const current = await db.prepare("SELECT urn, kind, reason, by_sub, at, seq, released_at FROM agent_holds WHERE orgid = ? AND urn = ?").bind(orgid, body.data.urn).first<HoldRow>();
    // A stop is final: holding again with the same or a weaker kind changes nothing and announces nothing.
    if (current && current.released_at === null && (current.kind === "stop" || current.kind === body.data.kind)) {
      // Announce it again under the same id: a no-op when it was stored, and the repair when a crash lost it.
      const held = holdFrom(current)!;
      await notice(c, orgid, AGENT_HOLD_TYPES.held, held.urn, held.seq, { hold: held }, now);
      return c.json({ hold: held, changed: false });
    }
    const seq = (current?.seq ?? 0) + 1;
    // Compare and set on the seq read above: two admins at once make one change, and the loser is told to read again.
    const write = current
      ? db
          .prepare("UPDATE agent_holds SET kind = ?, reason = ?, by_sub = ?, at = ?, seq = ?, released_at = NULL, released_by = NULL WHERE orgid = ? AND urn = ? AND seq = ?")
          .bind(body.data.kind, body.data.reason, claims.sub, now, seq, orgid, body.data.urn, current.seq)
      : db
          .prepare("INSERT INTO agent_holds (orgid, urn, kind, reason, by_sub, at, seq) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (orgid, urn) DO NOTHING")
          .bind(orgid, body.data.urn, body.data.kind, body.data.reason, claims.sub, now, seq);
    const r = await write.run();
    if (!r.meta.changes) return c.json({ error: "the hold changed meanwhile; read it again" }, 409);
    const hold: AgentHold = { ...body.data, by: claims.sub, at: new Date(now).toISOString(), seq };
    const data: AgentHeldData = { hold };
    await notice(c, orgid, AGENT_HOLD_TYPES.held, body.data.urn, seq, data as unknown as Record<string, unknown>, now);
    return c.json({ hold, changed: true }, 201);
  });

  app.delete("/v1/agents/holds", requires("events:read"), async (c) => {
    const claims = c.get("claims");
    if (claims.org.role === "app" || claims.org.role === "agent") return c.json({ error: "a person releases a hold" }, 403);
    const urn = ObjectUrn.safeParse(c.req.query("urn"));
    if (!urn.success) return c.json({ error: "urn must be an object urn" }, 400);
    const allowed = await mayHold(c, urn.data);
    if (!allowed.ok) return allowed.res;
    const orgid = claims.org.id;
    const row = await db
      .prepare("SELECT urn, kind, reason, by_sub, at, seq, released_at, released_by FROM agent_holds WHERE orgid = ? AND urn = ?")
      .bind(orgid, urn.data)
      .first<HoldRow & { released_by: string | null }>();
    if (!row) return c.json({ error: "no hold on that agent" }, 404);
    if (row.released_at !== null) {
      // Already released: announce it again under the same id, so a lost notice is repaired and a repeat is a no-op.
      const data: AgentReleasedData = { urn: urn.data, by: row.released_by ?? claims.sub, at: new Date(row.released_at).toISOString(), seq: row.seq };
      await notice(c, orgid, AGENT_HOLD_TYPES.released, urn.data, row.seq, data as unknown as Record<string, unknown>, row.released_at);
      return c.body(null, 204);
    }
    const current = row;
    if (current.kind === "stop") return c.json({ error: "a stop cannot be released" }, 409);
    const now = clock();
    const seq = current.seq + 1;
    const r = await db
      .prepare("UPDATE agent_holds SET seq = ?, released_at = ?, released_by = ? WHERE orgid = ? AND urn = ? AND seq = ? AND released_at IS NULL")
      .bind(seq, now, claims.sub, orgid, urn.data, current.seq)
      .run();
    if (!r.meta.changes) return c.json({ error: "the hold changed meanwhile; read it again" }, 409);
    const data: AgentReleasedData = { urn: urn.data, by: claims.sub, at: new Date(now).toISOString(), seq };
    await notice(c, orgid, AGENT_HOLD_TYPES.released, urn.data, seq, data as unknown as Record<string, unknown>, now);
    return c.body(null, 204);
  });

  async function notice(_c: Context<Env>, orgid: string, type: string, urn: string, seq: number, data: Record<string, unknown>, now: number) {
    try {
      await announce(db, deps.queue, { orgid, type, subject: urn, data, id: await agentHoldNoticeId(orgid, urn, seq) }, now);
    } catch (err) {
      // The hold is recorded and shows in the registry; the notice is what reaches the source. Say so loudly.
      log.error("agent hold notice not stored", { event: "events.agent_hold_unannounced", org: orgid, seq, ...errorFields(err) });
      throw err;
    }
  }
}
