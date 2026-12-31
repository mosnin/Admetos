import * as z from "zod";
import { AgentId, UserId } from "./ids.js";
import { federatedToolName } from "./mcp.js";
import { InboxMessage, MAX_TEXT_LENGTH, MessageId, SendRequest } from "./messaging.js";
import type { ResidentOwner } from "./residents.js";

/**
 * Residents gain continuity (ADR 0076): a typed memory in Stored, reached
 * through the gateway like any product, and a home conversation, where a
 * person writes to their resident on their own Messaging handle and it answers
 * there. Both are optional for the host: without Stored or Messaging a
 * resident runs exactly as ADR 0054 and 0071 describe.
 */

// ---- memory in Stored ---------------------------------------------------------------

/** Stored's app id (agentwiki's manifest). Its tools are federated as `stored_<tool>`. */
export const STORED_APP = "stored";

/**
 * The Stored tools a resident is given, by default and at most. Recall reads
 * every storehouse Stored lets the resident read; save writes only to its own
 * private storehouse (`self`). Nothing that deletes, discards, grants or
 * reshapes a storehouse is ever offered by the host.
 */
export const RESIDENT_STORED_TOOLS = {
  recall: federatedToolName(STORED_APP, "memory.recall"),
  save: federatedToolName(STORED_APP, "memory.save"),
} as const;

/** How a resident names its own storehouse to Stored. */
export const STORED_SELF = "self";

/** The kinds of memory a resident may write (Stored's `type`); `working` expires on its own. */
export const RESIDENT_MEMORY_TYPES = ["episodic", "semantic", "procedural", "working"] as const;

/** Bounds on what memory brings into a turn and what a turn writes. */
export const RESIDENT_MEMORY_LIMITS = {
  /** Memories recalled at the start of a turn. */
  turnRecall: 5,
  /** Most memories one `recall_memory` call asks for. */
  recall: 10,
  /** Characters of recalled memory a model is shown per recall. */
  recallChars: 4000,
  /** Characters of one saved memory. */
  saveChars: 2000,
  /** Characters of the query a turn recalls with. */
  queryChars: 500,
  /** Record URNs one memory may be about. */
  about: 8,
} as const;

/** What the host knows about each wake when it recalls at the start of a turn: the record it is about, its title, a person's words. */
export interface RecallCue {
  subject?: string | undefined;
  title?: string | undefined;
  text?: string | undefined;
}

/**
 * The query a turn recalls with, or null when nothing in its wakes is about
 * anything (a schedule, a bare summons): then no recall is made, so a turn
 * that has nothing to look up reads nothing it did not need. Subjects first
 * (Stored links memories to the record URNs they are about), then titles and
 * a person's words, deduplicated and cut to `queryChars`.
 */
export function turnRecallQuery(cues: readonly RecallCue[]): string | null {
  const parts: string[] = [];
  const add = (s: string | undefined) => {
    const t = s?.replace(/\s+/g, " ").trim();
    if (t && !parts.includes(t)) parts.push(t);
  };
  for (const c of cues) add(c.subject);
  for (const c of cues) add(c.title);
  for (const c of cues) add(c.text?.slice(0, 200));
  if (parts.length === 0) return null;
  return parts.join(" ").slice(0, RESIDENT_MEMORY_LIMITS.queryChars);
}

/**
 * How many memories a Stored answer holds: a JSON array's length, zero for
 * its "nothing matched" sentence, and null when the text is something else
 * (treated as content by the caller, which is the careful side).
 */
export function recalledCount(text: string): number | null {
  const t = text.trim();
  if (!t || /^no matching memories/i.test(t)) return 0;
  try {
    const v = JSON.parse(t) as unknown;
    return Array.isArray(v) ? v.length : null;
  } catch {
    return null;
  }
}

// ---- the home conversation ----------------------------------------------------------

/**
 * A burst of messages settles for this long before the turn that answers it
 * runs, counted from the first message waiting: a person who sends three
 * lines in a row gets one answer, and a steady stream cannot hold the turn
 * back past it.
 */
export const HOME_SETTLE_MS = 3000;

/** Unread messages one turn reads from its home conversation. */
export const HOME_READ_LIMIT = 20;

/** Most characters of one reply; Messaging's own limit. */
export const MAX_REPLY_LENGTH = MAX_TEXT_LENGTH;

/** A member's role in the workspace, as Accounts holds it. */
export type HomeRole = "owner" | "admin" | "member";

/**
 * Whom a resident hears in its home conversation: whoever may manage it, the
 * rule its own routes use. A person's resident hears only its owner; an org's
 * hears the org's owners and admins (`role`, read from Accounts for that
 * person). Anyone else's message is acknowledged unanswered, so a resident
 * that acts for the org is never a deputy for a member who could not steer
 * it themselves. An org resident with no role to read hears no one.
 */
export function homeHears(owner: ResidentOwner, person: string, role?: HomeRole | null): boolean {
  if (owner.kind === "person") return owner.sub === person;
  return person.startsWith("usr_") && (role === "owner" || role === "admin");
}

/**
 * A message a turn read and did not answer (it ran out of tool calls or
 * steps, or said nothing) stays unread for the next message wake, until it is
 * this old: then it leaves the inbox unanswered, so a resident that keeps not
 * answering never holds the inbox's oldest twenty in front of newer messages
 * for long.
 */
export const HOME_UNANSWERED_MS = 60 * 60_000;

/** A message in a resident's home conversation, as the agent layer reads it: Messaging's inbox shape. */
export const HomeMessage = InboxMessage;
export type HomeMessage = z.infer<typeof HomeMessage>;

/**
 * A resident's reply in its home conversation, sent by the agent layer's
 * machine token for the resident's principal (`agent`), as a question is
 * (ADR 0071). Messaging's `send` applies: consent, STOP, limits, quiet hours
 * (an answer within the conversation window goes at once) and the scrubber
 * (ADR 0075).
 */
export const HomeReplyRequest = SendRequest.extend({
  agent: AgentId,
  /** What the person knows the agent as: Messaging remembers it for `@Name`. */
  name: z.string().trim().min(1).max(80),
  person: UserId,
  text: z.string().trim().min(1).max(MAX_REPLY_LENGTH),
  replyTo: MessageId.optional(),
  /**
   * Whether the turn that wrote it carried an untrusted-input label (ADR 0040,
   * 0071): the agent layer says so on every reply. Messaging writes a home
   * reply only into a conversation the person alone is in with the line, and
   * leaves a pointer in a shared one only for a reply that is not untrusted.
   */
  untrusted: z.boolean(),
});
export type HomeReplyRequest = z.infer<typeof HomeReplyRequest>;
