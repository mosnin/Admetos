import {
  CONNECTIONS_EVENT_TYPES,
  SLACK_CHANNEL_CAP,
  SLACK_TOOLKIT,
  SlackChannelId,
  connectionsUrn,
  mayUse,
  type ConnectionPrincipal,
  type ExecuteErrorCode,
  type SlackChannelsChanged,
  type SlackKnowledgeLinkView,
} from "@admetos/contracts";
import { createLogger, errorFields } from "@admetos/sdk/trace";
import { Refused, executeTool, type Core, type Viewer } from "./service.js";
import { getConnection, listConnections, newId, type Connection } from "./store.js";
import { eventStatement, type EventGuard } from "./outbox.js";

const log = createLogger("connections");

/**
 * The channels a person chose to make Slack knowledge (ADR 0069). Only the
 * owner of an active Slack link of their own sees or changes the choice;
 * anyone else, an admin included, is answered `not_found`. Nothing is chosen
 * by default. Which channels the owner can read is asked of Slack with the
 * owner's own link, through `executeTool` like any other call, so it leaves a
 * receipt; the messaging service's bot is never asked (decision 3).
 */

/** The provider tool that lists the conversations a Slack user is in. Run with the owner's link, never the bot's token. */
export const SLACK_LIST_TOOL = "SLACK_LIST_ALL_CHANNELS";
/** Channels asked of Slack per page, and so the most one page answers. */
export const SLACK_PAGE_SIZE = 200;
/** Pages read to check a choice: 2,000 channels. A channel not found in them is not readable, as far as we can show. */
export const SLACK_WALK_PAGES = 10;
/** How often the cron asks Slack again which chosen channels the owner can still read. */
export const SLACK_RECHECK_MS = 6 * 3600 * 1000;
const NAME_MAX = 80;
const Cursor = /^[A-Za-z0-9+/=_:-]{1,512}$/;

export interface SlackChannel {
  id: string;
  name: string;
  private: boolean;
}

export interface SlackChoice {
  /** Chosen channel ids, oldest choice first. */
  selected: string[];
  /** The chosen channels the owner can read, as Slack last answered. */
  readable: string[];
  /** Send it back to change the choice; a choice made on an older one is refused. */
  revision: number;
}

export interface SlackChannelsPage extends SlackChoice {
  /** Channels the owner can read on this page, with whether each is chosen. Names are for the owner's screen only. */
  channels: (SlackChannel & { selected: boolean })[];
  /** Opaque; null on the last page. */
  next: string | null;
}

/** The owner's own active Slack link, or not_found for anyone and anything else. */
async function ownSlackLink(core: Core, orgId: string, v: Viewer, id: string): Promise<Connection> {
  const c = await getConnection(core.db, orgId, id);
  if (!c || c.toolkit !== SLACK_TOOLKIT || c.owner.kind !== "person" || c.owner.id !== v.id || c.status !== "active") throw new Refused(404, "not_found", "no such connection");
  return c;
}

async function choiceOf(db: D1Database, id: string): Promise<SlackChoice> {
  const row = await db.prepare("SELECT choice_revision FROM connections WHERE id = ?").bind(id).first<{ choice_revision: number }>();
  const { results } = await db
    .prepare("SELECT channel_id, readable FROM slack_channels WHERE connection_id = ? ORDER BY chosen_at, channel_id LIMIT ?")
    .bind(id, SLACK_CHANNEL_CAP)
    .all<{ channel_id: string; readable: number }>();
  return { selected: results.map((r) => r.channel_id), readable: results.filter((r) => r.readable === 1).map((r) => r.channel_id), revision: row?.choice_revision ?? 0 };
}

