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
 * A row names ids, never secrets, codes, passwords, tokens or email bodies.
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
  "member.removed",
  "member.left",
  "organization.created",
  "organization.deleted",
  "installation.created",
  "installation.removed",
  "operator.app_registered",
  "token.exchanged",
  "token.exchange_refused",
  "agent.revoked",
  "agent.reactivated",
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

export class AuditLog {
  constructor(private readonly db: Sql) {}

  /** Append one entry. Throws if it cannot be written: a security action that cannot be recorded is not quietly lost. */
  async record(e: AuditInput): Promise<void> {
    const id = `aud_${generateRandomString(24, "a-z", "A-Z", "0-9")}`;
    const detail = e.detail && Object.keys(e.detail).length ? JSON.stringify(e.detail) : null;
    await sql`
      insert into "auditLog" ("id", "at", "organizationId", "userId", "actorType", "actorId", "action", "target", "outcome", "ip", "traceId", "detail")
      values (${id}, ${Date.now()}, ${e.organizationId ?? null}, ${e.userId ?? null}, ${e.actorType}, ${e.actorId}, ${e.action},
              ${e.target ?? null}, ${e.outcome ?? "success"}, ${e.ip ?? null}, ${currentTrace()?.traceId ?? null}, ${detail})`.execute(this.db);
  }

  /**
   * A workspace's entries, newest first. For a personal workspace, also its
   * owner's account entries (sign-ins, two-step changes), which belong to no workspace.
   */
  async forWorkspace(orgId: string, opts: { personalOwner?: string; before?: number; limit?: number } = {}): Promise<{ entries: AuditEntry[]; next?: number }> {
    const limit = Math.min(opts.limit ?? AUDIT_PAGE_SIZE, AUDIT_PAGE_SIZE);
    const before = opts.before ?? Number.MAX_SAFE_INTEGER;
    const owner = opts.personalOwner ?? null;
    const { rows } = await sql<Row>`
      select "seq", "id", "at", "organizationId", "userId", "actorType", "actorId", "action", "target", "outcome", "traceId", "detail"
        from "auditLog"
       where "seq" < ${before}
         and ("organizationId" = ${orgId} or (${owner} is not null and "organizationId" is null and "userId" = ${owner}))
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
}
