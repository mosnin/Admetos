import { generateRandomString } from "better-auth/crypto";
import { currentTrace } from "@admetos/sdk/trace";
import { sql } from "kysely";
import type { Sql } from "./limits.js";

/**
 * The security audit log (specs/console.md, "Audit log"): one row per
 * security-relevant action, in D1, append-only. Triggers in the migration
 * refuse every UPDATE and DELETE, so nothing in Accounts (or anyone with the
 * database binding) can rewrite or remove a row; a row about a deleted
 * workspace stays.
 *
 * Two narrow exceptions, both enforced by triggers (migration 0009, ADR 0020):
 * erasing an account clears the IP of the rows about that person (`forget`),
 * and the retention job deletes rows older than the retention window, never
 * one younger than 365 days (retention.ts).
 *
 * A row names ids, never secrets, codes, passwords, tokens, email addresses or email bodies.
 * `organizationId` is the workspace it is about (null for an account-level
 * action such as a sign-in); `userId` is the account it is about, when there is one.
 */

export const AUDIT_ACTIONS = [
  "sign_in",
  "sign_in.failed",
  "sign_in.locked",
  "password.set",
  "password.changed",
  "password.reset",
  "two_factor.enabled",
  "two_factor.disabled",
  "member.invited",
  "member.added",
  "member.joined",
  "member.role_changed",
  "member.role_read",
  "member.removed",
  "member.left",
  "organization.created",
  "organization.deleted",
  "organization.renamed",
  "workspace.setup",
  "installation.created",
  "installation.removed",
  "installation.tools_changed",
  "installation.tools_approved",
  "operator.app_registered",
  "token.exchanged",
  "token.exchange_refused",
  "mcp_key.created",
  "mcp_key.used",
  "mcp_key.refused",
  "mcp_key.revoked",
  "mcp_permissions.changed",
  "mcp_receipt.exported",
  "mcp_clients.changed",
  "mcp_consent.granted",
  "mcp_consent.changed",
  "agent.created",
  "agent.revoked",
  "agent.reactivated",
  "agent.updated",
  "account.exported",
  "account.erased",
  "consent.revoked",
  "session.revoked",
  "signing_key.rotated",
  "signing_key.retired",
  "team.created",
  "team.renamed",
  "team.deleted",
  "team.member_added",
  "team.member_removed",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** Who did it. `operator` is a platform operator; `anonymous` a sign-in attempt that names no account. */
export type AuditActorType = "user" | "agent" | "app" | "operator" | "system" | "anonymous";

export interface AuditInput {
  action: AuditAction;
  actorType: AuditActorType;
  actorId: string;
  organizationId?: string | null;
  userId?: string | null;
  /** What it was done to: a member, an app, a client, an agent. An id. */
  target?: string | null;
  outcome?: "success" | "failure";
  ip?: string | null;
  /** More ids, as a small object. Never a secret. */
  detail?: Record<string, string | number | boolean | null>;
}

export interface AuditEntry {
  id: string;
  at: number;
  organizationId: string | null;
  userId: string | null;
  actorType: AuditActorType;
  actorId: string;
  action: AuditAction;
  target: string | null;
  outcome: "success" | "failure";
  traceId: string | null;
  detail: Record<string, unknown> | null;
}

interface Row {
  seq: number;
  id: string;
  at: number;
  organizationId: string | null;
  userId: string | null;
  actorType: AuditActorType;
  actorId: string;
  action: AuditAction;
  target: string | null;
  outcome: "success" | "failure";
  traceId: string | null;
  detail: string | null;
}

/** Entries one page shows. */
export const AUDIT_PAGE_SIZE = 100;

const insertAudit = sql`insert into "auditLog"
  ("id", "at", "organizationId", "userId", "actorType", "actorId", "action", "target", "outcome", "ip", "traceId", "detail")
  values`;

function auditValues(e: AuditInput, at: number, trace: string | null) {
  const id = `aud_${generateRandomString(24, "a-z", "A-Z", "0-9")}`;
  const detail = e.detail && Object.keys(e.detail).length ? JSON.stringify(e.detail) : null;
  return sql`(${id}, ${at}, ${e.organizationId ?? null}, ${e.userId ?? null}, ${e.actorType}, ${e.actorId}, ${e.action},
              ${e.target ?? null}, ${e.outcome ?? "success"}, ${e.ip ?? null}, ${trace}, ${detail})`;
}

export class AuditLog {
  constructor(private readonly db: Sql) {}

  /** Append one entry. A security action that cannot be recorded must fail. */
  async record(e: AuditInput): Promise<void> {
    await sql`${insertAudit} ${auditValues(e, Date.now(), currentTrace()?.traceId ?? null)}`.execute(this.db);
  }

  /** Migration 0029. One statement reserves a lifetime grant and
   * commits the ordinary success event. Never retry an ambiguous write.
   * Use live database values for the ordinal, even after a concurrent use. */
  async reserveFixedRead(input: {
    organizationId: string; userId: string; keyId: string; app: string; limit: number; expiresAt: number;
    detail: { via: string; scopes: string; purpose: "call"; tool: string };
  }): Promise<boolean> {
    const id = `aud_${generateRandomString(24, "a-z", "A-Z", "0-9")}`;
    const at = Date.now();
    const { rows } = await sql<{ id: string }>`
      insert into "mcpReserveFixedRead" ("id","at","organizationId","userId","keyId","target","traceId",
        "detail","readGrantLimit","ordinal","readGrantRef")
      select ${id},${at},k."organizationId",k."userId",k.id,${input.app},${currentTrace()?.traceId ?? null},
        ${JSON.stringify(input.detail)},k."readGrantLimit",k."readGrantsUsed"+1,k."readGrantRef"
      from "mcpAccessKey" k
      where k.id=${input.keyId} and k."userId"=${input.userId} and k."organizationId"=${input.organizationId}
        and k."readGrantLimit"=${input.limit} and k."readGrantsUsed"<k."readGrantLimit"
        and k."revokedAt" is null and k."expiresAt">${at} and k."fixedReadDigest" is not null
        and unixepoch()<${input.expiresAt} and ${at}<${input.expiresAt * 1000}
      returning id`.execute(this.db);
    if (!rows.length) return false;
    if (rows.length !== 1 || rows[0]!.id !== id) throw Error("Unexpected read grant audit result");
    return true;
  }

  /** One statement, one event time and trace, a separate id and row per
   * decision. Never split on failure. D1 allows 100 parameters, 12 per row. */
  async recordBatch(events: readonly AuditInput[]): Promise<void> {
    if (!events.length || events.length > 8) throw Error("Invalid audit group size");
    const at = Date.now(), trace = currentTrace()?.traceId ?? null;
    const values = events.map(e => auditValues(e, at, trace));
    const result = await sql`${insertAudit} ${sql.join(values)} returning "id"`.execute(this.db);
    if (result.rows.length !== values.length) throw Error("Incomplete audit group");
  }

  /**
   * A workspace's entries, newest first. For a personal workspace, also its
   * owner's account entries (sign-ins, two-step changes), which belong to no workspace.
   */
  async forWorkspace(orgId: string, opts: { personalOwner?: string; before?: number; limit?: number; mcpSettings?: boolean } = {}): Promise<{ entries: AuditEntry[]; next?: number }> {
    const limit = Math.min(opts.limit ?? AUDIT_PAGE_SIZE, AUDIT_PAGE_SIZE);
    const before = opts.before ?? Number.MAX_SAFE_INTEGER;
    const owner = opts.personalOwner ?? null;
    // Settings always belong to one organization. Select before LIMIT
    // so high-volume activity cannot produce empty pages of settings.
    const within = opts.mcpSettings
      ? sql`"organizationId" = ${orgId} and "action" in ('mcp_permissions.changed', 'mcp_clients.changed', 'mcp_consent.granted', 'mcp_consent.changed')`
      : sql`("organizationId" = ${orgId} or (${owner} is not null and "organizationId" is null and "userId" = ${owner}))`;
    const { rows } = await sql<Row>`
      select "seq", "id", "at", "organizationId", "userId", "actorType", "actorId", "action", "target", "outcome", "traceId", "detail"
        from "auditLog"
       where "seq" < ${before} and ${within}
       order by "seq" desc limit ${limit + 1}`.execute(this.db);
    const page = rows.slice(0, limit);
    const entries = page.map((r) => ({
      id: r.id,
      at: Number(r.at),
      organizationId: r.organizationId,
      userId: r.userId,
      actorType: r.actorType,
      actorId: r.actorId,
      action: r.action,
      target: r.target,
      outcome: r.outcome,
      traceId: r.traceId,
      detail: r.detail ? (JSON.parse(r.detail) as Record<string, unknown>) : null,
    }));
    return rows.length > limit ? { entries, next: page[page.length - 1]!.seq } : { entries };
  }

  /**
   * Every row about one person, oldest first, for their data export
   * (rights.ts): rows about them and rows of what they did. The IP is theirs
   * only on rows they acted in, so it is returned for those alone.
   */
  async aboutPerson(userId: string, limit: number): Promise<{ entries: (AuditEntry & { ip: string | null })[]; truncated: boolean }> {
    const { rows } = await sql<Row & { ip: string | null }>`
      select "seq", "id", "at", "organizationId", "userId", "actorType", "actorId", "action", "target", "outcome", "ip", "traceId", "detail"
        from "auditLog" where "userId" = ${userId} or "actorId" = ${userId}
       order by "seq" limit ${limit + 1}`.execute(this.db);
    const entries = rows.slice(0, limit).map((r) => ({
      id: r.id,
      at: Number(r.at),
      organizationId: r.organizationId,
      userId: r.userId,
      actorType: r.actorType,
      actorId: r.actorId,
      action: r.action,
      target: r.target,
      outcome: r.outcome,
      traceId: r.traceId,
      detail: r.detail ? (JSON.parse(r.detail) as Record<string, unknown>) : null,
      ip: r.actorId === userId ? r.ip : null,
    }));
    return { entries, truncated: rows.length > limit };
  }

  /** An erased person (rights.ts): their rows stay, by id, but lose the IP. The only update the triggers allow. */
  async forget(userId: string): Promise<number> {
    const r = await sql`update "auditLog" set "ip" = null where ("userId" = ${userId} or "actorId" = ${userId}) and "ip" is not null`.execute(this.db);
    return Number(r.numAffectedRows ?? 0);
  }
}