/** One page of Slack's answer, read defensively: only well-formed ids, never archived channels, bounded. */
export function parseChannelPage(data: unknown): { channels: (SlackChannel & { readable: boolean })[]; next: string | null } | undefined {
  const obj = (x: unknown) => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : undefined);
  const root = obj(data);
  const body = [root, obj(root?.data), obj(root?.response_data)].find((b) => Array.isArray(b?.channels));
  if (!body) return undefined;
  const channels: (SlackChannel & { readable: boolean })[] = [];
  for (const raw of (body.channels as unknown[]).slice(0, SLACK_PAGE_SIZE)) {
    const ch = obj(raw);
    const id = SlackChannelId.safeParse(ch?.id);
    if (!ch || !id.success || ch.is_archived === true) continue;
    const name = typeof ch.name === "string" && ch.name ? ch.name.slice(0, NAME_MAX) : id.data;
    // Readable means the owner is in it: leaving a channel in Slack ends access here too (decision 2).
    channels.push({ id: id.data, name, private: ch.is_private === true, readable: ch.is_member === true });
  }
  const cursor = obj(body.response_metadata)?.next_cursor;
  return { channels, next: typeof cursor === "string" && Cursor.test(cursor) ? cursor : null };
}

type PageAnswer = { ok: true; channels: (SlackChannel & { readable: boolean })[]; next: string | null } | { ok: false; code: ExecuteErrorCode | "unreadable_answer" };

/** One page of the conversations the owner is in, asked with the owner's own link. */
async function askSlack(core: Core, c: Connection, cursor: string | undefined): Promise<PageAnswer> {
  const owner = c.owner.kind === "person" ? c.owner.id : "";
  const r = await executeTool(
    core,
    { orgId: c.orgId, app: "connections", principal: { kind: "person", id: owner }, catalogOnly: false },
    { tool: SLACK_LIST_TOOL, connection: c.id, arguments: { limit: SLACK_PAGE_SIZE, exclude_archived: true, types: "public_channel,private_channel", ...(cursor ? { cursor } : {}) } },
  );
  if (!r.ok) return { ok: false, code: r.error?.code ?? "provider_error" };
  const page = parseChannelPage(r.data);
  return page ? { ok: true, ...page } : { ok: false, code: "unreadable_answer" };
}

/**
 * Walk the owner's channels until every wanted one is found or the walk runs
 * out. `complete`: Slack's whole answer was read, so a wanted channel not
 * found is not readable. `gone`: Slack says the link no longer works.
 */
async function walkReadable(core: Core, c: Connection, wanted: ReadonlySet<string>): Promise<{ found: Set<string>; complete: boolean; gone: boolean; failed?: string }> {
  const found = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < SLACK_WALK_PAGES; page++) {
    const a = await askSlack(core, c, cursor);
    if (!a.ok) return a.code === "not_connected" ? { found, complete: true, gone: true } : { found, complete: false, gone: false, failed: a.code };
    for (const ch of a.channels) if (ch.readable && wanted.has(ch.id)) found.add(ch.id);
    if (found.size === wanted.size) return { found, complete: true, gone: false };
    if (!a.next) return { found, complete: true, gone: false };
    cursor = a.next;
  }
  return { found, complete: false, gone: false };
}

/** The channels the owner can read, a page at a time, with their choice. */
export async function slackChannels(core: Core, orgId: string, v: Viewer, id: string, cursor?: string): Promise<SlackChannelsPage> {
  const c = await ownSlackLink(core, orgId, v, id);
  if (cursor !== undefined && !Cursor.test(cursor)) throw new Refused(400, "invalid_request", "cursor is not one this service answered");
  const a = await askSlack(core, c, cursor);
  if (!a.ok) throw new Refused(503, "provider_unavailable", "Slack did not list the channels; try again");
  const choice = await choiceOf(core.db, c.id);
  const chosen = new Set(choice.selected);
  return { ...choice, channels: a.channels.filter((ch) => ch.readable).map(({ readable: _r, ...ch }) => ({ ...ch, selected: chosen.has(ch.id) })), next: a.next };
}

