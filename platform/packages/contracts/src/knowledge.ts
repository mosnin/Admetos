import * as z from "zod";
import { CONNECTION_GRANT_CAP, CONNECTIONS_EVENT_TYPES, ConnectionId, ConnectionOwner, ConnectionStatus, Grantee, connectionsUrn, mayUse, type ConnectionPrincipal, type UsableConnection } from "./connections.js";
import { Slug } from "./ids.js";

/**
 * Slack as knowledge (ADR 0069). Slack content becomes Admetos knowledge
 * (search, agent memory, Stored and the like) only through a person's own
 * Slack link in Connections, and only from the channels that person chose and
 * can still read. The messaging service's Slack bot (ADR 0063, 0066) is never
 * a source: it is for commands, notifications, unfurls and replies.
 *
 * Every ingester asks `slackKnowledgeRefusal` before it keeps anything, asks
 * `slackKnowledgeToForget` whenever a link or its channel choice changes, and
 * every reader asks `mayReadSlackKnowledge`. These three are the one rule.
 */

/** The Connections toolkit a Slack link is. */
export const SLACK_TOOLKIT = "slack";

/** How a piece of Slack content reached Admetos: through a person's link, or through the messaging service's bot. */
export type SlackSource = { via: "link"; connectionId: string } | { via: "bot" };

/** A Slack link in Connections, as the knowledge path sees it. */
export interface SlackKnowledgeLink extends UsableConnection {
  id: string;
  /** The Connections toolkit slug. Only `slack` is a Slack link. */
  toolkit: string;
  /** Channel ids (`C…`, `G…`) the link's owner chose to make knowledge. Empty: none. */
  selected: readonly string[];
  /** Channel ids the owner can read, as Slack last answered with the owner's own token. */
  readable: readonly string[];
}

export const SLACK_KNOWLEDGE_REFUSALS = ["bot", "no_link", "not_slack", "not_a_person", "inactive", "not_selected", "not_readable"] as const;
export type SlackKnowledgeRefusal = (typeof SLACK_KNOWLEDGE_REFUSALS)[number];

/**
 * Why content from `channel` may not be kept as knowledge, or undefined when
 * it may. Only an active Slack link owned by a person, the one the content
 * came through, with the channel both chosen by that person and readable by
 * them, lets it in. Content the bot saw is refused whatever else is true.
 */
export function slackKnowledgeRefusal(source: SlackSource, channel: string, link: SlackKnowledgeLink | undefined): SlackKnowledgeRefusal | undefined {
  if (source.via !== "link") return "bot";
  if (!link || link.id !== source.connectionId) return "no_link";
  if (link.toolkit !== SLACK_TOOLKIT) return "not_slack";
  if (link.owner.kind !== "person") return "not_a_person";
  if (link.status !== "active") return "inactive";
  if (!link.selected.includes(channel)) return "not_selected";
  if (!link.readable.includes(channel)) return "not_readable";
  return undefined;
}

/** A piece of Slack knowledge as stored: where it came from, by link and channel. */
export interface SlackKnowledgeItem {
  id: string;
  connectionId: string;
  channel: string;
}

function linkOf(item: SlackKnowledgeItem, links: readonly SlackKnowledgeLink[]): SlackKnowledgeLink | undefined {
  return links.find((l) => l.id === item.connectionId);
}

function kept(item: SlackKnowledgeItem, links: readonly SlackKnowledgeLink[]): SlackKnowledgeLink | undefined {
  const link = linkOf(item, links);
  return slackKnowledgeRefusal({ via: "link", connectionId: item.connectionId }, item.channel, link) === undefined ? link : undefined;
}

/**
 * The ids of stored items that must be deleted, given the links as they are
 * now: every item whose link is gone, revoked or failed, or whose channel was
 * deselected or can no longer be read by the link's owner.
 */
export function slackKnowledgeToForget(items: readonly SlackKnowledgeItem[], links: readonly SlackKnowledgeLink[]): string[] {
  return items.filter((i) => !kept(i, links)).map((i) => i.id);
}

/**
 * Whether a principal may read a stored item: only while the item would
 * still be kept, and only through the link's own grants (`mayUse`). The owner
 * reads it; an agent or product reads it only where the owner granted the link
 * to it, a product only on the owner's behalf. No other member reads it.
 */
