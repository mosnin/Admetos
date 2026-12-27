import * as z from "zod";
import { Slug } from "./ids.js";
import { TeamIds } from "./teams.js";
import { OBJECT_URN_PATTERN, parseUrn, type ParsedUrn } from "./placement.js";
export { OBJECT_URN_PATTERN, parseUrn, type ParsedUrn };

/**
 * The shared model: what every app's records are, underneath the app's own
 * name for them.
 *
 * An app keeps its nouns. Operate has tasks, Scalar has contacts and deals,
 * Podium has calls and action items. Each declares which universal kind its
 * noun *is* (manifest `objects`), and from then on every other app can read,
 * link to and open it without knowing the app exists: a task is `work`, a
 * contact is a `person`, a call's notes are a `document`. This is the layer
 * that lets separate tools behave like one system for whoever uses them, a
 * single developer or a team of fifty.
 *
 * Eleven kinds, closed on purpose: a reader can only rely on a shape it knows.
 * `claim` (ADR 0030) is the newest: what an agent said its work would do, and
 * how it turned out, graded by someone else.
 */
export const UNIVERSAL_KINDS = [
  "person", // someone you work with: a contact, a member, a lead
  "organization", // a company, a customer account, a group outside the workspace
  "agent", // an AI worker with an identity
  "work", // something to get done: a task, issue, ticket, action item
  "document", // something written: a page, note, spec, post, memory
  "thread", // a conversation: a channel, DM, email thread, form session
  "message", // one thing said in a thread
  "meeting", // a time people and agents meet: a call, a calendar event
  "run", // one execution: an agent run, a pipeline, a deploy, a campaign send
  "file", // bytes with a name: a recording, an upload, an export
  "claim", // what an agent said its work would do, checked later by someone else (ADR 0030)
] as const;
export const UniversalKind = z.enum(UNIVERSAL_KINDS);
export type UniversalKind = z.infer<typeof UniversalKind>;

/** An app's own noun for a record: `task`, `contact`, `action_item`. */
export const ObjectKind = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "lowercase letters, digits and underscores");

/** The app's own id for a record. URN-safe characters only. */
export const ObjectLocalId = z.string().regex(/^[A-Za-z0-9._~-]{1,128}$/);

export const ObjectUrn = z.string().max(256).regex(OBJECT_URN_PATTERN, "urn:admetos:<app>:<kind>:<id>");
export type ObjectUrn = z.infer<typeof ObjectUrn>;

/**
 * Shared bounds for Graph v1 and the gateway's admetos_brief tool.
 * JSON lengths use UTF-16 code units. graphBytes is the byte ceiling for
 * each Graph response consumed by the gateway, before assembling a brief.
 */
export const GRAPH_LIMITS = Object.freeze({
  identityNames: 32,
  nodeEvents: 10,
  openClaims: 10,
  walkDepth: 3,
  walkNodes: 200,
  stepEdges: 500,
  briefDepth: 2,
  briefNodes: 60,
  briefChars: 16_000,
  graphBytes: 1024 * 1024,
} as const);

/** Sort previously validated same_as names as Graph and the agent registry do (ADR 0055 and 0067).
 * This determines a display identity only. Never use it to select a record to mutate.
 */
export function compareGraphNames(left: string, right: string): number {
  const rank = (urn: string) => {
    const app = parseUrn(urn)?.app;
    return app === "govern" ? 0 : app === "agents" ? 1 : 2;
  };
  return rank(left) - rank(right) || (left < right ? -1 : left > right ? 1 : 0);
}

export function formatUrn(app: string, kind: string, id: string): ObjectUrn {
  const urn = `urn:admetos:${app}:${kind}:${id}`;
  if (!OBJECT_URN_PATTERN.test(urn) || !Slug.safeParse(app).success) throw new Error(`cannot form an object urn from ${app}/${kind}/${id}`);
  return urn;
}

/**
 * The record an Admetos link or a bare URN names. A link is the resolver's
 * `https://<host>/l/<urn>` on admetos.org or one of its subdomains (Accounts
 * serves it, ADR 0015); anything else, a lookalike host or another path,
 * names nothing. Used wherever someone pastes or types a reference (Slack's
 * `/admetos brief` and link unfurls, ADR 0070).
 */