/** The choice alone, without asking Slack. */
export async function slackChoice(core: Core, orgId: string, v: Viewer, id: string): Promise<SlackChoice> {
  const c = await ownSlackLink(core, orgId, v, id);
  return choiceOf(core.db, c.id);
}

/**
 * Write a choice under the revision it was made on, in one batch. The first
 * statement moves the revision only if it is still `revision` and the link is
 * still the owner's active Slack link, and marks the batch as its writer;
 * every later statement runs only for that writer, so a stale or refused
 * write changes nothing and publishes nothing.
 */
async function writeChoice(
  core: Core,
  c: Connection,
  revision: number,
  rows: { id: string; readable: boolean }[],
  event: { reason: SlackChannelsChanged["reason"]; actor: { type: "user" | "system"; id: string } },
): Promise<boolean> {
  const { db } = core;
  const now = core.now();
  const writer = newId("evt");
  const owner = c.owner.kind === "person" ? c.owner.id : "";
  const guard: EventGuard = { sql: "EXISTS (SELECT 1 FROM connections WHERE id = ? AND choice_writer = ?)", binds: [c.id, writer] };
  const data: SlackChannelsChanged = {
    toolkit: SLACK_TOOLKIT,
    owner: c.owner,
    revision: revision + 1,
    selected: rows.map((r) => r.id),
    readable: rows.filter((r) => r.readable).map((r) => r.id),
    reason: event.reason,
  };
  const results = await db.batch([
    db
      .prepare(
        "UPDATE connections SET choice_revision = choice_revision + 1, choice_writer = ?, choice_checked_at = ?, updated_at = ? WHERE id = ? AND choice_revision = ? AND status = 'active' AND toolkit = ? AND owner_kind = 'person' AND owner_id = ?",
      )
      .bind(writer, now, now, c.id, revision, SLACK_TOOLKIT, owner),
    db.prepare(`DELETE FROM slack_channels WHERE connection_id = ? AND ${guard.sql}`).bind(c.id, ...guard.binds),
    db
      .prepare(
        `INSERT INTO slack_channels (connection_id, org_id, channel_id, readable, chosen_at) SELECT ?, ?, json_extract(value, '$[0]'), json_extract(value, '$[1]'), ? + key FROM json_each(?) WHERE ${guard.sql}`,
      )
      .bind(c.id, c.orgId, now, JSON.stringify(rows.map((r) => [r.id, r.readable ? 1 : 0])), ...guard.binds),
    eventStatement(db, { orgId: c.orgId, type: CONNECTIONS_EVENT_TYPES.channelsChanged, subject: connectionsUrn("connection", c.id), data, actor: event.actor }, now, undefined, guard),
  ]);
  return ((results[0] as D1Result | undefined)?.meta.changes ?? 0) > 0;
}

/**
 * The owner chooses which channels become knowledge. Every channel must be
 * one Slack says the owner can read now; more than `SLACK_CHANNEL_CAP`, a
 * malformed id, a stale revision or a link that is not theirs is refused, and
 * nothing is written. An empty choice chooses nothing.
 */
export async function chooseSlackChannels(core: Core, orgId: string, v: Viewer, id: string, req: { channels: string[]; revision: number }): Promise<SlackChoice> {
  const c = await ownSlackLink(core, orgId, v, id);
  const channels = [...new Set(req.channels)];
  if (channels.length > SLACK_CHANNEL_CAP) throw new Refused(400, "too_many_channels", `at most ${SLACK_CHANNEL_CAP} channels`);
  if (!channels.every((ch) => SlackChannelId.safeParse(ch).success)) throw new Refused(400, "invalid_request", "a channel id is malformed");
  const current = await choiceOf(core.db, c.id);
  if (current.revision !== req.revision) throw new Refused(409, "stale_revision", "the choice changed since it was read");
  if (channels.length) {
    const walk = await walkReadable(core, c, new Set(channels));
    if (walk.failed) throw new Refused(503, "provider_unavailable", "Slack did not answer; try again");
    const unreadable = channels.filter((ch) => !walk.found.has(ch));
    if (unreadable.length) throw new Refused(400, "not_readable", `${unreadable.length} of these channels cannot be read with this link`);
  }
  const same = channels.length === current.selected.length && channels.every((ch, i) => ch === current.selected[i]) && current.readable.length === current.selected.length;
  if (same) return current;
  const wrote = await writeChoice(core, c, req.revision, channels.map((ch) => ({ id: ch, readable: true })), { reason: "selected", actor: { type: "user", id: v.id } });
  if (!wrote) {
    // Lost to a concurrent change, or the link stopped being the owner's active link meanwhile.
    await ownSlackLink(core, orgId, v, id);
    throw new Refused(409, "stale_revision", "the choice changed since it was read");
  }
  log.info("slack channels chosen", { orgId, connection: c.id, channels: channels.length });
  return choiceOf(core.db, c.id);
}

