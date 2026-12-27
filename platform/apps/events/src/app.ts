import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  AGENT_TOKEN_HEADER,
  APP_ROLE,
  ActivityItem,
  RECORD_VIEW_PATH,
  RECORD_VIEW_SCHEMA,
  recordViewOf,
  FITNESS_DEFAULT_DAYS,
  FITNESS_MAX_DAYS,
  Channel,
  EventEnvelope,
  MAX_INLINE_DATA_BYTES,
  TypeFilter,
  WEBHOOK_LIMITS,
  assertPublisherOwnsEvent,
  channelOrg,
  stableHash,
  dataBytes,
  hasScope,
  matchesFilter,
  mayReceiveEvent,
  ObjectUrn,
  UniversalKind,
  QuietWatch,
  agentIdFromSubject,
  type AccessTokenClaims,
  type AgentTokenClaims,
  type InstallationGrant,
  type Scope,
} from "@admetos/contracts";
import type { RealtimeTokenIssuer } from "@admetos/sdk/realtime";
import { appAudience } from "@admetos/sdk/auth";
import { outboxInsert, sendOutbox } from "./outbox.js";
import { issueSecret } from "./secrets.js";
import { machineLifetime, webhookRoutes } from "./webhook-registration.js";
import { liveRoom } from "./webhook-store.js";
import { decodeCursor, graphStatements, readLinks, readObject } from "./graph.js";
import { MAX_DEPTH, MAX_NODES, forBrief, readNeighbours, readNodeView, searchNodes } from "./node.js";
import { READABLE_SQL, RESTRICTED_ARGS, RESTRICTED_SQL, hiddenAmong, readableArgs, readerOf } from "./audience.js";
import { deletedOrgs, forgetStatements } from "./forget.js";
import { MAX_RANKED, readAgentFitness, readFitnessRanking } from "./fitness.js";
import { checkWebhookEndpoint } from "@admetos/sdk/ssrf";
import { createLogger, currentTrace, errorFields, formatTraceparent, setSpanAttributes } from "@admetos/sdk/trace";
import { withSecurityHeaders } from "@admetos/sdk/headers";
import { memoryLimiter, tierFor, type LimitPolicy, type RateDecision, type RateLimiter } from "@admetos/sdk/ratelimit";
import { DEFAULT_BUS_LIMITS, DEFAULT_UNLINKED_BUDGET, hopLimitFor, inflightLimitFor, type BusLimitClass, type UnlinkedClass } from "./limits.js";
import { causeKey, insertEvent, loadCauses, stampChain } from "./chain.js";
import { consumerRoutes, filterSql } from "./consumers.js";
import { registryRoutes } from "./registry.js";
import { heldCounts, resume, type PushLag } from "./backpressure.js";
import { replayWebhooks, type ReplaySelection } from "./webhook-replay.js";
import { suspectedCauses } from "./receipts.js";
import { disarmQuietly, type QuietTimers } from "./quiet.js";
import { ENABLEABLE_REASONS, disableAppSubscriptions, grantCovers, installationRef, type DisabledReason, type InstallationDirectory } from "./installations.js";

const log = createLogger("events");

/** What the bus puts on the `admetos-events` queue. Both kinds carry the org so the consumer never reads across orgs. */
export type QueueMessage =
  | { kind: "fanout"; orgid: string; id: string }
  | { kind: "deliver"; orgid: string; eventId: string; subscriptionId: string; claim?: string; probe?: boolean; final?: boolean }
  /** One of Govern's approval events for Accounts to turn into notifications (`CallApprovalReactor`), retried on its own. */
  | { kind: "approval"; orgid: string; id: string };

export interface Deps {
  db: D1Database;
  queue: Queue<QueueMessage>;
  realtime: RealtimeTokenIssuer;
  /** Verifies an access token (signature, issuer, audience `EVENTS_AUDIENCE`). Throws if invalid. */
  verify(token: string): Promise<AccessTokenClaims>;
  /**
   * Verifies an Admetos agent token offline for one audience (signature,
   * issuer, `typ: at+jwt`, that audience alone, expiry with a small skew,
   * lifetime, agent shape). Throws if invalid. Absent: an attached agent
   * token is refused with 503, never ignored.
   */
  verifyAgentToken?(token: string, audience: string): Promise<AgentTokenClaims>;
  /** The webhook secret sealing key. Rejects when it is not configured; subscription creation then fails closed. */
  secretKey(): Promise<CryptoKey>;
  /** Accounts' answer on installations (installations.ts). Rejects when unreachable: the routes that need it answer 503. */
  installations: InstallationDirectory;
  now?: () => number;
  /**
   * Rate limits on publishing and managing subscriptions (ADR 0023). Defaults
   * to one process's counters, right for tests and local runs only; the
   * Worker passes the Durable Object adapter.
   */
  limiter?: RateLimiter;
  /** The caps, with per-org overrides. Defaults to `DEFAULT_BUS_LIMITS`. */
  limits?: LimitPolicy<BusLimitClass>;
  /** Hop limits per org id (ADR 0024, `HOP_LIMITS`); an org without one gets `DEFAULT_HOP_LIMIT`. */
  hopLimits?: Record<string, number>;
  /** Webhook deliveries in flight per subscription, per org id (`INFLIGHT_LIMITS`); default `DEFAULT_INFLIGHT_LIMIT`. */
  inflightLimits?: Record<string, number>;
  /** The budget for unlinked follow-ups per agent and per org (ADR 0024 amendment). Defaults to `DEFAULT_UNLINKED_BUDGET`. */
  unlinkedBudget?: LimitPolicy<UnlinkedClass>;
  /** The quiet watch timers (ADR 0039). Absent: a subscription declaring `quiet` is refused with 503, never created deaf. */
  quietTimers?: QuietTimers;
}

/**
 * A verified token that names its app. The bus knows publishers and
 * subscribers by manifest id (`app`), which the web and native clients of one
 * app share; `client_id` is an opaque per-client id.
 */
export type BusClaims = AccessTokenClaims & { app: string };

type Env = { Variables: { claims: BusClaims } };

const MAX_SUBSCRIPTIONS_PER_APP = WEBHOOK_LIMITS.active;
/** Dead letters one bulk redelivery request enqueues. */
const REDELIVER_BATCH = 100;
const REALTIME_TOKEN_TTL_SECONDS = 3600;