export function objectUrnFromReference(input: string): ObjectUrn | null {
  const raw = input.trim().replace(/^<([^|>]*)(\|[^>]*)?>$/, "$1");
  if (raw.length > 2048) return null;
  if (raw.startsWith("urn:")) return parseUrn(raw) ? raw : null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || url.username || url.password || url.port || !(host === "admetos.org" || host.endsWith(".admetos.org"))) return null;
  const m = /^\/l\/([^/]+)\/?$/.exec(url.pathname);
  if (!m) return null;
  let urn: string;
  try {
    urn = decodeURIComponent(m[1]!);
  } catch {
    return null;
  }
  return parseUrn(urn) ? urn : null;
}

/**
 * How one record relates to another. Closed for the same reason as kinds:
 * a relation nobody else understands is a private note, not a link.
 */
export const LINK_RELATIONS = [
  "from", // this was made from that (an action item from a call, a task from a form answer)
  "about", // this concerns that (a note about a person, a deal about a company)
  "part_of", // this belongs inside that (a message in a thread, a run of a task)
  "blocks", // that cannot finish until this does
  "mentions", // this names that in passing
  "result_of", // this is what that produced (a document a run wrote)
  "same_as", // the same thing recorded in two apps
] as const;
export const LinkRelation = z.enum(LINK_RELATIONS);
export type LinkRelation = z.infer<typeof LinkRelation>;

/**
 * A pointer to a record in any app. `is` and `title` let a reader draw it
 * without asking the owning app; the URN is the only part that is authority.
 * A title is a hint written by the publisher, not the record's current name.
 */
export const Ref = z.object({
  urn: ObjectUrn,
  is: UniversalKind.optional(),
  title: z.string().max(200).optional(),
});
export type Ref = z.infer<typeof Ref>;

export const Link = Ref.extend({ rel: LinkRelation });
export type Link = z.infer<typeof Link>;

/** Most links one event may carry. A record linking to more than this is describing a list, not a relation. */
export const MAX_LINKS = 20;

const isoTime = z.string().datetime({ offset: true });

/**
 * How a claim turned out (ADR 0030): `met` (it did what it said), `missed`
 * (it did not achieve the stated effect), `refuted` (the work was wrong), or
 * `unevaluable` (the check could not run; counts as neither).
 */
export const VERDICT_OUTCOMES = ["met", "missed", "refuted", "unevaluable"] as const;
export const VerdictOutcome = z.enum(VERDICT_OUTCOMES);
export type VerdictOutcome = z.infer<typeof VerdictOutcome>;

/**
 * What any reader may rely on for each kind: enough to draw a row, a card or
 * a mention, never the record. Every field past `title` is optional, because
 * an app that does not know a value must be able to say so by leaving it out.
 */
export const ObjectCard = z.discriminatedUnion("is", [
  z.object({
    is: z.literal("person"),
    title: z.string().max(200),
    email: z.string().email().max(254).optional(),
    org: z.string().max(200).optional(),
    organization: Ref.optional(),
  }),
  z.object({ is: z.literal("organization"), title: z.string().max(200), domain: z.string().max(253).optional() }),
  /**
   * An agent. Past `status`, every field is ADR 0055 (agent federation) and
   * optional: `health` is the source's own judgement, `lastActiveAt` when it
   * last did anything, `platform` where it runs (`AGENT_PLATFORMS`),
   * `owner` the person, team or org it answers to, and `spend` what the
   * source itself metered for it this month. A source reports only the spend
   * it incurred, never a figure it mirrored from elsewhere, so the registry
   * can add records up without counting anything twice.
   */
  z.object({
    is: z.literal("agent"),
    title: z.string().max(200),
    status: z.enum(["active", "paused", "stopped"]).optional(),
    health: z.enum(["ok", "degraded", "failing", "unknown"]).optional(),
    lastActiveAt: isoTime.optional(),
    platform: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/).optional(),
    owner: Ref.optional(),
    spend: z
      .object({
        /** The calendar month in UTC the figure covers: `2026-12`. */
        period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
        /** Integer millionths of `currency`. Never a float near money. */
        micros: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
        /** `credits` for Admetos credits, otherwise an ISO 4217 code. */
        currency: z.string().regex(/^(credits|[A-Z]{3})$/),
      })
      .optional(),
  }),
  z.object({
    is: z.literal("work"),
    title: z.string().max(200),
    state: z.enum(["open", "active", "done", "canceled"]),
    due: isoTime.optional(),
    assignee: Ref.optional(),
  }),
  z.object({ is: z.literal("document"), title: z.string().max(200), excerpt: z.string().max(500).optional() }),
  z.object({ is: z.literal("thread"), title: z.string().max(200) }),
  z.object({ is: z.literal("message"), title: z.string().max(200), author: Ref.optional(), at: isoTime.optional() }),
  z.object({ is: z.literal("meeting"), title: z.string().max(200), starts: isoTime.optional(), ends: isoTime.optional() }),
  z.object({ is: z.literal("run"), title: z.string().max(200), state: z.enum(["queued", "running", "succeeded", "failed", "canceled"]) }),
  z.object({ is: z.literal("file"), title: z.string().max(200), mediaType: z.string().max(100).optional(), bytes: z.number().int().nonnegative().optional() }),
  /** The claim's statement as its title; `outcome` once graded. */
  z
    .object({ is: z.literal("claim"), title: z.string().max(200), state: z.enum(["open", "graded"]), due: isoTime.optional(), outcome: VerdictOutcome.optional() })
    .refine((c) => (c.state === "graded") === (c.outcome !== undefined), "an outcome comes with state graded, and only with it"),
]);
export type ObjectCard = z.infer<typeof ObjectCard>;

