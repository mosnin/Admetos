import type { DBAdapter, GenericEndpointContext } from "better-auth";
import { createJwk, type JwtOptions } from "better-auth/plugins/jwt";
import { ACCOUNTS_EVENT_TYPES, accountsUrn } from "@admetos/contracts";
import { sql } from "kysely";
import { createLogger, errorFields } from "@admetos/sdk/trace";
import type { BusPublisher, OutboxOrg } from "./outbox.js";
import { queryMeter, withQueryMeter } from "./queries.js";
import type { Security } from "./security.js";

/**
 * The issuer's signing keys (ADR 0028 #8). They change in one place: the
 * operator's rotation on /operator/keys, which is audited. The jwt plugin
 * never rotates on its own (no `rotationInterval`); it mints a key only when
 * the table holds no live one, which is a fresh deployment's first token.
 *
 * A rotation adds a key and makes it current, and stops signing with the old
 * one at once. The old key stays in the JWKS for `KEY_RETENTION_SECONDS`, the
 * longest lifetime of anything it signed plus the verifiers' clock tolerance,
 * so every token it signed verifies until that token has expired. After that
 * the JWKS leaves it out (the plugin's `gracePeriod`), and the cron deletes the
 * row, private half included.
 */

/** ID tokens: the longest-lived thing this issuer signs. Set explicitly in auth.ts (the provider's default). */
export const ID_TOKEN_TTL_SECONDS = 10 * 3600;
/** Access tokens for an app (auth.ts `accessTokenExpiresIn`) and the jwt plugin's session JWT (its 15 minute default). */
const ACCESS_TOKEN_TTL_SECONDS = 900;
/** How far past `exp` a verifier still accepts a token (@admetos/sdk `clockTolerance`). */
export const KEY_SKEW_SECONDS = 30;
/** How long a rotated-out key stays published. Every other signed token (machine, agent, exchange, logout) lives 300s or less. */
export const KEY_RETENTION_SECONDS = Math.max(ID_TOKEN_TTL_SECONDS, ACCESS_TOKEN_TTL_SECONDS) + KEY_SKEW_SECONDS;

export const JWKS_OPTIONS = {
  keyPairConfig: { alg: "ES256" },
  jwksPath: "/.well-known/jwks.json",
  gracePeriod: KEY_RETENTION_SECONDS,
} satisfies NonNullable<JwtOptions["jwks"]>;

type Adapter = Pick<DBAdapter, "findMany" | "deleteMany">;

interface KeyRow {
  id: string;
  createdAt: Date;
  expiresAt?: Date | null;
}

export interface SigningKey {
  kid: string;
  createdAt: Date;
  /** Absent: the current key. Set: rotated out, published until `retiresAt`. */
  rotatedAt?: Date;
  retiresAt?: Date;
}

