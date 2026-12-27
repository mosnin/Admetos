import * as z from "zod";
import { ActorType, Slug } from "./ids.js";
import { InstallationLifetime, MembershipVersion } from "./tokens.js";
import { TeamId, TeamIds, TeamName } from "./teams.js";
import { stableHash } from "./placement.js";
export { stableHash };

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

// ---- event safety: hops, causal chains, idempotency (ADR 0024) ------------

/** How many derived hops a causal chain may take when the org sets nothing else. */
export const DEFAULT_HOP_LIMIT = 8;
/** The highest hop limit an org may configure. */
export const MAX_HOP_LIMIT = 16;
/** Ancestors an `originchain` keeps: the newest, when a chain is longer. */
export const MAX_ORIGIN_CHAIN_ENTRIES = MAX_HOP_LIMIT;
const MAX_ORIGIN_CHAIN_CHARS = 8192;

/** What a hop of a causal chain is: who did what to which record. */
export interface ChainStep {
  actortype: "user" | "agent" | "system";
  actorid: string;
  subject?: string | undefined;
  type: string;
}

/** The (actor, subject, type) fingerprint a causal cycle is detected on. */
export function chainFingerprint(step: ChainStep): string {
  return stableHash(`${step.actortype}\u0000${step.actorid}\u0000${step.subject ?? ""}\u0000${step.type}`);
}

/** One ancestor in an `originchain`. */
export interface OriginChainEntry {
  actortype: "user" | "agent" | "system";
  actorid: string;
  fingerprint: string;
}

const CHAIN_ENTRY = /^(user|agent|system):([^\s#]{1,400})#([0-9a-f]{16})$/;

/** Parse an `originchain` value; null when malformed. The empty string is an empty chain. */
export function parseOriginChain(value: string | undefined): OriginChainEntry[] | null {
  if (value === undefined || value === "") return [];
  const parts = value.split(" ");
  if (parts.length > MAX_ORIGIN_CHAIN_ENTRIES) return null;
  const out: OriginChainEntry[] = [];
  for (const p of parts) {
    const m = CHAIN_ENTRY.exec(p);
    if (!m) return null;
    let actorid: string;
    try {
      actorid = decodeURIComponent(m[2]!);
    } catch {
      return null;
    }
    out.push({ actortype: m[1] as OriginChainEntry["actortype"], actorid, fingerprint: m[3]! });
  }
  return out;
}

/** Format entries as an `originchain` value, keeping the newest `MAX_ORIGIN_CHAIN_ENTRIES`; undefined when empty. */
export function formatOriginChain(entries: readonly OriginChainEntry[]): string | undefined {
  const kept = entries.slice(-MAX_ORIGIN_CHAIN_ENTRIES);
  if (!kept.length) return undefined;
  return kept.map((e) => `${e.actortype}:${encodeURIComponent(e.actorid)}#${e.fingerprint}`).join(" ");
}

/** An event as one ancestor entry of the events it causes. */
export function chainEntryOf(e: ChainStep): OriginChainEntry {
  return { actortype: e.actortype, actorid: e.actorid, fingerprint: chainFingerprint(e) };
}

/** The `originchain` of an event `cause` causes: the cause's own ancestors, then the cause. */
export function chainAfter(cause: ChainStep & { originchain?: string | undefined }): OriginChainEntry[] {
  return [...(parseOriginChain(cause.originchain) ?? []), chainEntryOf(cause)];
}

/**
 * Whether `step` would close a causal cycle: the same actor already did the
 * same type of thing to the same subject earlier in this chain. That is a loop
 * by definition (an agent reacting to the consequences of its own action), so
 * the bus refuses it and the SDK does not emit it.
 */
export function closesCycle(step: ChainStep, chain: readonly OriginChainEntry[]): boolean {
  const fp = chainFingerprint(step);
  return chain.some((c) => c.fingerprint === fp);
}

/** Why the bus or `deriveEvent` refuses a derived event. */
export type ChainRefusal = "hop_limit" | "cycle";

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

    // Event safety (ADR 0024). All optional: an envelope without them is an
    // origin event, exactly as before. `deriveEvent` in `@admetos/sdk/safety`
    // stamps them from the triggering event; the bus recomputes them from the
    // cause it holds, so a publisher cannot lower them.
    /** Derived hops since the origin event (0 or absent at the origin). The bus refuses one over the org's hop limit. */
    hopcount: z.number().int().min(0).max(1000).optional(),
    /** Id of the origin event of this causal chain: every event a trigger leads to shares it. */
    correlationid: z.string().min(1).max(128).optional(),
    /** The chain's ancestors, oldest first: `<actortype>:<actorid>#<fingerprint>` per hop, space separated (see `OriginChain`). */
    originchain: z.string().max(MAX_ORIGIN_CHAIN_CHARS).refine((s) => parseOriginChain(s) !== null, "malformed originchain").optional(),
    /** The publisher's idempotency key. The bus stores one event per (org, publishing app, key) and answers a repeat with the first id. */
    idempotencykey: z.string().regex(/^[\x21-\x7e]{1,200}$/).optional(),
    /** Set by the bus: this event's position among its subject's events in the org, from 1. A publisher's value is replaced. */
    subjectseq: z.number().int().min(1).optional(),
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
  /** The trace the event was published in (its `traceparent`'s trace id); its webhook deliveries continue it. */
  traceId: z.string().regex(/^[0-9a-f]{32}$/).nullish(),
});
export type ActivityItem = z.infer<typeof ActivityItem>;

