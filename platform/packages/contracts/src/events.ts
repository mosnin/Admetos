import { z } from "zod";
import { ActorType, Slug } from "./ids.js";

/**
 * The Admetos event envelope: CloudEvents 1.0 (JSON format) plus a fixed set
 * of extension attributes. Every product publishes this shape and nothing
 * else, so one bus, one webhook signature and one realtime channel scheme
 * serve all of them.
 */

/** com.admetos.<app>.<entity>.<verb>, e.g. com.admetos.operate.task.created */
export const EVENT_TYPE_PATTERN = /^com\.admetos\.[a-z][a-z0-9-]*\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

/** adm://<app> or adm://<app>/<instance> */
export const EVENT_SOURCE_PATTERN = /^adm:\/\/[a-z][a-z0-9-]*(\/[A-Za-z0-9._~-]{1,128})?$/;

/** Inline payload ceiling. Larger payloads go to object storage and travel as `dataref`. */
export const MAX_INLINE_DATA_BYTES = 64 * 1024;

export const EventEnvelope = z
  .object({
    specversion: z.literal("1.0"),
    id: z.string().min(8).max(128),
    source: z.string().regex(EVENT_SOURCE_PATTERN),
    type: z.string().regex(EVENT_TYPE_PATTERN).max(200),
    time: z.string().datetime({ offset: true }),
    subject: z.string().max(256).optional(),
    datacontenttype: z.literal("application/json").default("application/json"),
    dataschema: z.string().url().optional(),
    data: z.record(z.string(), z.unknown()).optional(),
    /** CloudEvents dataref extension: where an externalized payload lives. */
    dataref: z.string().url().optional(),

    // Admetos extensions (CloudEvents requires lowercase alphanumeric names).
    orgid: z.string().min(1).max(128),
    actortype: ActorType,
    actorid: z.string().min(1).max(128),
    /** W3C trace context, so a chain of events across products is one trace. */
    traceparent: z.string().regex(/^[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/).optional(),
    /** Id of the consent grant that lets this event cross into another org. */
    consentid: z.string().max(128).optional(),
    /** Id of the event that caused this one. */
    causationid: z.string().max(128).optional(),
  })
  .refine((e) => !(e.data && e.dataref), "data and dataref are exclusive");
export type EventEnvelope = z.infer<typeof EventEnvelope>;
export type EventEnvelopeInput = z.input<typeof EventEnvelope>;

export function appFromSource(source: string): string {
  const m = /^adm:\/\/([a-z][a-z0-9-]*)/.exec(source);
  if (!m?.[1]) throw new Error(`invalid event source: ${source}`);
  return m[1];
}

export function appFromType(type: string): string {
  const part = type.split(".")[2];
  if (!part) throw new Error(`invalid event type: ${type}`);
  return part;
}

/**
 * An app may only publish types in its own namespace from its own source.
 * This is what stops one product spoofing another's events.
 */
export function assertPublisherOwnsEvent(app: string, e: Pick<EventEnvelope, "type" | "source">): void {
  if (appFromSource(e.source) !== app || appFromType(e.type) !== app) {
    throw new Error(`app ${app} may not publish ${e.type} from ${e.source}`);
  }
}

/**
 * One line of an org's activity (`GET /v1/activity`): what the envelope says
 * about itself, never its payload. `data`, `dataref` and `actorid` stay in the
 * event store; a reader that needs them reads the event with `events:subscribe`.
 */
export const ActivityItem = z.object({
  id: z.string().min(8).max(128),
  type: z.string().regex(EVENT_TYPE_PATTERN).max(200),
  subject: z.string().max(256).nullish(),
  source: z.string().regex(EVENT_SOURCE_PATTERN),
  time: z.string().datetime({ offset: true }),
  actortype: ActorType,
});
export type ActivityItem = z.infer<typeof ActivityItem>;

/** Subscription filter: exact type, or a prefix ending in `.*`. */
export const TypeFilter = z.string().regex(/^com\.admetos\.([a-z0-9_.-]+|\*)(\.\*)?$/);

export function matchesFilter(filter: string, type: string): boolean {
  if (filter === "com.admetos.*") return true;
  if (filter.endsWith(".*")) return type.startsWith(filter.slice(0, -1));
  return filter === type;
}

/**
 * Whether every type `inner` can match, `outer` matches too: the test for "is
 * this filter inside what was declared or granted". `com.admetos.*` covers
 * everything; `com.admetos.operate.*` covers `com.admetos.operate.task.*` and
 * `com.admetos.operate.task.created`; an exact type covers only itself.
 */
export function filterCovers(outer: string, inner: string): boolean {
  if (outer === "com.admetos.*") return true;
  if (outer.endsWith(".*")) return inner.startsWith(outer.slice(0, -1));
  return outer === inner;
}

/**
 * What an app's installation in one org lets it do on the bus, as Accounts
 * answers it (specs/events.md, "Installations"): the machine scopes granted,
 * and the event types it may receive. `subscribes` is the filters the workspace
 * granted at install that the app's manifest still declares, so a manifest
 * that narrows takes effect at once and one that widens needs a reinstall.
 * No installation (never installed, or removed) is `null`.
 */
export interface InstallationGrant {
  scopes: string[];
  subscribes: string[];
}

/** Utf-8 byte length of the JSON payload. */
export function dataBytes(data: unknown): number {
  return new TextEncoder().encode(JSON.stringify(data ?? null)).length;
}

export const WEBHOOK_SIGNATURE_HEADER = "admetos-signature";

export const SlugSchema = Slug;