/**
 * The manifest entry that puts an app's noun in the shared model.
 * `url` is an https template with exactly one `{id}`: where a person opens the
 * record. It must live on the app's homepage host, so a manifest cannot
 * send people somewhere else under its name.
 */
export const ObjectDeclaration = z.object({
  kind: ObjectKind,
  is: UniversalKind,
  url: z
    .string()
    .url()
    .max(300)
    .refine((u) => u.startsWith("https://") && u.split("{id}").length === 2, "https template with exactly one {id}"),
  description: z.string().max(200).optional(),
});
export type ObjectDeclaration = z.infer<typeof ObjectDeclaration>;

/** Most people and agents one record's audience may name. Past this, name a team. */
export const MAX_AUDIENCE_PRINCIPALS = 50;

/**
 * Who may read a record's card in the shared graph, when not everyone in the
 * workspace may: the people and agents named (`principals`, by the id their
 * token's `sub` carries) and the members of the teams named. Absent means the
 * whole workspace, as every card was before. Present, it is exactly the list:
 * empty lists leave the record to its own app. The graph serves a card, the
 * links that touch it and the events about it only to someone in its
 * audience (or its own app), and a reader it cannot name (another app's
 * machine token) is in no audience. A record in a private space or a
 * restricted channel sets it with every event that carries its card.
 */
export const ObjectAudience = z.object({
  principals: z
    .array(z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/))
    .max(MAX_AUDIENCE_PRINCIPALS)
    .default([]),
  teams: TeamIds.default([]),
});
export type ObjectAudience = z.infer<typeof ObjectAudience>;

/**
 * The shared-model fields of an event's `data`. An event about a record sets
 * the envelope's `subject` to the record's URN, then:
 *   - `object`: the record's card as of this event, so subscribers can act
 *     without calling back;
 *   - `links`: the records it relates to, in any app;
 *   - `audience`: who may read the record in the shared graph, when not the
 *     whole workspace (`ObjectAudience`).
 * All are optional; an event that has none still works as before.
 */
export const EventObjectData = z.object({
  object: ObjectCard.optional(),
  links: z.array(Link).max(MAX_LINKS).optional(),
  audience: ObjectAudience.optional(),
});
export type EventObjectData = z.infer<typeof EventObjectData>;

/** The URL a person opens for a record, from its app's declaration. Null when the app does not declare the kind. */
export function objectUrl(urn: string, objects: readonly ObjectDeclaration[]): string | null {
  const p = parseUrn(urn);
  if (!p) return null;
  const decl = objects.find((o) => o.kind === p.kind);
  return decl ? decl.url.replace("{id}", encodeURIComponent(p.id)) : null;
}

/** The universal kind an app's noun maps to, from its declaration. */
export function universalKindOf(urn: string, objects: readonly ObjectDeclaration[]): UniversalKind | null {
  const p = parseUrn(urn);
  return p ? (objects.find((o) => o.kind === p.kind)?.is ?? null) : null;
}