/**
 * Subscription filter: an exact type, a prefix ending in `.*`, or an app
 * wildcard, `com.admetos.*.<entity>.<verb>` or `com.admetos.*.<entity>.*`:
 * that entity's events from every app (every app's `claim.graded`, say). A
 * type always has five segments, so the `*` stands for exactly one app.
 */
export const TypeFilter = z.string().regex(/^com\.admetos\.(([a-z0-9_.-]+|\*)(\.\*)?|\*\.[a-z][a-z0-9_]*\.([a-z][a-z0-9_]*|\*))$/);

const APP_WILDCARD = /^com\.admetos\.\*\.([a-z][a-z0-9_]*)\.([a-z][a-z0-9_]*|\*)$/;
const TYPE_PARTS = /^com\.admetos\.([a-z][a-z0-9-]*)\.([a-z][a-z0-9_]*)\.([a-z][a-z0-9_]*)$/;

/** The entity and verb (`*` for any) of an app-wildcard filter, or null when the filter is not one. */
export function parseAppWildcard(filter: string): { entity: string; verb: string } | null {
  const m = APP_WILDCARD.exec(filter);
  return m ? { entity: m[1]!, verb: m[2]! } : null;
}

/**
 * The complete set of legal TypeFilter keys matching one v1 event type.
 * Search each as an exact string within one workspace. A key can have many
 * subscribers. Keep all of them and still check audience and current grants.
 *
 * Returns null outside the v1 grammar, so an older reader can fall back to a
 * forward test without silently skipping a future or historical type.
 */
export function filtersForEventType(type: string): readonly string[] | null {
  if (typeof type !== "string" || type.length > 200) return null;
  const parts = TYPE_PARTS.exec(type);
  if (!parts) return null;
  const [, app, entity, verb] = parts;
  return [
    type, `com.admetos.${app}.${entity}.*`, `com.admetos.${app}.*`,
    `com.admetos.*.${entity}.${verb}`, `com.admetos.*.${entity}.*`, "com.admetos.*",
  ];
}

export function matchesFilter(filter: string, type: string): boolean {
  if (filter === "com.admetos.*") return true;
  const wild = parseAppWildcard(filter);
  if (wild) {
    const t = TYPE_PARTS.exec(type);
    return !!t && t[2] === wild.entity && (wild.verb === "*" || t[3] === wild.verb);
  }
  if (filter.endsWith(".*")) return type.startsWith(filter.slice(0, -1));
  return filter === type;
}

/**
 * Whether every type `inner` can match, `outer` matches too: the test for "is
 * this filter inside what was declared or granted". `com.admetos.*` covers
 * everything; `com.admetos.operate.*` covers `com.admetos.operate.task.*` and
 * `com.admetos.operate.task.created`; an exact type covers only itself. An
 * app wildcard covers the same entity's types (or that verb's) in any app,
 * and is covered only by `com.admetos.*` or a wildcard at least as wide: no
 * one app's prefix covers it.
 */
export function filterCovers(outer: string, inner: string): boolean {
  if (outer === "com.admetos.*") return true;
  const wild = parseAppWildcard(outer);
  if (wild) {
    const w = parseAppWildcard(inner);
    if (w) return w.entity === wild.entity && (wild.verb === "*" || w.verb === wild.verb);
    if (inner.endsWith(".*")) {
      const p = /^com\.admetos\.[a-z][a-z0-9-]*\.([a-z][a-z0-9_]*)\.\*$/.exec(inner);
      return !!p && p[1] === wild.entity && wild.verb === "*";
    }
    return matchesFilter(outer, inner);
  }
  if (parseAppWildcard(inner)) return false;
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
  /** Present on installation-backed receive grants from lifetime-aware Accounts. */
  installation?: InstallationLifetime;
  scopes: string[];
  subscribes: string[];
}

/**
 * What an installation the workspace has removed granted when it was removed,
 * and when (epoch ms). The bus asks for it only to make its one final
 * delivery to the removed app: that installation's own
 * `com.admetos.accounts.installation.removed` (specs/events.md, "Installations").
 */
