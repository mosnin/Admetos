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

/**
 * Request header on `POST /v1/events` carrying the Admetos agent token an
 * app received for the action it is reporting (ADR 0019). With it, an app's
 * machine token may publish `actortype: agent`: the bus verifies the token
 * (issuer, signature, `typ`, the publishing app's audience, expiry, org) and
 * requires `actorid` to be its agent id. The token is read per request and
 * never stored in the log or delivered.
 */
export const AGENT_TOKEN_HEADER = "admetos-agent-token";

/**
 * Platform services that publish in their own namespace without being
 * installed (specs/events.md, "Platform publishers"). Accounts answers the
 * bus's installation question for them with `events:publish` alone, in every
 * org, and nothing to receive. Accounts signs its own token; billing uses
 * client credentials on its first-party client.
 */
export const PLATFORM_PUBLISHERS = ["accounts", "billing"] as const;
export type PlatformPublisher = (typeof PLATFORM_PUBLISHERS)[number];

export function isPlatformPublisher(app: string): app is PlatformPublisher {
  return (PLATFORM_PUBLISHERS as readonly string[]).includes(app);
}

/** Accounts' manifest id and event namespace (`com.admetos.accounts.*`, source `adm://accounts`). */
export const ACCOUNTS_APP = "accounts";

/**
 * The Accounts event registry: what Accounts publishes when someone or
 * something gains a different footing in a workspace or loses access to it,
 * so every installed product can end or narrow it on its side too. Actor is
 * always `system`/`accounts`; who did it travels in `data.by` as an id. Every
 * payload names its workspace in `data.org`. Payloads are ids and roles only:
 * never names or addresses. A product receives them like any other type: its
 * manifest declares the filter (`com.admetos.accounts.member.*`) in
 * `events.subscribes`, the workspace grants it at install, and the app
 * subscribes through `POST /v1/subscriptions`.
 */
export const ACCOUNTS_EVENT_TYPES = {
  memberRemoved: "com.admetos.accounts.member.removed",
  memberRoleChanged: "com.admetos.accounts.member.role_changed",
  organizationDeleted: "com.admetos.accounts.organization.deleted",
  installationRemoved: "com.admetos.accounts.installation.removed",
  agentRevoked: "com.admetos.accounts.agent.revoked",
  personErased: "com.admetos.accounts.person.erased",
} as const;
export type AccountsEventType = (typeof ACCOUNTS_EVENT_TYPES)[keyof typeof ACCOUNTS_EVENT_TYPES];

/** The URN of an Accounts record, the `subject` of its events: `urn:admetos:accounts:<kind>:<id>`. */
export function accountsUrn(kind: "person" | "organization" | "installation" | "agent", id: string): string {
  return `urn:admetos:${ACCOUNTS_APP}:${kind}:${id}`;
}

const Id = z.string().min(1).max(128);
const Role = z.enum(["owner", "admin", "member"]);

/**
 * `member.removed`: subject is the person's URN (`accountsUrn("person", userId)`).
 * `role` is the one they held; `reason` says whether they were removed or left.
 * Their sessions in the workspace are already ended and their tokens refused.
 */
export const MemberRemovedData = z.object({ org: Id, memberId: Id, userId: Id, role: Role, reason: z.enum(["removed", "left"]), by: Id });
/** `member.role_changed`: subject is the person's URN. */
export const MemberRoleChangedData = z.object({ org: Id, memberId: Id, userId: Id, role: Role, previousRole: Role, by: Id });
/** `organization.deleted`: subject is the workspace's URN. */
export const OrganizationDeletedData = z.object({ org: Id, by: Id });
/** `installation.removed`: subject is the installation's URN. */
export const InstallationRemovedData = z.object({ org: Id, appId: Id, installationId: Id, by: Id });
/** `agent.revoked`: subject is the agent's URN. Accounts' own kill switch; Govern publishes its own agent events. */
export const AgentRevokedData = z.object({ org: Id, agentId: Id, by: Id });
/**
 * `person.erased`: subject is the person's URN. The person deleted their
 * account. Published once in every workspace they were in, after
 * `member.removed` (reason `left`) there, so every product in it can erase
 * its copy of them: profile, memberships, anything it keyed on `userId`. The
 * id is never reused. `by` is the person themselves.
 */
export const PersonErasedData = z.object({ org: Id, userId: Id, by: Id });
export type MemberRemovedData = z.infer<typeof MemberRemovedData>;
export type MemberRoleChangedData = z.infer<typeof MemberRoleChangedData>;
export type OrganizationDeletedData = z.infer<typeof OrganizationDeletedData>;
export type InstallationRemovedData = z.infer<typeof InstallationRemovedData>;
export type AgentRevokedData = z.infer<typeof AgentRevokedData>;
export type PersonErasedData = z.infer<typeof PersonErasedData>;

/** Each Accounts event type's payload schema, so a consumer validates `data` by `type`. */
export const ACCOUNTS_EVENT_DATA = {
  [ACCOUNTS_EVENT_TYPES.memberRemoved]: MemberRemovedData,
  [ACCOUNTS_EVENT_TYPES.memberRoleChanged]: MemberRoleChangedData,
  [ACCOUNTS_EVENT_TYPES.organizationDeleted]: OrganizationDeletedData,
  [ACCOUNTS_EVENT_TYPES.installationRemoved]: InstallationRemovedData,
  [ACCOUNTS_EVENT_TYPES.agentRevoked]: AgentRevokedData,
  [ACCOUNTS_EVENT_TYPES.personErased]: PersonErasedData,
} as const satisfies Record<AccountsEventType, z.ZodTypeAny>;

export const SlugSchema = Slug;