/**
 * Ask Slack again, with each owner's link, which chosen channels they can
 * still read: a few links a run, the longest unchecked first. A channel the
 * owner left becomes not readable (and `channels_changed` tells consumers to
 * forget it); one they rejoined becomes readable again. A walk Slack cut short
 * changes only what it found; one that failed changes nothing and waits.
 */
export async function recheckSlackChoices(core: Core, limit = 5): Promise<number> {
  const { db } = core;
  const now = core.now();
  const { results } = await db
    .prepare(
      `SELECT id, org_id FROM connections WHERE toolkit = ? AND status = 'active' AND owner_kind = 'person' AND (choice_checked_at IS NULL OR choice_checked_at < ?)
       AND EXISTS (SELECT 1 FROM slack_channels WHERE connection_id = connections.id) ORDER BY choice_checked_at IS NOT NULL, choice_checked_at LIMIT ?`,
    )
    .bind(SLACK_TOOLKIT, now - SLACK_RECHECK_MS, limit)
    .all<{ id: string; org_id: string }>();
  let changed = 0;
  for (const r of results) {
    try {
      const c = await getConnection(db, r.org_id, r.id);
      if (!c) continue;
      const choice = await choiceOf(db, c.id);
      const walk = await walkReadable(core, c, new Set(choice.selected));
      const was = new Set(choice.readable);
      const readable = (ch: string) => walk.found.has(ch) || (!walk.complete && was.has(ch));
      const moved = !walk.failed && choice.selected.some((ch) => readable(ch) !== was.has(ch));
      if (moved && (await writeChoice(core, c, choice.revision, choice.selected.map((ch) => ({ id: ch, readable: readable(ch) })), { reason: "readability", actor: { type: "system", id: "connections" } }))) {
        changed++;
        log.info("slack channels rechecked", { orgId: c.orgId, connection: c.id, readable: choice.selected.filter(readable).length, chosen: choice.selected.length });
      } else {
        await db.prepare("UPDATE connections SET choice_checked_at = ? WHERE id = ?").bind(now, c.id).run();
      }
    } catch (err) {
      log.warn("rechecking slack channels failed", { connection: r.id, ...errorFields(err) });
    }
  }
  return changed;
}

/**
 * A product's view of the Slack links it may use for this principal, each
 * with its choice, in the shape the ADR 0069 functions take. Only active
 * links owned by a person; an org's Slack connection is never knowledge.
 */
export async function slackLinks(core: Core, orgId: string, p: ConnectionPrincipal): Promise<SlackKnowledgeLinkView[]> {
  const links = (await listConnections(core.db, orgId, SLACK_TOOLKIT)).filter((c) => c.owner.kind === "person" && c.status === "active" && mayUse(c, p));
  const out: SlackKnowledgeLinkView[] = [];
  for (const c of links.slice(0, 50)) out.push({ id: c.id, toolkit: SLACK_TOOLKIT, owner: c.owner, status: c.status, grants: [...c.grants], ...(await choiceOf(core.db, c.id)) });
  return out;
}
