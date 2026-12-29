import type { DBAdapter } from "better-auth";
import { sql } from "kysely";
import { pruneRetiredKeys, pruneRetirements } from "./keys.js";
import type { Security } from "./security.js";

/**
 * What Accounts keeps, and for how long (ADR 0020, specs/console.md
 * "Retention"). The cron runs this every five minutes. Each step deletes at
 * most `batch` rows a run, so a backlog drains over several runs instead of
 * one long request, and running it twice deletes nothing twice.
 *
 * | What | Kept until |
 * |---|---|
 * | verification rows (codes, two-step challenges, OAuth state) | they expire |
 * | sessions | they expire (the session's `oauthSessionClient` rows with them) |
 * | rate-limit counters | they expire |
 * | sent outbox rows | `outboxRetentionDays` after the bus took them (default 7); unsent rows stay |
 * | audit rows | `auditRetentionDays` (default 400, never under 365: a trigger refuses younger) |
 * | a workspace nobody is in (its only member erased their account, rights.ts) | its events are sent, or a week has passed |
 * | a rotated-out signing key (keys.ts) | `KEY_RETENTION_SECONDS` after its rotation; the JWKS already leaves it out by then |
 * | a finished signing-key retirement (keys.ts) | 30 days after it finished; the audit row stays |
 */

export const RETENTION_BATCH = 500;
export const AUDIT_RETENTION_DAYS = 400;
/** The floor the audit log's delete trigger enforces (migration 0009). */
export const AUDIT_RETENTION_MIN_DAYS = 365;
export const OUTBOX_RETENTION_DAYS = 7;
/** How long a workspace nobody is in waits for its last events before it is deleted anyway. */
export const ORPHAN_GRACE_DAYS = 7;

const DAY_MS = 24 * 3600 * 1000;

export interface RetentionOptions {
  auditRetentionDays?: number;
  outboxRetentionDays?: number;
  batch?: number;
}

export interface RetentionResult {
  verifications: number;
  mcpAuthorizations: number;
  mcpAgentRuns: number;
  sessions: number;
  rateLimits: number;
  outbox: number;
  audit: number;
  workspaces: number;
  signingKeys: number;
  retirements: number;
}

/** A configured number of days, or the default when it is unset or not a positive number. */
export function days(value: string | number | undefined, fallback: number, min = 1): number {
  const n = typeof value === "number" ? value : Number(value);
  if (value === undefined || value === "" || !Number.isFinite(n) || n <= 0) return fallback;
  return Math.max(min, Math.floor(n));
}

type Adapter = Pick<DBAdapter, "findMany" | "deleteMany" | "updateMany">;

/** Delete up to `batch` rows of `model` matching `where`, by id. */
async function deleteSome(db: Adapter, model: string, where: Parameters<DBAdapter["findMany"]>[0]["where"], batch: number): Promise<string[]> {
  const rows = await db.findMany<{ id: string }>({ model, where, limit: batch });
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  await db.deleteMany({ model, where: [{ field: "id", operator: "in", value: ids }] });
  return ids;
}

export async function runRetention(db: Adapter, security: Security, opts: RetentionOptions = {}, now = Date.now()): Promise<RetentionResult> {
  const batch = opts.batch ?? RETENTION_BATCH;
  const auditDays = days(opts.auditRetentionDays, AUDIT_RETENTION_DAYS, AUDIT_RETENTION_MIN_DAYS);
  const outboxDays = days(opts.outboxRetentionDays, OUTBOX_RETENTION_DAYS);
  const expired = [{ field: "expiresAt", value: new Date(now), operator: "lt" as const }];

  const verifications = (await deleteSome(db, "verification", expired, batch)).length;

  const mcpAgentRuns = Number((await sql`delete from "mcpAgentReadUse" where "runRef" in (
    select "runRef" from "mcpAgentReadUse" where "expiresAt" <= min(unixepoch(),${Math.floor(now / 1000)})-60
    order by "expiresAt" limit ${batch})`.execute(security.db)).numAffectedRows ?? 0);
  const mcpAuthorizations = Number((await sql`delete from "mcpOAuthGrant" where rowid in (
    select rowid from "mcpOAuthGrant" where "expiresAt" <= ${Math.floor(now / 1000)}
    order by "expiresAt" limit ${batch})`.execute(security.db)).numAffectedRows ?? 0);

  // Expired sessions: their apps saw them end when they expired, so no back-channel logout here.
  const sessionIds = await deleteSome(db, "session", expired, batch);
  if (sessionIds.length) await db.deleteMany({ model: "oauthSessionClient", where: [{ field: "sessionId", operator: "in", value: sessionIds }] });

  const rateLimits = await security.limits.prune(now, batch);
  const outbox = await security.outbox.prune(now, outboxDays * DAY_MS, batch);

  const cutoff = now - auditDays * DAY_MS;
  const audit = Number(
    (await sql`delete from "auditLog" where "seq" in (select "seq" from "auditLog" where "at" < ${cutoff} order by "seq" limit ${batch})`.execute(security.db))
      .numAffectedRows ?? 0,
  );

  const workspaces = await deleteOrphanWorkspaces(db, security, now, batch);
  const signingKeys = await pruneRetiredKeys(db, now);
  const retirements = await pruneRetirements(security, now);
  return { verifications, mcpAuthorizations, mcpAgentRuns, sessions: sessionIds.length, rateLimits, outbox, audit, workspaces, signingKeys, retirements };
}

/**
 * Workspaces nobody is in: only erasing an account leaves one (the last owner
 * cannot leave). Each is deleted once nothing it published is still waiting to
 * be sent, so its apps received `person.erased` and `organization.deleted`
 * while they were still installed, or after `ORPHAN_GRACE_DAYS` if the bus
 * never took them. Deleted like an owner's delete: grants, installations and
 * agent principals first, explicitly, then the workspace.
 */
async function deleteOrphanWorkspaces(db: Adapter, security: Security, now: number, batch: number): Promise<number> {
  const since = now - ORPHAN_GRACE_DAYS * DAY_MS;
  const { rows } = await sql<{ id: string }>`
    select o."id" from "organization" o
     where not exists (select 1 from "member" m where m."organizationId" = o."id")
       and not exists (select 1 from "eventOutbox" e where e."organizationId" = o."id" and e."sentAt" is null and e."createdAt" > ${since})
     limit ${batch}`.execute(security.db);
  for (const { id } of rows) {
    await db.updateMany({ model: "oauthRefreshToken", where: [{ field: "referenceId", value: id }, { field: "revoked", value: null }], update: { revoked: new Date(now) } });
    await db.deleteMany({ model: "oauthConsent", where: [{ field: "referenceId", value: id }] });
    await db.deleteMany({ model: "appInstallation", where: [{ field: "organizationId", value: id }] });
    await db.deleteMany({ model: "agentPrincipal", where: [{ field: "organizationId", value: id }] });
    await db.deleteMany({ model: "invitation", where: [{ field: "organizationId", value: id }] });
    await db.deleteMany({ model: "organization", where: [{ field: "id", value: id }] });
    await security.audit.record({ action: "organization.deleted", actorType: "system", actorId: "accounts", organizationId: id, target: id, detail: { reason: "erased" } });
  }
  return rows.length;
}
