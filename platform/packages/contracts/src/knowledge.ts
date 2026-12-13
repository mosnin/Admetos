import { mayUse, type ConnectionPrincipal, type UsableConnection } from "./connections.js";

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