export interface RemovedInstallationGrant extends InstallationGrant {
  removedAt: number;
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
 * org, and nothing to receive. Accounts signs its own token; billing,
 * research, connections, the card vault (ADR 0036), Drive (ADR 0053) and the
 * MCP gateway (its `call.compensated`, ADR 0032) use client credentials on
 * their first-party clients.
 */
export const PLATFORM_PUBLISHERS = ["accounts", "billing", "research", "connections", "cards", "drive", "mcp"] as const;
export type PlatformPublisher = (typeof PLATFORM_PUBLISHERS)[number];

export function isPlatformPublisher(app: string): app is PlatformPublisher {
  return (PLATFORM_PUBLISHERS as readonly string[]).includes(app);
}

/**
 * Platform services that charge the workspace wallet without being installed
 * (ADR 0033): research bills its lookups and Drive its storage (ADR 0053) in
 * every org with `wallet:charge` alone, on its first-party client, under its
 * own app id.
 */
export const PLATFORM_METERS = ["research", "drive"] as const;
export type PlatformMeter = (typeof PLATFORM_METERS)[number];

export function isPlatformMeter(app: string): app is PlatformMeter {
  return (PLATFORM_METERS as readonly string[]).includes(app);
}

/** Accounts' manifest id and event namespace (`com.admetos.accounts.*`, source `adm://accounts`). */
export const ACCOUNTS_APP = "accounts";

/**
 * The Accounts event registry: what Accounts publishes when someone or
 * something gains a different footing in a workspace or loses access to it,
 * so every installed product can end or narrow it on its side too. Actor is
 * always `system`/`accounts`; who did it travels in `data.by` as an id. Every
 * payload names its workspace in `data.org`. Payloads are ids and roles only:
 * never a person's name or address. The one name is a team's (`team.updated`,
 * ADR 0042): an admin's label for a group, shown to every member. A product receives them like any other type: its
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
  /** An owner or admin changed how an agent is shown: its colour. Ids and a palette name only. */
  agentUpdated: "com.admetos.accounts.agent.updated",
  personErased: "com.admetos.accounts.person.erased",
  signingKeyRetired: "com.admetos.accounts.signing_key.retired",
  /** ADR 0042: the teams a person is in changed. Carries their whole footing (role and teams). */
  memberTeamsChanged: "com.admetos.accounts.member.teams_changed",
  /** ADR 0042: a team was made or renamed. The one Accounts payload that carries a name: the team's, never a person's. */
  teamUpdated: "com.admetos.accounts.team.updated",
  /** ADR 0042: a team was deleted. Its members' `member.teams_changed` come first. */
  teamDeleted: "com.admetos.accounts.team.deleted",
} as const;
export type AccountsEventType = (typeof ACCOUNTS_EVENT_TYPES)[keyof typeof ACCOUNTS_EVENT_TYPES];

/** The URN of an Accounts record, the `subject` of its events: `urn:admetos:accounts:<kind>:<id>`. */
export function accountsUrn(kind: "person" | "organization" | "installation" | "agent" | "signing_key" | "team", id: string): string {
  return `urn:admetos:${ACCOUNTS_APP}:${kind}:${id}`;
}

const Id = z.string().min(1).max(128);
const Role = z.enum(["owner", "admin", "member"]);

/**
 * `member.removed`: subject is the person's URN (`accountsUrn("person", userId)`).
 * `role` is the one they held; `reason` says whether they were removed or left.
 * Their sessions in the workspace are already ended and their tokens refused.
 */
export const MemberRemovedData = z.object({ org: Id, memberId: Id, userId: Id, role: Role, reason: z.enum(["removed", "left"]), by: Id, membershipVersion: MembershipVersion.optional() });
/**
 * `member.role_changed`: subject is the person's URN. Changes arrive in any
 * order: apply one only if `membershipChangeApplies` says it is not older than
 * what was applied.
 */
export const MemberRoleChangedData = z.object({
  org: Id,
  memberId: Id,
  userId: Id,
  role: Role,
  previousRole: Role,
  by: Id,
  membershipVersion: MembershipVersion.optional(),
  /** ADR 0042: the teams they are in at this version, so the event is their whole footing. Absent from Accounts before teams. */
  teams: TeamIds.optional(),
});
/** `organization.deleted`: subject is the workspace's URN. */
export const OrganizationDeletedData = z.object({ org: Id, by: Id });
/** `installation.removed`: subject is the installation's URN. */
export const InstallationRemovedData = z.object({
  org: Id, appId: Id, installationId: Id, by: Id,
  generation: InstallationLifetime.shape.generation.optional(),
});
/** `agent.revoked`: subject is the agent's URN. Accounts' own kill switch; Govern publishes its own agent events. */
export const AgentRevokedData = z.object({ org: Id, agentId: Id, by: Id });
/**
 * `agent.updated`: subject is the agent's URN. Its colour now (a palette name
 * from `AGENT_COLORS`, or null for the one its id gives), at `version`, which grows with every change: apply one only if it is newer
 * than what was applied, so a late or repeated delivery changes nothing.
 */