const PublishBody = z.object({ events: z.array(z.unknown()).min(1).max(100) });
const SubscriptionBody = z.object({ filter: TypeFilter, endpoint: z.string().min(1).max(2048), quiet: QuietWatch.optional() });
const RealtimeBody = z.object({ channels: z.array(Channel).min(1).max(20) });
const ConsentBody = z.object({
  granteeOrgId: z.string().min(1).max(128),
  granteeApp: z.string().min(1).max(128),
  filter: TypeFilter,
  expiresAt: z.string().datetime({ offset: true }).optional(),
});
const ActivityQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) });
const ReadQuery = z.object({
  after: z.string().min(1).max(128).optional(),
  type: TypeFilter.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
const LinksQuery = z.object({
  urn: ObjectUrn,
  view: z.enum(["full", "related"]).default("full"),
  direction: z.enum(["outgoing", "incoming", "both"]).default("both"),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  after: z.string().min(1).max(1024).optional(),
});
const NeighboursQuery = z.object({
  urn: ObjectUrn,
  view: z.enum(["full", "brief"]).default("full"),
  depth: z.coerce.number().int().min(1).max(MAX_DEPTH).default(1),
  limit: z.coerce.number().int().min(1).max(MAX_NODES).default(50),
});
const GraphSearchQuery = z.object({
  is: UniversalKind.optional(),
  app: z.string().regex(/^[a-z][a-z0-9-]{0,62}$/).optional(),
  q: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
const FitnessQuery = z.object({
  days: z.coerce.number().int().min(1).max(FITNESS_MAX_DAYS).default(FITNESS_DEFAULT_DAYS),
  limit: z.coerce.number().int().min(1).max(MAX_RANKED).default(25),
});
const FailuresQuery = z.object({
  subscription: z.string().min(1).max(128).optional(),
  after: z.string().regex(/^dl_\d{1,15}$/).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export function createApp(deps: Deps) {
  const app = new Hono<Env>();
  // HSTS, nosniff, framing, referrer and permissions on every answer; a CSP where a page does not set its own.
  app.use("*", async (c, next) => {
    await next();
    c.res = withSecurityHeaders(c.res);
  });
  const { db } = deps;
  const clock = deps.now ?? Date.now;
  const limiter = deps.limiter ?? memoryLimiter({ now: clock });
  const limits = deps.limits ?? DEFAULT_BUS_LIMITS;
  const hopLimits = deps.hopLimits ?? {};
  const inflightLimits = deps.inflightLimits ?? {};
  const capFor = (orgid: string) => inflightLimitFor(inflightLimits, orgid);
  const unlinkedBudget = deps.unlinkedBudget ?? DEFAULT_UNLINKED_BUDGET;

  /**
   * Count one unlinked follow-up (receipts.ts) against its agent and its org.
   * Fails open: the events it counts may be legitimate first events, so a
   * limiter that cannot answer is logged and the event goes on, flagged.
   */
  const takeUnlinked = async (orgid: string, agent: string): Promise<RateDecision> => {
    const tier = tierFor(unlinkedBudget, "unlinked", orgid);
    const part = (v: string) => (/^[A-Za-z0-9_.:-]{1,64}$/.test(v) ? v : `h${stableHash(v)}`);
    try {
      return await limiter.take(`org:${orgid}`, [
        { key: `events:unlinked:org:${part(orgid)}:agent:${part(agent)}`, max: tier.principal, windowSeconds: unlinkedBudget.windowSeconds },
        { key: `events:unlinked:org:${part(orgid)}`, max: tier.org, windowSeconds: unlinkedBudget.windowSeconds },
      ]);
    } catch (err) {
      log.warn("unlinked budget unavailable; allowed", { event: "events.ratelimit_unavailable", class: "unlinked", org: orgid, ...errorFields(err) });
      return { ok: true };
    }
  };

  /**
   * Count one request of the caller's app in its org, per app and per org.
   * Runs after `requires`, so only verified callers are counted. Fails open:
   * these caps guard throughput, so a limiter that cannot answer is logged
   * and the request goes on.
   */
  const throttle = (cls: BusLimitClass) => async (c: Context<Env>, next: () => Promise<void>) => {
    const { org, app } = c.get("claims");
    const tier = tierFor(limits, cls, org.id);
    const appKey = `events:${cls}:org:${org.id}:app:${app}`;
    let d: RateDecision;
    try {
      d = await limiter.take(`org:${org.id}`, [
        { key: appKey, max: tier.principal, windowSeconds: limits.windowSeconds },
        { key: `events:${cls}:org:${org.id}`, max: tier.org, windowSeconds: limits.windowSeconds },
      ]);
    } catch (err) {
      log.warn("rate limiter unavailable; allowed", { event: "events.ratelimit_unavailable", class: cls, org: org.id, app, ...errorFields(err) });
      return next();
    }
    if (d.ok) return next();
    log.warn("rate limited", { event: "events.rate_limited", class: cls, limit: d.key === appKey ? "app" : "org", org: org.id, app, retryAfter: d.retryAfterSeconds });
    c.header("retry-after", String(d.retryAfterSeconds));
    c.header("cache-control", "no-store");
    return c.json({ error: "rate_limited", retryAfter: d.retryAfterSeconds }, 429);
  };
  const publishing = throttle("publish");
  const managing = throttle("manage");
  const consuming = throttle("consume");

  /** Every route but /health is authenticated and scope-checked. */
  const requires = (...scopes: Scope[]) =>
    async (c: Context<Env>, next: () => Promise<void>) => {
      const header = c.req.header("authorization") ?? "";
      const m = /^Bearer (\S+)$/.exec(header);
      if (!m) return c.json({ error: "missing bearer token" }, 401);
      let claims: AccessTokenClaims;
      try {
        claims = await deps.verify(m[1]!);
      } catch {
        return c.json({ error: "invalid token" }, 401);
      }
      const app = claims.app;
      if (!app) return c.json({ error: "token names no app" }, 401);
      for (const s of scopes) if (!hasScope(claims.scope, s)) return c.json({ error: `missing scope ${s}` }, 403);
      c.set("claims", { ...claims, app });
      setSpanAttributes({ "admetos.org": claims.org.id, "admetos.app": app });
      await next();
    };

  /**
   * The caller's app's installation in the token's org (specs/events.md,
   * "Installations"), or the response refusing the request. Asked of Accounts
   * on every call, so a removed app is refused at once. Finding no
   * installation also turns off the app's subscriptions in the org.
   */
  const installed = async (c: Context<Env>): Promise<InstallationGrant | Response> => {
    const { org, app } = c.get("claims");
    let grant: InstallationGrant | null;
    try {
      grant = await deps.installations.grant(org.id, app);
    } catch (err) {
      log.error("installation lookup failed", errorFields(err));
      return c.json({ error: "installations cannot be checked right now" }, 503);
    }
    if (grant) return grant;
    await disableAppSubscriptions(db, org.id, app, clock(), installationRef(machineLifetime(c)));
    return c.json({ error: `${app} is not installed in this workspace` }, 403);
  };
  /** A machine token (client credentials) speaks for an installation; a person's token for the person. */
  const isMachine = (claims: BusClaims) => claims.org.role === APP_ROLE;

  app.get("/health", (c) => c.json({ ok: true }));

  // ---- publish -----------------------------------------------------------

  app.on("POST", ["/v1/events", RECORD_VIEW_PATH], requires("events:publish"), publishing, async (c) => {
    const views = c.req.path === RECORD_VIEW_PATH;
    const claims = c.get("claims");
    if (views && !isMachine(claims)) return c.json({ error: "record views require an installation" }, 403);
    const body = PublishBody.safeParse(await readJson(c));
    if (!body.success) return c.json({ error: "body must be {events: [1..100]}" }, 400);

    const events: EventEnvelope[] = [];
    for (const [i, raw] of body.data.events.entries()) {
      const parsed = EventEnvelope.safeParse(raw);
      if (!parsed.success) return c.json({ error: `events[${i}] is not a valid envelope`, issues: parsed.error.issues }, 400);
      if (parsed.data.data !== undefined && dataBytes(parsed.data.data) > MAX_INLINE_DATA_BYTES) {
        return c.json({ error: `events[${i}] data exceeds ${MAX_INLINE_DATA_BYTES} bytes; send dataref` }, 400);
      }
      if (views !== (parsed.data.dataschema === RECORD_VIEW_SCHEMA)) {
        return c.json({ error: "use a separate record-views request for complete views" }, 400);
      }
      if (views) {
        const view = recordViewOf(parsed.data, claims.app, claims.org.id);
        if (!view) return c.json({ error: "invalid or unowned record view", index: i }, 400);
        // Stable field order for a repeated statement, regardless of JSON input order.
        parsed.data.data = view;
      }
      events.push(parsed.data);
    }
    if (events.length === 1) setSpanAttributes({ "admetos.event.type": events[0]!.type, "admetos.event.id": events[0]!.id });
    // An envelope without a traceparent joins the publish request's trace, so its webhooks continue
    // the publisher's call (`traceparent` header in) rather than starting a trace of their own.
    const trace = currentTrace();
    if (trace) for (const e of events) e.traceparent ??= formatTraceparent(trace);

    // A machine token publishes only while its installation lives and grants events:publish.
    if (isMachine(claims)) {
      const grant = await installed(c);
      if (grant instanceof Response) return grant;
      if (!grant.scopes.includes("events:publish")) return c.json({ error: "the installation does not grant events:publish" }, 403);
    }

    // An agent's token attached by an app's machine token: the authority for `actortype: agent` (specs/events.md, "Actor").
    const agentHeader = c.req.header(AGENT_TOKEN_HEADER);
    let agent: VerifiedAgent | undefined;
    if (agentHeader !== undefined) {
      if (!isMachine(claims)) {
        return c.json({ error: `${AGENT_TOKEN_HEADER} goes with an app's machine token; a person's or delegated token already names its actor` }, 400);
      }
      if (!events.some((e) => e.actortype === "agent")) {
        return c.json({ error: `${AGENT_TOKEN_HEADER} is attached but no event names an agent actor` }, 400);
      }
      if (!deps.verifyAgentToken) return c.json({ error: "agent tokens cannot be verified right now" }, 503);
      const audience = appAudience(claims.app);
      let verified: AgentTokenClaims;
      try {
        verified = await deps.verifyAgentToken(agentHeader.trim(), audience);
      } catch {
        return c.json({ error: `invalid agent token: it must be an unexpired Admetos agent token for ${audience}` }, 401);
      }
      const id = agentIdFromSubject(verified.sub);
      if (!id || id !== verified.agent.id) return c.json({ error: "invalid agent token: its subject names no agent" }, 401);
      if (verified.org.id !== claims.org.id) return c.json({ error: "the agent token is for another workspace than the publishing token" }, 403);
      agent = { id, orgId: verified.org.id };
    }

    const now = clock();
    for (const [i, e] of events.entries()) {
      try {
        assertPublisherOwnsEvent(claims.app, e);
      } catch {
        return c.json({ error: `events[${i}]: ${claims.app} may not publish ${e.type} from ${e.source}` }, 403);
      }
      const actorError = actorMismatch(claims, e, agent);
      if (actorError) return c.json({ error: `events[${i}]: ${actorError}` }, 403);
      if (e.orgid !== claims.org.id && !(await consentAllows(db, claims, e, now))) {
        return c.json({ error: `events[${i}]: no active consent to publish into org ${e.orgid}` }, 403);
      }
    }

    // A deleted workspace whose purge is due takes nothing more (forget.ts): what came in would outlive it.
    const gone = await deletedOrgs(db, events.map((e) => e.orgid), now);
    if (gone.size) {
      const i = events.findIndex((e) => gone.has(e.orgid));
      return c.json({ error: `events[${i}]: workspace ${events[i]!.orgid} was deleted` }, 410);
    }

    // Hops and cycles (ADR 0024): the bus recomputes a derived event's chain from the cause it holds
    // (or an earlier event of this request), then refuses it past the org's hop limit or on a cycle.
    const causes = await loadCauses(db, events, claims.org.id);
    for (const [i, e] of events.entries()) {
      const inBatch = e.causationid ? events.slice(0, i).find((p) => p.id === e.causationid && p.orgid === e.orgid) : undefined;
      const stamped = stampChain(e, inBatch ?? causes.get(causeKey(e)), hopLimitFor(hopLimits, e.orgid));
      if (!stamped.ok) {
        const why =
          stamped.code === "hop_limit"
            ? `hop ${stamped.hop} is over this workspace's hop limit of ${stamped.limit}`
            : `${e.actortype} ${e.actorid} already published ${e.type} about this subject earlier in this causal chain`;
        log.warn("derived event refused", { event: "events.chain_refused", code: stamped.code, org: e.orgid, app: claims.app, type: e.type, hop: stamped.hop });
        return c.json({ error: `events[${i}]: ${why}`, code: stamped.code, index: i }, 422);
      }
      events[i] = stamped.event;
    }

    // An id already taken in that org by another publisher is a conflict, not a duplicate.
    const existing = await db.batch<{ publisher_org: string; publisher_app: string }>(
      events.map((e) => db.prepare("SELECT publisher_org, publisher_app FROM events WHERE orgid = ? AND id = ?").bind(e.orgid, e.id)),
    );
    const repeated = new Set<string>();
    for (const [i, r] of existing.entries()) {
      const row = r.results[0];
      if (row && (row.publisher_app !== claims.app || row.publisher_org !== claims.org.id)) {
        return c.json({ error: `events[${i}]: id ${events[i]!.id} is already used by another publisher` }, 409);
      }
      if (row) repeated.add(`${events[i]!.orgid}\u0000${events[i]!.id}`);
    }

    // An idempotency key the app already used in the org answers with the first event's id and stores
    // nothing: a reaction to a redelivered trigger is one event however often it is emitted (ADR 0024).
    const keyed = events.map((e, i) => ({ e, i })).filter(({ e }) => e.idempotencykey);
    const firstByKey = new Map<string, string>();
    if (keyed.length) {
      const found = await db.batch<{ id: string }>(
        keyed.map(({ e }) =>
          db.prepare("SELECT id FROM events WHERE orgid = ? AND publisher_app = ? AND idempotency_key = ?").bind(e.orgid, claims.app, e.idempotencykey!),
        ),
      );
      for (const [j, r] of found.entries()) {
        const { e } = keyed[j]!;
        const id = r.results[0]?.id;
        if (id) firstByKey.set(`${e.orgid}\u0000${e.idempotencykey}`, id);
      }
    }
    const deduplicated: Record<string, string> = {};
    const toStore: EventEnvelope[] = [];
    for (const e of events) {
      const k = e.idempotencykey ? `${e.orgid}\u0000${e.idempotencykey}` : null;
      const first = k ? firstByKey.get(k) : undefined;
      if (first && first !== e.id) {
        if (views) return c.json({ error: "record_view_conflict" }, 422);
        deduplicated[e.id] = first;
        continue;
      }
      if (k) firstByKey.set(k, e.id);
      toStore.push(e);
    }

    // Unlinked follow-ups (ADR 0024 amendment): an agent event about a record this app was just handed an
    // event about, by another actor, naming no cause. Stored and flagged, never relinked; past the agent's
    // budget the request is refused. A repeat of a stored event is not counted again.
    const suspects = await suspectedCauses(db, claims.app, toStore.filter((e) => !repeated.has(`${e.orgid}\u0000${e.id}`)), now);
    for (const e of toStore) {
      const cause = suspects.get(e.id);
      if (!cause) continue;
      const d = await takeUnlinked(e.orgid, e.actorid);
      const index = events.findIndex((x) => x.id === e.id);
      if (!d.ok) {
        log.warn("unlinked follow-up refused", { event: "events.unlinked_refused", org: e.orgid, app: claims.app, actor: e.actorid, type: e.type, cause, retryAfter: d.retryAfterSeconds });
        c.header("retry-after", String(d.retryAfterSeconds));
        return c.json(
          {
            error: `events[${index}]: agent ${e.actorid} is over its budget for events that follow a delivered event without naming it; set causationid (deriveEvent does)`,
            code: "unlinked_budget",
            index,
            retryAfter: d.retryAfterSeconds,
          },
          429,
        );
      }
      log.warn("unlinked follow-up", { event: "events.unlinked_followup", org: e.orgid, app: claims.app, actor: e.actorid, type: e.type, cause });
    }

    // Event, outbox row and graph writes commit together, so an accepted event always has its
    // fan-out on record and the graph never reflects an event the log lacks. The graph writes
    // for complete views run on a new log insert only (0014). Other events retain time order.
    const statements: D1PreparedStatement[] = [];
    const outboxAt: number[] = [];
    for (const e of toStore) {
      statements.push(insertEvent(db, e, claims.org.id, claims.app, now, suspects.get(e.id)));
      outboxAt.push(statements.length);
      statements.push(outboxInsert(db, e.orgid, e.id, now), ...graphStatements(db, e, claims.app, now), ...forgetStatements(db, e, claims.app, claims.org.id, now));
    }
    let inserted: D1Result[];
    try {
      inserted = statements.length ? await db.batch(statements) : [];
    } catch (error) {
      // A different statement at an occupied position needs owner review.
      // A new attempt with identical content is still idempotent.
      if (views && error instanceof Error && error.message.includes("admetos_view_conflict")) {
        return c.json({ error: "record_view_conflict" }, 422);
      }
      throw error;
    }
    // Only rows this request created carry its lease; a duplicate publish enqueues nothing.
    const fresh = toStore
      .filter((_, i) => (inserted[outboxAt[i]!]?.meta.changes ?? 0) > 0)
      .map((e) => ({ orgid: e.orgid, event_id: e.id }));
    try {
      await sendOutbox(db, deps.queue, fresh, now);
    } catch (err) {
      // Accepted all the same: the events are durable and the cron re-drains the outbox once the lease lapses.
      log.error("queue send failed; left in outbox", errorFields(err));
    }
    const accepted = events.map((e) => deduplicated[e.id] ?? e.id);
    return c.json({
      accepted,
      ...(views ? { viewVersion: 1 } : {}),
      ...(Object.keys(deduplicated).length ? { deduplicated } : {}),
      ...(suspects.size ? { unlinked: Object.fromEntries(suspects) } : {}),
    });
  });

  // ---- cursor read -------------------------------------------------------

  app.get("/v1/events", requires("events:subscribe"), async (c) => {
    const { org, app: reader } = c.get("claims");
    const orgid = org.id;
    const q = ReadQuery.safeParse(c.req.query());
    if (!q.success) return c.json({ error: "invalid query", issues: q.error.issues }, 400);
    // Reading the log is receiving events: the same grant as a subscription bounds it.
    const grant = await installed(c);
    if (grant instanceof Response) return grant;
    if (q.data.type && !grantCovers(grant, q.data.type)) return notGranted(c, reader, q.data.type, grant);
    if (!grant.subscribes.length) return notGranted(c, reader, q.data.type ?? "com.admetos.*", grant);

    let afterSeq = 0;
    if (q.data.after) {
      const row = await db.prepare("SELECT seq FROM events WHERE orgid = ? AND id = ?").bind(orgid, q.data.after).first<{ seq: number }>();
      if (!row) return c.json({ error: "unknown cursor" }, 400);
      afterSeq = row.seq;
    }

    // The asked filter when there is one (inside the grant, checked above), else every granted filter.
    const f = filterSql(q.data.type ? [q.data.type] : grant.subscribes);
    const sql = `SELECT id, envelope FROM events WHERE orgid = ? AND seq > ?${f.sql} ORDER BY seq LIMIT ?`;
    const params: (string | number)[] = [orgid, afterSeq, ...f.params];
    params.push(q.data.limit);

    const { results } = await db.prepare(sql).bind(...params).all<{ id: string; envelope: string }>();
    return c.json({
      // A type only some apps may receive is left out for every other reader; the cursor still moves past it.
      events: results.map((r) => JSON.parse(r.envelope) as EventEnvelope).filter((e) => mayReceiveEvent(reader, e.type)),
      next: results.length ? results[results.length - 1]!.id : (q.data.after ?? null),
    });
  });

  // ---- activity: the org's newest events, summaries only ------------------

  app.get("/v1/activity", requires("events:read"), async (c) => {
    const q = ActivityQuery.safeParse(c.req.query());
    if (!q.success) return c.json({ error: "limit must be 1..100" }, 400);
    // The summary is cut out in SQL: payload, dataref and actor id never leave the store on this route.
    // An event about a record the reader may not read (its audience, live or deleted) is left out, as the graph leaves the record out.
    const { results } = await db
      .prepare(
        `SELECT id, type, source,
                json_extract(envelope, '$.subject') AS subject,
                json_extract(envelope, '$.time') AS time,
                json_extract(envelope, '$.actortype') AS actortype,
                substr(json_extract(envelope, '$.traceparent'), 4, 32) AS traceId
         FROM events LEFT JOIN objects o ON o.orgid = events.orgid AND o.urn = json_extract(events.envelope, '$.subject')
         WHERE events.orgid = ?${RESTRICTED_SQL} AND ${READABLE_SQL} ORDER BY seq DESC LIMIT ?`,
      )
      .bind(c.get("claims").org.id, ...RESTRICTED_ARGS, ...readableArgs(readerOf(c.get("claims"))), q.data.limit)
      .all<Record<string, unknown>>();
    const activity: ActivityItem[] = [];
    for (const r of results) {
      const item = ActivityItem.safeParse({ ...r, subject: r.subject ?? null, traceId: r.traceId ?? null });
      if (item.success) activity.push(item.data);
    }
    return c.json({ activity });
  });

  // ---- the shared graph: cards and links, same scope as activity ----------

  app.get("/v1/objects/:urn", requires("events:read"), async (c) => {
    const urn = ObjectUrn.safeParse(c.req.param("urn"));
    if (!urn.success) return c.json({ error: "not an object urn" }, 400);
    const object = await readObject(db, c.get("claims").org.id, urn.data, readerOf(c.get("claims")));
    if (!object) return c.json({ error: "not found" }, 404);
    return c.json(object);
  });

  app.get("/v1/links", requires("events:read"), async (c) => {
    const q = LinksQuery.safeParse(c.req.query());
    if (!q.success) return c.json({ error: "invalid query", issues: q.error.issues }, 400);
    const { urn, direction, limit } = q.data;
    // A cursor belongs to one direction's order, so it is only accepted with that direction.
    let after: [string, string] | null = null;
    if (q.data.after) {
      if (direction === "both") return c.json({ error: "after needs direction outgoing or incoming" }, 400);
      after = decodeCursor(q.data.after);
      if (!after) return c.json({ error: "invalid cursor" }, 400);
    }
    const orgid = c.get("claims").org.id;
    const reader = readerOf(c.get("claims"));
    // A record the reader may not read has no links for them: the same answer as a record the graph does not hold.
    if ((await hiddenAmong(db, orgid, [urn], reader)).size) return c.json({ error: "not found" }, 404);
    const body: Record<string, unknown> = { urn };
    const next: Record<string, string | null> = {};
    for (const d of ["outgoing", "incoming"] as const) {
      if (direction !== "both" && direction !== d) continue;
      const page = await readLinks(db, orgid, urn, d, limit, after, reader);
      // The gateway shows the other record's card when present and
      // otherwise the publisher's hint. Keep the same links and cursors.
      body[d] = q.data.view === "related" ? page.links.map(({ rel, urn, is, title, object, time }) => ({
        rel, urn, ...(object ? { object } : { ...(is ? { is } : {}), ...(title ? { title } : {}) }), time,
      })) : page.links;
      next[d] = page.next;
    }
    return c.json({ ...body, next });
  });

  // ---- the Graph: the shared graph read as nodes (ADR 0067), same scope ----

  app.get("/v1/graph/nodes/:urn", requires("events:read"), async (c) => {
    const urn = ObjectUrn.safeParse(c.req.param("urn"));
    if (!urn.success) return c.json({ error: "not an object urn" }, 400);
    const node = await readNodeView(db, c.get("claims").org.id, urn.data, readerOf(c.get("claims")));
    if (!node) return c.json({ error: "not found" }, 404);
    return c.json(node);
  });

  app.get("/v1/graph/neighbours", requires("events:read"), async (c) => {
    const q = NeighboursQuery.safeParse(c.req.query());
    if (!q.success) return c.json({ error: "invalid query", issues: q.error.issues }, 400);
    const around = await readNeighbours(db, c.get("claims").org.id, q.data.urn, q.data.depth, q.data.limit, readerOf(c.get("claims")));
    if (!around) return c.json({ error: "not found" }, 404);
    return c.json(q.data.view === "brief" ? forBrief(around) : around);
  });

  app.get("/v1/graph/search", requires("events:read"), async (c) => {
    const q = GraphSearchQuery.safeParse(c.req.query());
    if (!q.success) return c.json({ error: "invalid query", issues: q.error.issues }, 400);
    const nodes = await searchNodes(db, c.get("claims").org.id, {
      ...(q.data.is ? { is: q.data.is } : {}),
      ...(q.data.app ? { app: q.data.app } : {}),
      ...(q.data.q ? { text: q.data.q } : {}),
      limit: q.data.limit,
    }, readerOf(c.get("claims")));
    return c.json({ nodes });
  });

  // ---- the fitness ledger: each agent's track record (ADR 0068), same scope ----

  app.get("/v1/fitness/agents", requires("events:read"), async (c) => {
    const q = FitnessQuery.safeParse(c.req.query());
    if (!q.success) return c.json({ error: "invalid query", issues: q.error.issues }, 400);
    return c.json(await readFitnessRanking(db, c.get("claims").org.id, q.data.days, q.data.limit, clock(), readerOf(c.get("claims"))));
  });

  app.get("/v1/fitness/agents/:urn", requires("events:read"), async (c) => {
    const urn = ObjectUrn.safeParse(c.req.param("urn"));
    if (!urn.success) return c.json({ error: "not an object urn" }, 400);
    const q = FitnessQuery.safeParse(c.req.query());
    if (!q.success) return c.json({ error: "invalid query", issues: q.error.issues }, 400);
    const entry = await readAgentFitness(db, c.get("claims").org.id, urn.data, q.data.days, clock(), readerOf(c.get("claims")));
    if (!entry) return c.json({ error: "not found" }, 404);
    return c.json(entry);
  });

  // ---- the agent registry and holds (ADR 0055) -----------------------------

  registryRoutes(app, { db, queue: deps.queue, clock, requires, readJson });

  // ---- webhook subscriptions (per org + app) -----------------------------

  webhookRoutes(app, { db, clock, requires, managing, installed, secretKey: () => deps.secretKey(),
    get quietTimers() { return deps.quietTimers; } });

  app.post("/v1/subscriptions", requires("events:subscribe"), managing, async (c) => {
    const claims = c.get("claims");
    const body = SubscriptionBody.safeParse(await readJson(c));
    if (!body.success) return c.json({ error: "body must be {filter, endpoint, quiet?}", issues: body.error.issues }, 400);
    if (body.data.quiet && !deps.quietTimers) return c.json({ error: "quiet watches are not configured" }, 503);
    const endpoint = checkWebhookEndpoint(body.data.endpoint);
    if (!endpoint.ok) return c.json({ error: endpoint.reason }, 400);
    // Least privilege, first-party apps included: only types the manifest declares and the workspace granted at install.
    const grant = await installed(c);
    if (grant instanceof Response) return grant;
    if (!grantCovers(grant, body.data.filter)) return notGranted(c, claims.app, body.data.filter, grant);

    const count = await db
      .prepare("SELECT count(*) AS n FROM subscriptions INDEXED BY live_app_subscriptions WHERE orgid = ? AND app = ? AND disabled_at IS NULL")
      .bind(claims.org.id, claims.app)
      .first<{ n: number }>();
    if ((count?.n ?? 0) >= MAX_SUBSCRIPTIONS_PER_APP) return c.json({ error: "subscription limit reached" }, 409);

    let key;
    try {
      key = await issueSecret(await deps.secretKey(), claims.org.id);
    } catch (err) {
      log.error("webhook secret key unavailable", errorFields(err));
      return c.json({ error: "webhook secrets are not configured" }, 503);
    }
    const { id, secret, sealed } = key;
    const createdAt = clock();
    const quiet = body.data.quiet;
    // Armed before the row exists, so a subscription is never live with a watch that has no timer. A timer
    // whose row was never written finds nothing when it fires and ends itself.
    if (quiet) {
      try {
        await deps.quietTimers!.arm({ orgid: claims.org.id, subscriptionId: id, afterSeconds: quiet.after_seconds, at: createdAt });
      } catch (err) {
        log.error("quiet timer unavailable", errorFields(err));
        return c.json({ error: "quiet watches are unavailable; try again" }, 503);
      }
    }
    const registration = await db.prepare(
      `INSERT INTO subscriptions (orgid, app, id, filter, endpoint, secret, created_at, quiet)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8 WHERE ${liveRoom}`,
    ).bind(claims.org.id, claims.app, id, body.data.filter, endpoint.url.toString(), sealed, createdAt, quiet ? JSON.stringify(quiet) : null).run();
    if (!registration.meta.changes) {
      if (quiet) await disarmQuietly(deps.quietTimers, claims.org.id, id);
      return c.json({ error: "subscription limit reached" }, 409);
    }
    c.header("cache-control", "no-store");
    // The secret is returned once; it is never listed again.
    return c.json({ id, filter: body.data.filter, endpoint: endpoint.url.toString(), secret, createdAt, ...(quiet ? { quiet } : {}) }, 201);
  });

  // Active subscriptions, and the ones the bus turned off (failing, uninstalled, not granted) so the app can see why
  // and enable them again. Ones the app deleted are gone.
  app.get("/v1/subscriptions", requires("events:subscribe"), managing, async (c) => {
    const claims = c.get("claims");
    const { results } = await db
      .prepare(
        `SELECT ${SUBSCRIPTION_COLUMNS} FROM subscriptions
         WHERE orgid = ? AND app = ? AND (disabled_at IS NULL OR disabled_reason IN ${ENABLEABLE_SQL}) ORDER BY created_at`,
      )
      .bind(claims.org.id, claims.app)
      .all<SubscriptionRow>();
    const held = await heldCounts(db, claims.org.id);
    return c.json({ subscriptions: results.map((r) => subscriptionView(r, held.get(r.id))) });
  });

  app.delete("/v1/subscriptions/:id", requires("events:subscribe"), managing, async (c) => {
    const claims = c.get("claims");
    const r = await db
      .prepare(
        `UPDATE subscriptions SET disabled_at = COALESCE(disabled_at, ?), disabled_reason = 'unsubscribed', secret = ''
         WHERE id = ? AND orgid = ? AND app = ? AND (disabled_at IS NULL OR disabled_reason IN ${ENABLEABLE_SQL})
           AND (webhook_installation IS NULL OR webhook_installation = ?)`,
      )
      .bind(clock(), c.req.param("id"), claims.org.id, claims.app, installationRef(machineLifetime(c)))
      .run();
    if (!r.meta.changes) return c.json({ error: "not found" }, 404);
    await disarmQuietly(deps.quietTimers, claims.org.id, c.req.param("id") ?? "");
    return c.body(null, 204);
  });

  // Turning a subscription back on is always an explicit call, with the same checks as creating it.
  app.post("/v1/subscriptions/:id/enable", requires("events:subscribe"), managing, async (c) => {
    const claims = c.get("claims");
    const row = await db
      .prepare(`SELECT ${SUBSCRIPTION_COLUMNS} FROM subscriptions WHERE id = ? AND orgid = ? AND app = ?`)
      .bind(c.req.param("id"), claims.org.id, claims.app)
      .first<SubscriptionRow>();
    if (!row || (row.disabledAt !== null && !isEnableable(row.disabledReason))) return c.json({ error: "not found" }, 404);
    let grant: InstallationGrant | Response | undefined;
    if (row.instance !== null) {
      if (row.instance !== installationRef(machineLifetime(c))) return c.json({ error: "different installation" }, 403);
      grant = await installed(c);
      if (grant instanceof Response) return grant;
      if (!grantCovers(grant, row.filter, row.instance)) return c.json({ error: "webhook not granted" }, 403);
    }
    if (row.disabledAt === null) {
      // Paused: the app says its endpoint is back. Resume now rather than wait for the probe.
      if (row.pausedUntil !== null) {
        await resume(db, deps.queue, claims.org.id, row.id, clock(), capFor(claims.org.id));
        const held = await heldCounts(db, claims.org.id);
        return c.json(subscriptionView({ ...row, pausedUntil: null }, held.get(row.id)));
      }
      return c.json(subscriptionView(row));
    }
    grant ??= await installed(c);
    if (grant instanceof Response) return grant;
    if (!grantCovers(grant, row.filter)) return notGranted(c, claims.app, row.filter, grant);
    const count = await db
      .prepare("SELECT count(*) AS n FROM subscriptions INDEXED BY live_app_subscriptions WHERE orgid = ? AND app = ? AND disabled_at IS NULL")
      .bind(claims.org.id, claims.app)
      .first<{ n: number }>();
    if ((count?.n ?? 0) >= MAX_SUBSCRIPTIONS_PER_APP) return c.json({ error: "subscription limit reached" }, 409);
    // Off, it watched nothing: its window starts again now, armed before it is back on (as at creation).
    const watch = quietOf(row);
    if (watch) {
      if (!deps.quietTimers) return c.json({ error: "quiet watches are not configured" }, 503);
      await deps.quietTimers.arm({ orgid: claims.org.id, subscriptionId: row.id, afterSeconds: watch.after_seconds, at: clock() });
    }
    const enabled = await db
      .prepare(
        `UPDATE subscriptions SET disabled_at = NULL, disabled_reason = NULL, consecutive_failures = 0, failing_since = NULL,
                paused_until = NULL, pause_count = 0, probe_claim = ''
         WHERE orgid = ?1 AND app = ?2 AND id = ?3 AND disabled_at IS NOT NULL AND disabled_reason IN ${ENABLEABLE_SQL}
           AND ${liveRoom}`,
      )
      .bind(claims.org.id, claims.app, row.id)
      .run();
    if (!enabled.meta.changes) return c.json({ error: "subscription changed or limit reached" }, 409);
    return c.json(subscriptionView({ ...row, disabledAt: null, disabledReason: null, consecutiveFailures: 0, pausedUntil: null }));
  });

  // ---- failed deliveries: the dead letters of the calling app's subscriptions ----

  app.get("/v1/failed-deliveries", requires("events:subscribe"), managing, async (c) => {
    const claims = c.get("claims");
    const q = FailuresQuery.safeParse(c.req.query());
    if (!q.success) return c.json({ error: "invalid query", issues: q.error.issues }, 400);
    let sql = `SELECT d.seq, d.subscription_id AS subscriptionId, d.event_id AS eventId, e.type, d.attempts, d.status, d.error,
                      d.failed_at AS failedAt, d.redelivered_at AS redeliveredAt
               FROM dead_letters d
               JOIN subscriptions s ON s.id = d.subscription_id AND s.orgid = d.orgid
               LEFT JOIN events e ON e.orgid = d.orgid AND e.id = d.event_id
               WHERE d.orgid = ? AND s.app = ? AND d.seq > ?`;
    const params: (string | number)[] = [claims.org.id, claims.app, q.data.after ? Number(q.data.after.slice(3)) : 0];
    if (q.data.subscription) {
      sql += " AND d.subscription_id = ?";
      params.push(q.data.subscription);
    }
    sql += " ORDER BY d.seq LIMIT ?";
    params.push(q.data.limit);
    const { results } = await db.prepare(sql).bind(...params).all<{ seq: number } & Record<string, unknown>>();
    const failures = results.map(({ seq, ...r }) => ({ id: `dl_${seq}`, ...r }));
    return c.json({ failures, next: results.length === q.data.limit ? failures[failures.length - 1]!.id : null });
  });

  /**
   * Enqueue a fresh delivery, with its full retries, for dead letters of the
   * caller's app: one by id, or up to REDELIVER_BATCH of a subscription's not
   * yet redelivered. The subscription must be active and still granted.
   */
  const redeliver = async (c: Context<Env>, where: { seq: number } | { subscriptionId: string }) => {
    const claims = c.get("claims");
    let sql = `SELECT d.seq, d.subscription_id AS subscriptionId, d.event_id AS eventId, s.filter, s.webhook_installation AS instance, s.disabled_at AS disabledAt
               FROM dead_letters d JOIN subscriptions s ON s.id = d.subscription_id AND s.orgid = d.orgid
               WHERE d.orgid = ? AND s.app = ? AND (s.disabled_at IS NULL OR s.disabled_reason IN ${ENABLEABLE_SQL})`;
    const params: (string | number)[] = [claims.org.id, claims.app];
    let sub: SubscriptionRow | null = null;
    if ("seq" in where) {
      sql += " AND d.seq = ?";
      params.push(where.seq);
    } else {
      sub = await db
        .prepare(`SELECT ${SUBSCRIPTION_COLUMNS} FROM subscriptions WHERE id = ? AND orgid = ? AND app = ?`)
        .bind(where.subscriptionId, claims.org.id, claims.app)
        .first<SubscriptionRow>();
      if (!sub || (sub.disabledAt !== null && !isEnableable(sub.disabledReason))) return c.json({ error: "not found" }, 404);
      sql += " AND d.subscription_id = ? AND d.redelivered_at IS NULL ORDER BY d.seq LIMIT ?";
      params.push(sub.id, REDELIVER_BATCH);
    }
    const { results } = await db
      .prepare(sql)
      .bind(...params)
      .all<{ seq: number; subscriptionId: string; eventId: string; filter: string; instance: string | null; disabledAt: number | null }>();
    if ("seq" in where && !results.length) return c.json({ error: "not found" }, 404);
    const filter = sub?.filter ?? results[0]?.filter;
    if ((sub?.disabledAt ?? results[0]?.disabledAt ?? null) !== null) return c.json({ error: "the subscription is disabled; enable it first" }, 409);
    const grant = await installed(c);
    if (grant instanceof Response) return grant;
    const instance = sub?.instance ?? results[0]?.instance ?? null;
    if (instance !== null && (instance !== installationRef(machineLifetime(c)) || instance !== installationRef(grant.installation))) {
      return c.json({ error: "different installation" }, 403);
    }
    if (filter && !grantCovers(grant, filter, instance)) return notGranted(c, claims.app, filter, grant);
    if (!results.length) return c.json({ redelivered: [] }, 202);
    const now = clock();
    const id = results[0]!.subscriptionId;
    const ids = await replayWebhooks(
      db, deps.queue, { orgid: claims.org.id, app: claims.app, subscriptionId: id, among: results.map(r => r.seq) },
      queued => auditRedelivery(db, claims, { kind: "subscription", id }, { queued }, now),
      capFor(claims.org.id), now,
    );
    if (ids.length) {
      log.info("dead letters redelivered", { event: "events.redelivered", org: claims.org.id, app: claims.app,
        subscription: id, count: ids.length });
    }
    return c.json({ redelivered: ids }, 202);
  };

  app.post("/v1/failed-deliveries/:id/redeliver", requires("events:subscribe"), managing, async (c) => {
    const m = /^dl_(\d{1,15})$/.exec(c.req.param("id") ?? "");
    if (!m) return c.json({ error: "not found" }, 404);
    return redeliver(c, { seq: Number(m[1]) });
  });

  app.post("/v1/subscriptions/:id/redeliver", requires("events:subscribe"), managing, (c) => redeliver(c, { subscriptionId: c.req.param("id") ?? "" }));

  // ---- pull consumers (ADR 0024) ------------------------------------------

  consumerRoutes(app, { db, clock, requires, managing, consuming, installed, notGranted, audit: auditRedelivery });

  // ---- consent grants (org admins) ---------------------------------------

  const requireOrgAdmin = async (c: Context<Env>, next: () => Promise<void>) => {
    const role = c.get("claims").org.role;
    if (role !== "owner" && role !== "admin") return c.json({ error: "org admin required" }, 403);
    await next();
  };

  app.post("/v1/consents", requires("org:admin"), requireOrgAdmin, async (c) => {
    const claims = c.get("claims");
    const body = ConsentBody.safeParse(await readJson(c));
    if (!body.success) return c.json({ error: "body must be {granteeOrgId, granteeApp, filter, expiresAt?}", issues: body.error.issues }, 400);
    if (body.data.granteeOrgId === claims.org.id) return c.json({ error: "an org needs no consent to publish into itself" }, 400);
    const grant = {
      id: `cns_${randomToken(16)}`,
      granteeOrgId: body.data.granteeOrgId,
      granteeApp: body.data.granteeApp,
      filter: body.data.filter,
      createdAt: Date.now(),
      expiresAt: body.data.expiresAt ? Date.parse(body.data.expiresAt) : null,
    };
    await db
      .prepare(
        "INSERT INTO consent_grants (id, orgid, grantee_org, grantee_app, filter, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(grant.id, claims.org.id, grant.granteeOrgId, grant.granteeApp, grant.filter, claims.sub, grant.createdAt, grant.expiresAt)
      .run();
    return c.json(grant, 201);
  });

  app.get("/v1/consents", requires("org:admin"), requireOrgAdmin, async (c) => {
    const { results } = await db
      .prepare(
        `SELECT id, grantee_org AS granteeOrgId, grantee_app AS granteeApp, filter, created_at AS createdAt,
                expires_at AS expiresAt, revoked_at AS revokedAt
         FROM consent_grants WHERE orgid = ? ORDER BY created_at`,
      )
      .bind(c.get("claims").org.id)
      .all();
    return c.json({ consents: results });
  });

  app.delete("/v1/consents/:id", requires("org:admin"), requireOrgAdmin, async (c) => {
    const r = await db
      .prepare("UPDATE consent_grants SET revoked_at = ? WHERE id = ? AND orgid = ? AND revoked_at IS NULL")
      .bind(Date.now(), c.req.param("id"), c.get("claims").org.id)
      .run();
    if (!r.meta.changes) return c.json({ error: "not found" }, 404);
    return c.body(null, 204);
  });

  // ---- realtime ----------------------------------------------------------

  app.post("/v1/realtime/token", requires("realtime:subscribe"), async (c) => {
    const claims = c.get("claims");
    const body = RealtimeBody.safeParse(await readJson(c));
    if (!body.success) return c.json({ error: "body must be {channels: [1..20]}", issues: body.error.issues }, 400);
    const foreign = body.data.channels.find((ch) => channelOrg(ch) !== claims.org.id);
    if (foreign) return c.json({ error: `channel ${foreign} is outside your org` }, 403);
    try {
      const token = await deps.realtime.issueSubscribeToken({
        orgId: claims.org.id,
        clientId: claims.sub,
        channels: body.data.channels,
        ttlSeconds: REALTIME_TOKEN_TTL_SECONDS,
      });
      return c.json(token);
    } catch (err) {
      log.error("realtime token failed", errorFields(err));
      return c.json({ error: "realtime unavailable" }, 503);
    }
  });

  app.notFound((c) => c.json({ error: "not found" }, 404));
  app.onError((err, c) => {
    if (c.req.path.startsWith("/v1/webhooks/")) {
      log.error("webhook registration unavailable");
      return c.json({ error: "webhook registration unavailable" }, 503, { "cache-control": "no-store" });
    }
    log.error("unhandled", errorFields(err));
    return c.json({ error: "internal error" }, 500);
  });

  return app;
}

/** The agent an app's machine token attached a verified agent token for: its Govern id and the token's org. */
export type VerifiedAgent = { id: string; orgId: string };

/**
 * The envelope's actor must be the principal the token speaks for (specs/events.md, "Actor"):
 *   user / agent  actorid is the acting principal, `act.sub` when an agent acts (RFC 8693), else `sub`,
 *                 and actortype matches its id prefix (usr_ / agt_).
 *   agent, from   only with the agent's own token attached (`agent`, verified by the caller):
 *   a machine     actorid is that token's agent id and the event is in that token's org.
 *   token
 *   system        actorid is the publishing app (the token's `app`), and only without `act`:
 *                 an agent may not hide behind the app. An installation's machine token
 *                 (client credentials: `sub` is the client id, org role `app`) can be this
 *                 with or without an agent token attached.
 */
export function actorMismatch(
  claims: BusClaims,
  e: Pick<EventEnvelope, "actortype" | "actorid" | "orgid">,
  agent?: VerifiedAgent,
): string | null {
  if (e.actortype === "system") {
    if (claims.act) return "a delegated token may not publish as system; the actor is the agent";
    return e.actorid === claims.app ? null : `a system actorid must be the publishing app ${claims.app}`;
  }
  if (claims.org.role === APP_ROLE) {
    if (e.actortype !== "agent") return `an app's machine token cannot publish as a ${e.actortype}`;
    if (!agent) return `an app's machine token publishes an agent actor only with that agent's token in the ${AGENT_TOKEN_HEADER} header`;
    if (e.actorid !== agent.id) return `actor must be agent ${agent.id}, the attached agent token's agent`;
    if (e.orgid !== agent.orgId) return "an agent actor's event must be in the agent token's workspace";
    return null;
  }
  const principal = claims.act?.sub ?? claims.sub;
  const type = principal.startsWith("agt_") ? "agent" : principal.startsWith("usr_") ? "user" : null;
  if (!type) return `token principal ${principal} cannot be an event actor`;
  if (e.actortype !== type || e.actorid !== principal) return `actor must be ${type} ${principal}, the token's acting principal`;
  return null;
}

const ENABLEABLE_SQL = `(${ENABLEABLE_REASONS.map((r) => `'${r}'`).join(", ")})`;
const SUBSCRIPTION_COLUMNS = `id, filter, endpoint, created_at AS createdAt, disabled_at AS disabledAt,
  disabled_reason AS disabledReason, consecutive_failures AS consecutiveFailures, paused_until AS pausedUntil, quiet, webhook_installation AS instance`;
type SubscriptionRow = {
  id: string;
  instance: string | null;
  filter: string;
  endpoint: string;
  createdAt: number;
  disabledAt: number | null;
  disabledReason: string | null;
  consecutiveFailures: number;
  pausedUntil: number | null;
  quiet: string | null;
};

/** The subscription's quiet watch, or null when it declares none (or the stored one no longer parses). */
function quietOf(r: { quiet: string | null }): QuietWatch | null {
  if (!r.quiet) return null;
  const w = QuietWatch.safeParse(JSON.parse(r.quiet));
  return w.success ? w.data : null;
}

function isEnableable(reason: string | null): boolean {
  return (ENABLEABLE_REASONS as readonly (string | null)[]).includes(reason);
}

/**
 * A subscription as its app sees it. `status` is `active`, `paused` (failing:
 * deliveries wait, a probe tests the endpoint at `pausedUntil`; ADR 0024) or
 * `disabled`. `lag` is the push side's lag signal: deliveries waiting for it
 * (paused, or over its in-flight cap), when the oldest was held, and how many
 * are in flight.
 */
function subscriptionView(r: SubscriptionRow, lag: PushLag = { held: 0, oldestHeldAt: null, inFlight: 0 }) {
  return {
    id: r.id,
    filter: r.filter,
    endpoint: r.endpoint,
    createdAt: r.createdAt,
    status: r.disabledAt !== null ? "disabled" : r.pausedUntil !== null ? "paused" : "active",
    disabledAt: r.disabledAt,
    disabledReason: r.disabledAt === null ? null : (r.disabledReason as DisabledReason),
    consecutiveFailures: r.consecutiveFailures,
    pausedUntil: r.disabledAt === null ? r.pausedUntil : null,
    ...(quietOf(r) ? { quiet: quietOf(r) } : {}),
    lag,
  };
}

/**
 * The audit row for a redelivery (`redelivery_audit`, append-only): who asked
 * (the token's subject and, when an agent acted for it, the agent), for which
 * target and which dead letters, under which trace. Goes in the batch that
 * marks the dead letters redelivered. A webhook replay supplies the query
 * for the failures admitted to the queue. Pull uses the dead letters among
 * `among` still eligible under this batch's position token. Audit before marking
 * in the same transaction. A request that marked none writes no row.
 */
export type AuditRedelivery = (
  db: D1Database,
  claims: BusClaims,
  target: { kind: "subscription" | "consumer"; id: string },
  deadLetters: { queued: ReplaySelection } | { positionToken: string; among: number[] },
  now: number,
) => D1PreparedStatement;

export const auditRedelivery: AuditRedelivery = (db, claims, target, deadLetters, now) => {
  const trace = currentTrace()?.traceId ?? null;
  const who = [claims.org.id, claims.app, target.kind, target.id, claims.sub, claims.act?.sub ?? null] as const;
  if ("queued" in deadLetters) {
    const { sql, params } = deadLetters.queued;
    return db.prepare(
      `INSERT INTO redelivery_audit (orgid, app, target_kind, target_id, principal, actor, dead_letters, trace_id, at)
       SELECT ?, ?, ?, ?, ?, ?, json_group_array('dl_' || seq), ?, ? FROM (${sql}) HAVING count(*) > 0`,
    ).bind(...who, trace, now, ...params);
  }
  return db
    .prepare(
      `INSERT INTO redelivery_audit (orgid, app, target_kind, target_id, principal, actor, dead_letters, trace_id, at)
       SELECT ?, ?, ?, ?, ?, ?, json_group_array('dl_' || seq), ?, ? FROM
         (SELECT seq FROM dead_letters WHERE orgid = ? AND subscription_id = ? AND redelivered_at IS NULL
           AND EXISTS (SELECT 1 FROM consumers WHERE id = dead_letters.subscription_id AND position_token = ?)
           AND seq IN (SELECT value FROM json_each(?)) ORDER BY seq)
       HAVING count(*) > 0`,
    )
    .bind(...who, trace, now, claims.org.id, target.id, deadLetters.positionToken, JSON.stringify(deadLetters.among));
};

/** The refusal when a filter lies outside the grant: names the filter and what was granted. */
function notGranted(c: Context<Env>, app: string, filter: string, grant: InstallationGrant): Response {
  const granted = grant.subscribes.length ? grant.subscribes.join(", ") : "no event types";
  return c.json(
    {
      error: `${app} may not receive ${filter}: subscribe only to types the app's manifest declares and this workspace granted at install (${granted})`,
      granted: grant.subscribes,
    },
    403,
  );
}

async function consentAllows(db: D1Database, claims: BusClaims, e: EventEnvelope, now: number): Promise<boolean> {
  if (!e.consentid) return false;
  const grant = await db
    .prepare(
      `SELECT filter FROM consent_grants
       WHERE id = ? AND orgid = ? AND grantee_org = ? AND grantee_app = ?
         AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`,
    )
    .bind(e.consentid, e.orgid, claims.org.id, claims.app, now)
    .first<{ filter: string }>();
  return !!grant && matchesFilter(grant.filter, e.type);
}

async function readJson(c: Context<Env>): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}

function randomToken(bytes: number): string {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}
