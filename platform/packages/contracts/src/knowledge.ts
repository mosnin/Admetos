import { z } from "zod";
import { CONNECTIONS_EVENT_TYPES, ConnectionId, ConnectionOwner, ConnectionStatus, Grantee, connectionsUrn, mayUse, type ConnectionPrincipal, type UsableConnection } from "./connections.js";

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
 * counts every change to the choice or to what the owner can read.
 */
export const SlackKnowledgeLinkView = z.object({
  id: ConnectionId,
  toolkit: z.literal(SLACK_TOOLKIT),
  owner: ConnectionOwner,
  status: ConnectionStatus,
  grants: z.array(Grantee).max(100),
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

/** Why a link's choice changed: its owner chose again, or Slack answered differently about what they can read. */
export const SLACK_CHOICE_REASONS = ["selected", "readability"] as const;

/**
 * The data of `com.admetos.connections.connection.channels_changed`, whose
 * subject is the link's URN. Ids only: never a channel's name or a message.
 * `readable` is the chosen channels the owner can read, as Slack last answered.
 */
export const SlackChannelsChanged = z.object({
  toolkit: z.literal(SLACK_TOOLKIT),
  owner: ConnectionOwner,
  revision: z.number().int().nonnegative(),
  selected: z.array(SlackChannelId).max(SLACK_CHANNEL_CAP),
  readable: z.array(SlackChannelId).max(SLACK_CHANNEL_CAP),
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
 * whose choice changed that is no longer in a chosen, readable channel. Items
 * of other links are never touched. An event of another type, or one whose
 * data does not parse, forgets nothing: the next read still refuses through
 * `mayReadSlackKnowledge`.
 */
export function slackKnowledgeToForgetOnEvent(items: readonly SlackKnowledgeItem[], event: { type: string; subject?: string | undefined; data?: unknown }): string[] {
  const id = event.subject ? connectionOf(event.subject) : undefined;
  if (!id) return [];
  const mine = items.filter((i) => i.connectionId === id);
  if (event.type === CONNECTIONS_EVENT_TYPES.disconnected) return slackKnowledgeToForget(mine, []);
  if (event.type !== CONNECTIONS_EVENT_TYPES.channelsChanged) return [];
  const d = SlackChannelsChanged.safeParse(event.data);
  if (!d.success) return [];
  // Forgetting reads only the link's id, owner, status and choice; grants decide reads, not deletions.
  return slackKnowledgeToForget(mine, [{ id, toolkit: SLACK_TOOLKIT, owner: d.data.owner, status: "active", grants: [], selected: d.data.selected, readable: d.data.readable }]);
}