export function mayReadSlackKnowledge(item: SlackKnowledgeItem, links: readonly SlackKnowledgeLink[], reader: ConnectionPrincipal): boolean {
  const link = kept(item, links);
  return link !== undefined && mayUse(link, reader);
}

// ---- the stored choice -------------------------------------------------------------

/** The most channels one Slack link may choose. A choice over it is refused, never cut short. */
export const SLACK_CHANNEL_CAP = 200;

/** A Slack channel id: a public (`C…`) or private (`G…`, or `C…` on newer workspaces) conversation. Never a direct message. */
export const SlackChannelId = z.string().regex(/^[CG][A-Z0-9]{2,31}$/);

/**
 * A Slack link as the connections service answers it to a product (`GET
 * /v1/slack/links`): exactly what `slackKnowledgeRefusal`,
 * `slackKnowledgeToForget` and `mayReadSlackKnowledge` take. `revision`
 * counts every change to the choice, to what the owner can read, to the
 * products it is granted to, and to its status; `channels_changed` carries
 * each one, so a consumer applies only a revision newer than the one it holds.
 */
export const SlackKnowledgeLinkView = z.object({
  id: ConnectionId,
  toolkit: z.literal(SLACK_TOOLKIT),
  owner: ConnectionOwner,
  status: ConnectionStatus,
  grants: z.array(Grantee).max(CONNECTION_GRANT_CAP),
  selected: z.array(SlackChannelId).max(SLACK_CHANNEL_CAP),
  readable: z.array(SlackChannelId).max(SLACK_CHANNEL_CAP),
  revision: z.number().int().nonnegative(),
});
export type SlackKnowledgeLinkView = z.infer<typeof SlackKnowledgeLinkView>;

/**
 * A person's own Slack link as Accounts relays it to the Admetos app (`/v1/orgs/:org/connections/:id/slack/channels`,
 * accounts audience; ADR 0069, 0051): the choice, and with a read a page of the channels the person can read.
 * Only the link's owner is answered; anyone else gets not_found.
 */
export const SlackChoiceView = z.object({
  selected: z.array(SlackChannelId).max(SLACK_CHANNEL_CAP),
  readable: z.array(SlackChannelId).max(SLACK_CHANNEL_CAP),
  revision: z.number().int().nonnegative(),
});
export type SlackChoiceView = z.infer<typeof SlackChoiceView>;
export const SlackChannelsPageView = SlackChoiceView.extend({
  channels: z.array(z.object({ id: SlackChannelId, name: z.string(), private: z.boolean(), selected: z.boolean() })).max(200),
  /** Opaque; null on the last page. */
  next: z.string().regex(/^[A-Za-z0-9+/=_:-]{1,512}$/).nullable(),
});
export type SlackChannelsPageView = z.infer<typeof SlackChannelsPageView>;
/** A new choice, made on `revision`; an older one is refused as a conflict. */
export const SlackChoiceInput = z.object({ channels: z.array(z.string().max(64)).max(1000), revision: z.number().int().nonnegative() });
export type SlackChoiceInput = z.infer<typeof SlackChoiceInput>;

/**
 * Why a link's knowledge state changed: its owner chose again (`selected`),
 * Slack answered differently about what they can read (`readability`), a
 * product was granted the link or lost it (`grants`), or the link's status
 * moved (`status`: it finished connecting or failed; ending it is
 * `connection.disconnected`).
 */
export const SLACK_CHOICE_REASONS = ["selected", "readability", "grants", "status"] as const;

/**
 * The data of `com.admetos.connections.connection.channels_changed`, whose
 * subject is the link's URN and whose `orgid` is the link's org: the whole
 * knowledge state of a person's Slack link at `revision`, published on every
 * change to it, once. Ids only: never a channel's name or a message.
 * `readable` is the chosen channels the owner can read, as Slack last
 * answered; `apps` the products the link is granted to now.
 */
export const SlackChannelsChanged = z.object({
  toolkit: z.literal(SLACK_TOOLKIT),
  owner: ConnectionOwner,
  revision: z.number().int().nonnegative(),
  selected: z.array(SlackChannelId).max(SLACK_CHANNEL_CAP),
  readable: z.array(SlackChannelId).max(SLACK_CHANNEL_CAP),
  apps: z.array(Slug).max(CONNECTION_GRANT_CAP),
  status: ConnectionStatus,
  reason: z.enum(SLACK_CHOICE_REASONS),
});
export type SlackChannelsChanged = z.infer<typeof SlackChannelsChanged>;