export const AgentUpdatedData = z.object({
  org: Id,
  agentId: Id,
  color: z.string().max(20).nullable(),
  version: z.number().int().min(1),
  by: Id,
});
/**
 * `person.erased`: subject is the person's URN. The person deleted their
 * account. Published once in every workspace they were in, after
 * `member.removed` (reason `left`) there, so every product in it can erase
 * its copy of them: profile, memberships, anything it keyed on `userId`. The
 * id is never reused. `by` is the person themselves.
 */
export const PersonErasedData = z.object({ org: Id, userId: Id, by: Id, membershipVersion: MembershipVersion.optional() });
/**
 * `signing_key.retired`: subject is the key's URN (`accountsUrn("signing_key", kid)`).
 * An operator retired a signing key at once because it may be stolen (ADR
 * 0028): Accounts no longer publishes it, and anything it signed must be
 * refused now, not when a cached JWKS expires. Published in every workspace.
 * A verifier drops the kid (`forgetRetiredKey` in `@admetos/sdk/auth`).
 */
export const SigningKeyRetiredData = z.object({ kid: Id });
/**
 * `member.teams_changed` (ADR 0042): subject is the person's URN. The person's
 * whole footing in the workspace at `membershipVersion`: their role and every
 * team they are in (empty when none). Replace what is held with it when
 * `membershipChangeApplies`; never merge. Leaving the workspace empties it
 * too, but `member.removed` says so and no `teams_changed` follows.
 */
export const MemberTeamsChangedData = z.object({ org: Id, userId: Id, role: Role, teams: TeamIds, by: Id, membershipVersion: MembershipVersion });
/** `team.updated` (ADR 0042): subject is the team's URN. The team was made or renamed. Order by `subjectseq`. */
export const TeamUpdatedData = z.object({ org: Id, teamId: TeamId, name: TeamName, by: Id });
/** `team.deleted` (ADR 0042): subject is the team's URN. Each member's `member.teams_changed` without it was published first. */
export const TeamDeletedData = z.object({ org: Id, teamId: TeamId, by: Id });
export type MemberRemovedData = z.infer<typeof MemberRemovedData>;
export type MemberRoleChangedData = z.infer<typeof MemberRoleChangedData>;
export type OrganizationDeletedData = z.infer<typeof OrganizationDeletedData>;
export type InstallationRemovedData = z.infer<typeof InstallationRemovedData>;
export type AgentRevokedData = z.infer<typeof AgentRevokedData>;
export type AgentUpdatedData = z.infer<typeof AgentUpdatedData>;
export type PersonErasedData = z.infer<typeof PersonErasedData>;
export type SigningKeyRetiredData = z.infer<typeof SigningKeyRetiredData>;
export type MemberTeamsChangedData = z.infer<typeof MemberTeamsChangedData>;
export type TeamUpdatedData = z.infer<typeof TeamUpdatedData>;
export type TeamDeletedData = z.infer<typeof TeamDeletedData>;

/** Each Accounts event type's payload schema, so a consumer validates `data` by `type`. */
export const ACCOUNTS_EVENT_DATA = {
  [ACCOUNTS_EVENT_TYPES.memberRemoved]: MemberRemovedData,
  [ACCOUNTS_EVENT_TYPES.memberRoleChanged]: MemberRoleChangedData,
  [ACCOUNTS_EVENT_TYPES.organizationDeleted]: OrganizationDeletedData,
  [ACCOUNTS_EVENT_TYPES.installationRemoved]: InstallationRemovedData,
  [ACCOUNTS_EVENT_TYPES.agentRevoked]: AgentRevokedData,
  [ACCOUNTS_EVENT_TYPES.agentUpdated]: AgentUpdatedData,
  [ACCOUNTS_EVENT_TYPES.personErased]: PersonErasedData,
  [ACCOUNTS_EVENT_TYPES.signingKeyRetired]: SigningKeyRetiredData,
  [ACCOUNTS_EVENT_TYPES.memberTeamsChanged]: MemberTeamsChangedData,
  [ACCOUNTS_EVENT_TYPES.teamUpdated]: TeamUpdatedData,
  [ACCOUNTS_EVENT_TYPES.teamDeleted]: TeamDeletedData,
} as const satisfies Record<AccountsEventType, z.ZodTypeAny>;

export const SlugSchema = Slug;
