import type { McpApprovalWitness } from "@admetos/contracts";
import { generateRandomString } from "better-auth/crypto";
import { currentTrace } from "@admetos/sdk/trace";
import { sql } from "kysely";
import type { Sql } from "./limits.js";
import type { PoolGuard } from "./mcp-key-spend.js";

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
  "mcp_consent.disconnected",
  "agent.created",
  "agent.revoked",
  "agent.reactivated",
  "agent.updated",
  "agent.mcp_reads",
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

const appendAudit = sql`insert into "auditLog"
  ("id", "at", "organizationId", "userId", "actorType", "actorId", "action", "target", "outcome", "ip", "traceId", "detail")`;
const insertAudit = sql`${appendAudit} values`;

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

  /** A live confirmation and success event share one D1 write snapshot.
   * Only the private exchange sees the selected voter ids. Credit a role
   * from an exact CSV token as in org.strongestRole. Reject multiple rows. */
  async recordApprovedChange(e: AuditInput, witness: McpApprovalWitness, expiresAt: number): Promise<boolean> {
    if (!e.organizationId || e.action !== "token.exchanged" || e.outcome !== "success" || !e.target ||
        e.detail?.purpose !== "call" || expiresAt > witness.expiresAt) return false;
    // One reference per held call. Reuse the audit's unique index and
    // 365-day minimum retention, far longer than the maximum 24h hold.
    const id = "aud_apr_" + witness.reference.slice(7);
    const at = Date.now();
    const detail = JSON.stringify({ ...e.detail, approvalReference: witness.reference,
      approvalPeople: witness.people.length, approvalAdmins: witness.admins });
    const { rows } = await sql<{ id: string }>`
      ${appendAudit}
      select ${id},${at},${e.organizationId},${e.userId ?? null},${e.actorType},${e.actorId},${e.action},
             ${e.target},${e.outcome},null,${currentTrace()?.traceId ?? null},${detail}
      where unixepoch()<${expiresAt} and ${at}<${expiresAt * 1000} and not exists (
        select 1 from json_each(${JSON.stringify(witness.people)}) p where (
          select count(*)=1 and min(m.eligible and (p.key>=${witness.admins} or m.privileged))
          from "mcpApprovalMember" m
          where m."organizationId"=${e.organizationId} and m."userId"=p.value
        ) is not 1
      ) on conflict(id) do nothing returning id`.execute(this.db);
    if (!rows.length) return false;
    if (rows.length !== 1 || rows[0]!.id !== id) throw Error("Unexpected approval audit result");
    return true;
  }

  /** Migration 0029. One statement reserves a lifetime grant and
   * commits the ordinary success event. Never retry an ambiguous write.
   * Use live database values for the ordinal, even after a concurrent use. */
  async reserveFixedRead(input: {
    guard: PoolGuard;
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
        and k."expiresAt">=${input.expiresAt * 1000} and unixepoch()<${input.expiresAt} and ${at}<${input.expiresAt * 1000}
        and ${input.guard([input.app])}
      returning id`.execute(this.db);
    if (!rows.length) return false;
    if (rows.length !== 1 || rows[0]!.id !== id) throw Error("Unexpected read grant audit result");
    return true;
  }

  /** Reserve an ordered prefix of eligible reads on one capped key.
   * Materialize the primary counter once. Each inserted row then takes
   * the next ordinal via the same trigger as an individual request.
   * An interrupted trigger rolls back every debit in this statement. */
  async reserveFixedReads(input: {
    guard: PoolGuard;
    organizationId: string; userId: string; keyId: string; limit: number; expiresAt: number;
    requireAllTickets?: true;
    reads: readonly { app: string; detail: { via: string; scopes: string; purpose: "call"; tool: string } }[];
  }): Promise<number> {
    if (!input.reads.length || input.reads.length > 3) throw Error("Invalid read group");
    const at = Date.now();
    const reads = input.reads.map(({ app, detail }) => ({
      id: `aud_${generateRandomString(24, "a-z", "A-Z", "0-9")}`, app, detail,
    }));
    const { rows } = await sql<{ id: string }>`
      with budget as materialized (
        select id,"organizationId","userId","readGrantLimit","readGrantsUsed","readGrantRef"
        from "mcpAccessKey" k
        where id=${input.keyId} and "userId"=${input.userId} and "organizationId"=${input.organizationId}
          and "readGrantLimit"=${input.limit} and "readGrantsUsed"<"readGrantLimit"
          ${input.requireAllTickets ? sql`and "readGrantsUsed"+${reads.length}<="readGrantLimit"` : sql``}
          and "revokedAt" is null and "expiresAt">${at} and "fixedReadDigest" is not null
          and k."expiresAt">=${input.expiresAt * 1000} and unixepoch()<${input.expiresAt} and ${at}<${input.expiresAt * 1000}
          and ${input.guard(reads.map(r => r.app))}
      )
      insert into "mcpReserveFixedRead" ("id","at","organizationId","userId","keyId","target","traceId",
        "detail","readGrantLimit","ordinal","readGrantRef")
      select json_extract(r.value,'$.id'),${at},k."organizationId",k."userId",k.id,
        json_extract(r.value,'$.app'),${currentTrace()?.traceId ?? null},json_extract(r.value,'$.detail'),
        k."readGrantLimit",k."readGrantsUsed"+r.key+1,k."readGrantRef"
      from budget k cross join json_each(${JSON.stringify(reads)}) r
      where k."readGrantsUsed"+r.key<k."readGrantLimit"
      order by r.key
      returning id`.execute(this.db);
    // RETURNING order is unspecified. Validate the whole expected set
    // before signing anything. Never retry a committed statement.
    const accepted = new Set(rows.map(r => r.id));
    if ((input.requireAllTickets && rows.length && rows.length !== reads.length) ||
        rows.length > reads.length || accepted.size !== rows.length ||
        reads.some((r, i) => accepted.has(r.id) !== (i < rows.length))) throw Error("Unexpected read group result");
    return rows.length;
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
      ? sql`"organizationId" = ${orgId} and "action" in ('mcp_permissions.changed', 'mcp_clients.changed', 'mcp_consent.granted', 'mcp_consent.changed', 'mcp_consent.disconnected')`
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