/** The connection id a connections event is about, from its subject. */
function connectionOf(subject: string): string | undefined {
  const prefix = connectionsUrn("connection", "");
  if (!subject.startsWith(prefix)) return undefined;
  const id = ConnectionId.safeParse(subject.slice(prefix.length));
  return id.success ? id.data : undefined;
}

/**
 * The ids of stored items to delete when a connections event arrives, using
 * `slackKnowledgeToForget` itself: every item of a link that was disconnected
 * (by its owner, an admin, `member.removed`, `person.erased`,
 * `organization.deleted` or removing Connections), and every item of a link
 * whose state changed that is no longer in a chosen, readable channel of an
 * active link. A product that names itself (`opts.app`, its manifest id)
 * also forgets everything from a link no longer granted to it. Items of other
 * links are never touched. An event of another type, or one whose data does
 * not parse, forgets nothing: the next read still refuses through
 * `mayReadSlackKnowledge`.
 */
export function slackKnowledgeToForgetOnEvent(items: readonly SlackKnowledgeItem[], event: { type: string; subject?: string | undefined; data?: unknown }, opts: { app?: string } = {}): string[] {
  const id = event.subject ? connectionOf(event.subject) : undefined;
  if (!id) return [];
  const mine = items.filter((i) => i.connectionId === id);
  if (event.type === CONNECTIONS_EVENT_TYPES.disconnected) return slackKnowledgeToForget(mine, []);
  if (event.type !== CONNECTIONS_EVENT_TYPES.channelsChanged) return [];
  const d = SlackChannelsChanged.safeParse(event.data);
  if (!d.success) return [];
  // A product that lost its grant keeps nothing from the link, whatever the choice says.
  if (opts.app !== undefined && !d.data.apps.includes(opts.app)) return slackKnowledgeToForget(mine, []);
  // Otherwise forgetting reads the link's id, owner, status and choice; grants to agents decide reads, not deletions.
  return slackKnowledgeToForget(mine, [{ id, toolkit: SLACK_TOOLKIT, owner: d.data.owner, status: d.data.status, grants: [], selected: d.data.selected, readable: d.data.readable }]);
}

// ---- the links a product may read ----------------------------------------------------

/** The most links one page of `GET /v1/slack/links` answers. */
export const SLACK_LINKS_PAGE_MAX = 50;

/**
 * One page of `GET /v1/slack/links`. With an actor (or a person's token) it
 * holds the links the product may use for that person; with the product's own
 * token and no actor, every link in the org granted to the product. Pages run
 * oldest link first; `next` is opaque, null on the last page.
 */
export const SlackKnowledgeLinksPage = z.object({
  links: z.array(SlackKnowledgeLinkView).max(SLACK_LINKS_PAGE_MAX),
  next: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).nullable(),
});
export type SlackKnowledgeLinksPage = z.infer<typeof SlackKnowledgeLinksPage>;

// ---- reading a channel's history ----------------------------------------------------

/** The provider tool that reads a conversation's messages, as `POST /v1/execute` names it. */
export const SLACK_HISTORY_TOOL = "SLACK_FETCH_CONVERSATION_HISTORY";
/** The most messages one history page asks for or answers. */
export const SLACK_HISTORY_PAGE_MAX = 200;

/** A Slack timestamp: seconds, then optionally a dot and the sequence within that second. A message's id within its conversation. */
export const SlackTs = z.string().regex(/^\d{1,12}(\.\d{1,9})?$/);
/** A conversation the history tool reads: a channel (`C…`, `G…`) or a direct message (`D…`). Only a channel ever becomes knowledge. */
export const SlackConversationId = z.string().regex(/^[CGD][A-Z0-9]{2,31}$/);
const SlackCursor = z.string().regex(/^[A-Za-z0-9+/=_:-]{1,512}$/);

/**
 * The arguments Admetos accepts for `SLACK_FETCH_CONVERSATION_HISTORY`, and
 * nothing else: an unknown key is refused (`invalid_arguments`). A product
 * reading a person's link may read only a channel that person chose and can
 * read (`slackKnowledgeRefusal`), or the call is refused (`not_permitted`).
 */
