import * as z from "zod";
import { AgentId } from "./ids.js";
import { type EventEnvelope, dataBytes, MAX_INLINE_DATA_BYTES } from "./events.js";
import { Link, MAX_LINKS, ObjectAudience, ObjectCard, parseUrn } from "./objects.js";

/** Identifier, not a URL to fetch. The schema ships alongside event.schema.json. */
export const RECORD_VIEW_SCHEMA = "https://admetos.org/schemas/record-view.v1.schema.json";
/** A distinct path prevents an older bus interpreting complete views as additive events. */
export const RECORD_VIEW_PATH = "/v1/record-views";

const counter = z.number().int().positive();
const identity = {
  viewVersion: z.literal(1),
  /** Local record version, which may restart with a new installation. */
  version: counter,
  /** Never restarts for this (workspace, subject), even across installations and deletions. */
  revision: counter,
  agentId: AgentId.optional(),
};
const links = z.array(Link.strict()).max(MAX_LINKS).refine(
  (all) => new Set(all.map(({ rel, urn }) => rel + " " + urn)).size === all.length,
  "Specify each outgoing relationship once",
);
const empty = z.array(z.never()).max(0);
const audience = z.strictObject({
  principals: ObjectAudience.shape.principals.removeDefault().refine(
    (ids) => ids.every((id, i) => !i || id > ids[i - 1]!), "Expected distinct, sorted principals"),
  teams: ObjectAudience.shape.teams.removeDefault(),
});

// Existing cards intentionally discard unrecognized fields. A complete
// publication must refuse a misspelt or accidental field, even inside a Ref.
// Compare only keys along known paths. The schema does no value conversions.
function sameKeys(input: unknown, parsed: unknown): boolean {
  if (!parsed || typeof parsed !== "object") return true;
  if (!input || typeof input !== "object" || Object.keys(input).length !== Object.keys(parsed).length) return false;
  return Object.entries(parsed).every(([key, value]) =>
    Object.hasOwn(input, key) && sameKeys((input as Record<string, unknown>)[key], value));
}

const card = z.preprocess(input => {
  const result = ObjectCard.safeParse(input);
  return result.success && sameKeys(input, result.data) ? result.data : null;
}, ObjectCard);
const workspace = z.strictObject({ visibility: z.literal("workspace"), object: card, links });
const restricted = z.strictObject({ visibility: z.literal("restricted"), audience, object: card, links });

/** What the product explicitly chooses to publish for a live record. */
export const RecordProjection = z.discriminatedUnion("visibility", [workspace, restricted]);
export type RecordProjection = z.infer<typeof RecordProjection>;

/**
 * The data of a complete, owner-ordered view. A consumer keeps only the greatest revision.
 * Keep every field suitable for all event subscribers, even when Graph reads are restricted.
 */
export const RecordView = z.discriminatedUnion("visibility", [
  workspace.extend(identity),
  restricted.extend(identity),
  z.strictObject({
    ...identity, visibility: z.literal("deleted"), links: empty,
    audience: z.strictObject({ principals: empty, teams: empty }),
  }),
]);
export type RecordView = z.infer<typeof RecordView>;

/**
 * Check the whole statement after envelope validation. Never fall back to an ordinary
 * graph event for a marked but invalid view. Authenticate the publisher independently.
 */
export function recordViewOf(event: EventEnvelope, appId: string, orgId: string): RecordView | null {
  const owner = event.subject && parseUrn(event.subject);
  if (event.dataschema !== RECORD_VIEW_SCHEMA || !owner || owner.app !== appId ||
      event.source !== "adm://" + appId || !event.type.startsWith(`com.admetos.${appId}.${owner.kind}.`) ||
      event.orgid !== orgId || event.consentid !== undefined || event.actortype !== "system" ||
      event.actorid !== appId || !event.data || dataBytes(event.data) > MAX_INLINE_DATA_BYTES ||
      !Number.isFinite(Date.parse(event.time))) return null;
  const parsed = RecordView.safeParse(event.data);
  if (!parsed.success || (parsed.data.visibility === "deleted") !== event.type.endsWith(".deleted")) return null;
  return parsed.data;
}