function toDate(v: Date | string | number | null | undefined): Date | undefined {
  if (v === null || v === undefined) return undefined;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/** The keys the JWKS publishes, newest first. */
export async function listSigningKeys(db: Adapter, now = Date.now()): Promise<SigningKey[]> {
  const rows = await db.findMany<KeyRow>({ model: "jwks" });
  return rows
    .map((r) => {
      const createdAt = toDate(r.createdAt) ?? new Date(0);
      const rotatedAt = toDate(r.expiresAt);
      return rotatedAt
        ? { kid: r.id, createdAt, rotatedAt, retiresAt: new Date(rotatedAt.getTime() + KEY_RETENTION_SECONDS * 1000) }
        : { kid: r.id, createdAt };
    })
    .filter((k) => !k.retiresAt || k.retiresAt.getTime() > now)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}

/**
 * Add a key and make it the only one that signs; the keys it replaces stop
 * signing now and stay published for `KEY_RETENTION_SECONDS`. Only keys older
 * than the new one are rotated out, so two rotations at once leave the newer
 * key current rather than none. Audited as `signing_key.rotated`.
 */
export async function rotateSigningKey(
  /** The auth context: its adapter, and the secret the private half is encrypted with. */
  context: { adapter: Pick<DBAdapter, "findMany" | "update">; secretConfig: unknown },
  security: Security,
  by: string,
  now = new Date(),
): Promise<{ previous: string[]; current: string }> {
  const db = context.adapter;
  const created = await createJwk({ context } as unknown as GenericEndpointContext, { jwks: JWKS_OPTIONS });
  const createdAt = toDate(created.createdAt) ?? now;
  const previous: string[] = [];
  for (const row of await db.findMany<KeyRow>({ model: "jwks" })) {
    if (row.id === created.id || row.expiresAt) continue;
    if ((toDate(row.createdAt)?.getTime() ?? 0) > createdAt.getTime()) continue;
    await db.update({ model: "jwks", where: [{ field: "id", value: row.id }], update: { expiresAt: now } });
    previous.push(row.id);
  }
  await security.audit.record({
    action: "signing_key.rotated",
    actorType: "operator",
    actorId: by,
    target: created.id,
    detail: { previousKid: previous.join(" ") || null, newKid: created.id },
  });
  return { previous, current: created.id };
}

/** Delete keys whose retention has passed. They are already out of the JWKS; this removes the private half. */
export async function pruneRetiredKeys(db: Adapter, now = Date.now()): Promise<number> {
  const before = new Date(now - KEY_RETENTION_SECONDS * 1000);
  const rows = await db.findMany<KeyRow>({ model: "jwks", where: [{ field: "expiresAt", operator: "lt", value: before }] });
  if (!rows.length) return 0;
  await db.deleteMany({ model: "jwks", where: [{ field: "id", operator: "in", value: rows.map((r) => r.id) }] });
  return rows.length;
}

/** At most this many ids in one `in (...)`: D1 binds at most 100 parameters a statement. */
const ID_CHUNK = 50;

const log = createLogger("accounts");

/** Longest reason kept in the audit row. */
export const RETIRE_REASON_MAX = 200;
/** Rows one retirement step touches at most: workspaces announced to, refresh tokens revoked, or sessions ended. */
export const RETIRE_STEP_ROWS = ID_CHUNK;
/**
 * D1 queries the invocation may have spent before a drive stops stepping
 * (queries.ts). Counted from the start of the invocation, so the request or
 * cron work before the drive counts too. Half of D1's 1,000: the other half is
 * headroom for a step that costs more than expected and for what the
 * invocation does after the drive (the cron's outbox drain and retention).
 */
export const RETIRE_QUERY_BUDGET = 500;
/**
 * Queries a step of revoked tokens or ended sessions may make, with the
 * progress write after it and the lease's release. A drive starts another step
 * only when this many are left in the budget. Ending 50 sessions makes about
 * seven: read them, revoke their tokens, read and delete their apps' rows,
 * read those apps, look up the signing key, delete the sessions.
 */
export const RETIRE_STEP_QUERIES = 12;
/** Queries announcing to one more workspace makes: its outbox row, its bus token's signing key, marking it sent. */
const ANNOUNCE_QUERIES_PER_ORG = 3;
/** How long a drive holds a retirement before another may take it over (a crashed drive's lease runs out). */
export const RETIRE_LEASE_MS = 60_000;
/** How long one drive keeps stepping: inside the 30 seconds Workers give work after a response. */
export const RETIRE_DRIVE_MS = 20_000;
/** How long a finished retirement stays on /operator/keys, and its row in the table (retention.ts). */
export const RETIREMENT_SHOWN_MS = 24 * 3600 * 1000;
export const RETIREMENT_KEPT_MS = 30 * 24 * 3600 * 1000;

export type RetireOutcome = { retired: true; sessions: number } | { retired: false; problem: "not_found" | "current" };

type Phase = "announce" | "refresh" | "sessions" | "done";

interface RetirementRow {
  kid: string;
  windowFrom: number;
  windowTo: number;
  sessions: number;
  phase: Phase;
  orgCursor: string | null;
  finishedAt: number | null;
}

type RetireDb = Pick<DBAdapter, "findOne" | "findMany" | "count" | "updateMany" | "deleteMany">;

/** Sessions alive at any time while the key was current (from its creation to its rotation). */
function sessionWindow(job: Pick<RetirementRow, "windowFrom" | "windowTo">) {
  return [
    { field: "createdAt", operator: "lte" as const, value: new Date(Number(job.windowTo)) },
    { field: "expiresAt", operator: "gte" as const, value: new Date(Number(job.windowFrom)) },
  ];
}

/**
 * Retire a rotated-out key at once, for a key that may be in the wrong hands.
 * In the request: its row is deleted, so the JWKS stops publishing it on the
 * next request and nothing it signed verifies here; the sessions to end are
 * counted; a retirement row records the work; and it is audited as
 * `signing_key.retired`. The current key cannot be retired: rotate first.
 *
 * The rest is `driveRetirements`, after the response and from the cron, in
 * steps of at most `RETIRE_STEP_ROWS` rows, bounded by D1 queries, that can
 * stop anywhere and resume:
 * 1. announce: `signing_key.retired` (the kid only) to every workspace, so
 *    products using `forgetRetiredKey` refuse the kid without waiting for their
 *    cached JWKS to expire;
 * 2. refresh: revoke every refresh token issued while it was current;
 * 3. sessions: end every session alive at any time while it was current (a
 *    session older than the key could still have had tokens signed by it):
 *    revoke its refresh tokens, send its back-channel logout (signed with the
 *    current key), and delete it.
 */
export async function retireSigningKey(
  db: RetireDb,
  security: Security,
  input: { kid: string; by: string; reason: string },
  now = new Date(),
): Promise<RetireOutcome> {
  const row = await db.findOne<KeyRow>({ model: "jwks", where: [{ field: "id", value: input.kid }] });
  if (!row) return { retired: false, problem: "not_found" };
  const to = toDate(row.expiresAt);
  if (!to) return { retired: false, problem: "current" };
  const from = toDate(row.createdAt) ?? new Date(0);
  await db.deleteMany({ model: "jwks", where: [{ field: "id", value: input.kid }] });

  const window = { windowFrom: from.getTime(), windowTo: to.getTime() };
  const sessions = await db.count({ model: "session", where: sessionWindow(window) });
  await sql`
    insert into "signingKeyRetirement" ("kid", "windowFrom", "windowTo", "sessions", "phase", "startedAt")
    values (${input.kid}, ${window.windowFrom}, ${window.windowTo}, ${sessions}, ${"announce"}, ${now.getTime()})
    on conflict ("kid") do nothing`.execute(security.db);
  await security.audit.record({
    action: "signing_key.retired",
    actorType: "operator",
    actorId: input.by,
    target: input.kid,
    detail: { reason: input.reason.slice(0, RETIRE_REASON_MAX), sessions },
  });
  return { retired: true, sessions };
}

export interface RetirementProgress {
  kid: string;
  /** Sessions to end, counted when the key was retired. */
  sessions: number;
  /** Of those, how many are gone. */
  ended: number;
  done: boolean;
}

/** Retirements still running, and those finished in the last day, newest first. */
export async function retirementProgress(db: Pick<DBAdapter, "count">, security: Security, now = Date.now()): Promise<RetirementProgress[]> {
  const { rows } = await sql<RetirementRow>`
    select "kid", "windowFrom", "windowTo", "sessions", "phase", "orgCursor", "finishedAt" from "signingKeyRetirement"
     where "finishedAt" is null or "finishedAt" > ${now - RETIREMENT_SHOWN_MS} order by "startedAt" desc`.execute(security.db);
  return Promise.all(
    rows.map(async (job) => {
      const total = Number(job.sessions);
      const done = job.finishedAt !== null;
      const left = done ? 0 : await db.count({ model: "session", where: sessionWindow(job) });
      return { kid: job.kid, sessions: total, ended: Math.max(0, total - left), done };
    }),
  );
}

export interface DriveOptions {
  /** Ends sessions' apps' sign-ins: their back-channel logouts (auth.ts `endSessions`). */
  endSessions: (sessions: { id: string; userId: string }[]) => Promise<void>;
  /** Where the announcement goes now; without it the cron's outbox drain sends it. */
  bus?: BusPublisher;
  /** When the drive starts, for its leases (tests move it). Default: now. */
  now?: number;
  /** Stop stepping after this long; the next drive resumes. */
  budgetMs?: number;
  /** Stop stepping once the invocation has made this many D1 queries (queries.ts); the next drive resumes. */
  queryBudget?: number;
}

/**
 * Carry every unfinished retirement forward (see `retireSigningKey`). Each
 * retirement is taken with a lease by a conditional update, so two drives
 * never step the same one; a drive that dies keeps its lease until it runs
 * out, and the next drive after that resumes from what the tables say.
 *
 * A drive is bounded by D1 queries as well as time: it counts every statement
 * the invocation has sent (queries.ts) and starts a step only while
 * `RETIRE_STEP_QUERIES` more fit under `queryBudget`, then hands the lease
 * back. Its first step always runs, whatever is left, so every drive moves
 * the work on: a step costs a few queries, well inside the headroom between
 * the budget and D1's limit. Where it got to is written after every step
 * (the phase, and the last workspace announced to); revoked tokens and ended
 * sessions are their own record, as they no longer match.
 *
 * Every step is idempotent: an announcement has a fixed id per workspace (the
 * outbox and the bus ignore a second one), a revoked token is not revoked
 * again, and a session's back-channel logout is sent at most once, because
 * its record of apps is deleted before the logout goes out. A step that dies
 * part way, at D1's limit or with its isolate, is resumed by a later drive
 * without a second logout. Returns the kids finished.
 */
export async function driveRetirements(db: RetireDb, security: Security, opts: DriveOptions): Promise<string[]> {
  // Outside an invocation's meter (a test, Node) the drive counts on its own.
  return queryMeter() ? drive(db, security, opts) : withQueryMeter(() => drive(db, security, opts));
}

async function drive(db: RetireDb, security: Security, opts: DriveOptions): Promise<string[]> {
  const meter = queryMeter()!;
  const started = Date.now();
  const now = opts.now ?? started;
  /** The drive's clock: `now`, moving on as the drive runs. */
  const clock = () => now + (Date.now() - started);
  const until = started + (opts.budgetMs ?? RETIRE_DRIVE_MS);
  const budget = opts.queryBudget ?? RETIRE_QUERY_BUDGET;
  /** Whether another step may start: always the drive's first, then while time and queries are left. */
  let stepped = false;
  const mayStep = () => !stepped || (Date.now() < until && meter.used() + RETIRE_STEP_QUERIES <= budget);
  const { rows } = await sql<RetirementRow>`
    select "kid", "windowFrom", "windowTo", "sessions", "phase", "orgCursor", "finishedAt" from "signingKeyRetirement"
     where "finishedAt" is null order by "startedAt"`.execute(security.db);
  const finished: string[] = [];
  for (const job of rows) {
    if (!mayStep()) break;
    const at = clock();
    const claimed = await sql`
      update "signingKeyRetirement" set "leaseUntil" = ${at + RETIRE_LEASE_MS}
       where "kid" = ${job.kid} and "finishedAt" is null and ("leaseUntil" is null or "leaseUntil" <= ${at})`.execute(security.db);
    if (Number(claimed.numAffectedRows ?? 0) !== 1) continue;
    let phase = job.phase;
    while (phase !== "done" && mayStep()) {
      // Room for this step: what the budget has left, less this step's progress write and the release after it.
      phase = await step(db, security, job, phase, budget - meter.used() - 2, opts);
      stepped = true;
      await sql`
        update "signingKeyRetirement" set "phase" = ${phase}, "orgCursor" = ${job.orgCursor}, "leaseUntil" = ${clock() + RETIRE_LEASE_MS},
               "finishedAt" = ${phase === "done" ? clock() : null}
         where "kid" = ${job.kid}`.execute(security.db);
    }
    if (phase === "done") finished.push(job.kid);
    // Out of time or queries: hand it back now rather than when the lease runs out.
    else await sql`update "signingKeyRetirement" set "leaseUntil" = null where "kid" = ${job.kid}`.execute(security.db);
  }
  return finished;
}

/** One step of at most `RETIRE_STEP_ROWS` rows, sized to `room` queries where it can be; returns the phase to continue with. Updates `job.orgCursor`. */
async function step(db: RetireDb, security: Security, job: RetirementRow, phase: Phase, room: number, opts: DriveOptions): Promise<Phase> {
  const now = new Date();
  if (phase === "announce") {
    // Reading the workspaces and the outbox's due rows take two; each workspace takes ANNOUNCE_QUERIES_PER_ORG.
    const take = Math.max(1, Math.min(RETIRE_STEP_ROWS, Math.floor((room - 2) / ANNOUNCE_QUERIES_PER_ORG)));
    const { rows: orgs } = await sql<OutboxOrg>`
      select "id", "slug", "name" from "organization" where "id" > ${job.orgCursor ?? ""} order by "id" limit ${take}`.execute(security.db);
    for (const org of orgs) {
      await security.outbox.enqueue(org, ACCOUNTS_EVENT_TYPES.signingKeyRetired, accountsUrn("signing_key", job.kid), { kid: job.kid }, {
        id: `acc_retired_${job.kid}_${org.id}`,
      });
    }
    if (orgs.length) job.orgCursor = orgs[orgs.length - 1]!.id;
    if (opts.bus && orgs.length) await security.outbox.drain(opts.bus, Date.now(), orgs.length);
    return orgs.length < take ? "refresh" : "announce";
  }
  if (phase === "refresh") {
    // A refresh token's createdAt is its `iat`, in whole seconds, so the window starts at the second
    // the key was created in: a token the key signed in that second must not fall before it.
    const tokens = await db.findMany<{ id: string }>({
      model: "oauthRefreshToken",
      where: [
        { field: "createdAt", operator: "gte", value: new Date(Math.floor(Number(job.windowFrom) / 1000) * 1000) },
        { field: "createdAt", operator: "lte", value: new Date(Number(job.windowTo)) },
        { field: "revoked", value: null },
      ],
      limit: RETIRE_STEP_ROWS,
    });
    if (tokens.length) {
      await db.updateMany({ model: "oauthRefreshToken", where: [{ field: "id", operator: "in", value: tokens.map((t) => t.id) }], update: { revoked: now } });
    }
    return tokens.length < RETIRE_STEP_ROWS ? "sessions" : "refresh";
  }
  const sessions = await db.findMany<{ id: string; userId: string }>({ model: "session", where: sessionWindow(job), limit: RETIRE_STEP_ROWS, sortBy: { field: "id", direction: "asc" } });
  if (sessions.length) {
    const ids = sessions.map((s) => s.id);
    // Before the session rows go: deleting one clears its tokens' sessionId (on delete set null).
    await db.updateMany({
      model: "oauthRefreshToken",
      where: [
        { field: "sessionId", operator: "in", value: ids },
        { field: "revoked", value: null },
      ],
      update: { revoked: now },
    });
    try {
      await opts.endSessions(sessions);
    } catch (err) {
      // Signing them out matters more than telling their apps: a logout not sent is not sent twice either.
      log.warn("back-channel logouts failed", { kid: job.kid, sessions: ids.length, ...errorFields(err) });
    }
    await db.deleteMany({ model: "session", where: [{ field: "id", operator: "in", value: ids }] });
  }
  return sessions.length < RETIRE_STEP_ROWS ? "done" : "sessions";
}

/** Delete finished retirements older than `RETIREMENT_KEPT_MS` (retention.ts); the audit log keeps the record. */
export async function pruneRetirements(security: Security, now = Date.now()): Promise<number> {
  const r = await sql`delete from "signingKeyRetirement" where "finishedAt" is not null and "finishedAt" < ${now - RETIREMENT_KEPT_MS}`.execute(security.db);
  return Number(r.numAffectedRows ?? 0);
}