export const SlackHistoryArguments = z.strictObject({
  channel: SlackConversationId,
  /** Only messages at or after this ts (after it, unless `inclusive`). */
  oldest: SlackTs.optional(),
  inclusive: z.boolean().optional(),
  limit: z.number().int().min(1).max(SLACK_HISTORY_PAGE_MAX).optional(),
  /** The previous page's `next_cursor`. */
  cursor: SlackCursor.optional(),
});
export type SlackHistoryArguments = z.infer<typeof SlackHistoryArguments>;

/** One message as the history page answers it: who wrote it, by id, and its plain text. */
export const SlackHistoryMessage = z.object({
  ts: SlackTs,
  /** The person who wrote it, when a person did. */
  user: z.string().regex(/^[UW][A-Z0-9]{2,31}$/).optional(),
  /** The bot that wrote it, when a bot did. */
  bot_id: z.string().regex(/^B[A-Z0-9]{2,31}$/).optional(),
  text: z.string(),
  /** Slack's subtype (`bot_message`, `channel_join`, ...); absent on an ordinary message. */
  subtype: z.string().regex(/^[a-z0-9_]{1,64}$/).optional(),
  /** The thread it belongs to; equal to `ts` on a thread's first message. */
  thread_ts: SlackTs.optional(),
});
export type SlackHistoryMessage = z.infer<typeof SlackHistoryMessage>;

/**
 * What `SLACK_FETCH_CONVERSATION_HISTORY` answers in `data`, whatever the
 * provider's own envelope: newest first, as Slack orders them. `has_more`
 * with `next_cursor` says where the next page starts; `next_cursor` is null
 * on the last page.
 */
export const SlackHistoryPage = z.object({
  messages: z.array(SlackHistoryMessage).max(SLACK_HISTORY_PAGE_MAX),
  has_more: z.boolean(),
  next_cursor: SlackCursor.nullable(),
});
export type SlackHistoryPage = z.infer<typeof SlackHistoryPage>;

/** The JSON Schema of `SlackHistoryArguments`, as the tool is advertised to products and agents. */
export function slackHistoryInputSchema(): Record<string, unknown> {
  return z.toJSONSchema(SlackHistoryArguments) as Record<string, unknown>;
}

/**
 * Read the provider's answer into a `SlackHistoryPage`, or undefined when it
 * is not one. A message without a well-formed ts is left out (it has no id);
 * a malformed optional field is dropped. A page longer than the most that may
 * be asked for, or one that says there is more without a cursor this service
 * would hand back, is unreadable rather than cut short: either would make a
 * walk that stopped early look like one that reached the end.
 */
export function parseSlackHistoryPage(data: unknown): SlackHistoryPage | undefined {
  const obj = (x: unknown) => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : undefined);
  const root = obj(data);
  const body = [root, obj(root?.data), obj(root?.response_data)].find((b) => Array.isArray(b?.messages));
  if (!body) return undefined;
  const raw = body.messages as unknown[];
  if (raw.length > SLACK_HISTORY_PAGE_MAX) return undefined;
  const messages: SlackHistoryMessage[] = [];
  for (const m of raw) {
    const o = obj(m);
    const ts = SlackTs.safeParse(o?.ts);
    if (!o || !ts.success) continue;
    const field = <T>(schema: z.ZodType<T>, v: unknown) => {
      const r = schema.safeParse(v);
      return r.success ? r.data : undefined;
    };
    const user = field(SlackHistoryMessage.shape.user, o.user);
    const bot = field(SlackHistoryMessage.shape.bot_id, o.bot_id);
    const subtype = field(SlackHistoryMessage.shape.subtype, o.subtype);
    const thread = field(SlackHistoryMessage.shape.thread_ts, o.thread_ts);
    messages.push({ ts: ts.data, ...(user ? { user } : {}), ...(bot ? { bot_id: bot } : {}), text: typeof o.text === "string" ? o.text : "", ...(subtype ? { subtype } : {}), ...(thread ? { thread_ts: thread } : {}) });
  }
  const rawCursor = obj(body.response_metadata)?.next_cursor ?? body.next_cursor;
  const cursor = rawCursor === undefined || rawCursor === null || rawCursor === "" ? null : SlackCursor.safeParse(rawCursor).success ? (rawCursor as string) : undefined;
  if (cursor === undefined) return undefined;
  const hasMore = body.has_more === true;
  if (hasMore && cursor === null) return undefined;
  return { messages, has_more: hasMore, next_cursor: cursor };
}
