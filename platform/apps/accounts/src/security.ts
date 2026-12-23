import { Kysely, sql, type Dialect } from "kysely";
import { ACCOUNTS_EVENT_TYPES, accountsUrn, type MemberRole } from "@admetos/contracts";
import { AuditLog, type AuditInput } from "./audit.js";
import { Limiter, type Limit, type Sql } from "./limits.js";
import { EventOutbox, type OutboxOrg } from "./outbox.js";
import { leaveAllTeams, teamsOfMember } from "./teams.js";

/**
 * The security tables Accounts keeps beside Better Auth's (migration 0008):
 * durable rate limits, the append-only audit log and the platform event
 * outbox. One object per auth instance (auth.ts `createAuth`), over the same
 * database.
 */
export interface Security {
  /** The same database, for the few raw statements data rights and retention need (rights.ts, retention.ts). */
  db: Sql;
  limits: Limiter;
  audit: AuditLog;
  outbox: EventOutbox;
}

export function createSecurity(dialect: Dialect): Security {
  const db: Sql = new Kysely<Record<string, never>>({ dialect });
  return { db, limits: new Limiter(db), audit: new AuditLog(db), outbox: new EventOutbox(db) };
}

/** What a failure limit counts: one kind of secret guessed against one account and from one address. */
export type GuessKind = "password" | "two-step" | "reset" | "code" | "google" | "agentid" | "erase";

/** Failed guesses of one kind per account, and per IP, in the window. Past either, every answer is the same refusal. */
export const GUESSES_PER_ACCOUNT = 10;
export const GUESSES_PER_IP = 50;
export const GUESS_WINDOW_SECONDS = 15 * 60;

/**
 * The limits on guessing `kind`. `account` is the address as typed
 * (lowercased) or the user id, never looked up first, so the limit on an
 * address without an account is the same limit and its refusal the same page.
 */
export function guessLimits(kind: GuessKind, account: string | undefined, ip: string): Limit[] {
  const limits: Limit[] = [{ key: `guess:${kind}:ip:${ip}`, max: GUESSES_PER_IP, windowSeconds: GUESS_WINDOW_SECONDS }];
  if (account) limits.push({ key: `guess:${kind}:account:${account.toLowerCase()}`, max: GUESSES_PER_ACCOUNT, windowSeconds: GUESS_WINDOW_SECONDS });
  return limits;
}

/** How often one installed app may read members' roles in one workspace (member-role.ts). */
export const MEMBER_ROLE_READS_PER_MINUTE = 300;

/** The limit on one app's role reads in one workspace: a minute's window, counted before anything is read or audited. */
export function memberRoleLimit(app: string, orgId: string): Limit {
  return { key: `member-role:${app}:${orgId}`, max: MEMBER_ROLE_READS_PER_MINUTE, windowSeconds: 60 };
}

/** A role as stored ("admin" or "member,admin"), as one contract role. */
export function memberRoleOf(role: unknown): MemberRole {
  const parts = String(role ?? "").split(",").map((r) => r.trim());
  for (const r of ["owner", "admin", "member"] as const) if (parts.includes(r)) return r;
  return "member";
}

/**
 * Move the version of `userId`'s membership in `orgId` forward and return it
 * (`MembershipVersion` in the contracts, migration 0012). One statement, so
 * two changes never share a version; the row is never deleted. Call it after
 * every change to a membership: added, role changed, removed, erased.
 */
export async function bumpMembershipVersion(db: Sql, orgId: string, userId: string): Promise<number> {
  const { rows } = await sql<{ version: number }>`
    insert into "membershipVersion" ("organizationId", "userId", "version") values (${orgId}, ${userId}, 1)
    on conflict ("organizationId", "userId") do update set "version" = "membershipVersion"."version" + 1
    returning "version"`.execute(db);
  return Number(rows[0]!.version);
}

/** The current version of a membership, for a person's token; undefined while it never changed. */
export async function currentMembershipVersion(db: Sql, orgId: string, userId: string): Promise<number | undefined> {
  const { rows } = await sql<{ version: number }>`
    select "version" from "membershipVersion" where "organizationId" = ${orgId} and "userId" = ${userId}`.execute(db);
  return rows[0] ? Number(rows[0].version) : undefined;
}

/** Record that a member was removed or left: the bus event (subject: the person) and the audit row. */
export async function recordMemberGone(
  security: Security,
  org: OutboxOrg,
  member: { id: string; userId: string; role: unknown },
  reason: "removed" | "left",
  by: string,
  ip?: string | null,
): Promise<void> {
  const role = memberRoleOf(member.role);
  // Their teams there end with the membership (ADR 0042); member.removed says so for every product.
  await leaveAllTeams(security.db, org.id, member.userId);
  const membershipVersion = await bumpMembershipVersion(security.db, org.id, member.userId);
  await security.outbox.enqueue(org, ACCOUNTS_EVENT_TYPES.memberRemoved, accountsUrn("person", member.userId), {
    org: org.id,
    memberId: member.id,
    userId: member.userId,
    role,
    reason,
    by,
    membershipVersion,
  });
  await security.audit.record({
    action: reason === "left" ? "member.left" : "member.removed",
    actorType: "user",
    actorId: by,
    organizationId: org.id,
    userId: member.userId,
    target: member.id,
    ip: ip ?? null,
    detail: { role },
  });
}

export async function recordRoleChanged(
  security: Security,
  org: OutboxOrg,
  member: { id: string; userId: string; role: unknown },
  previousRole: unknown,
  by: string,
  ip?: string | null,
): Promise<void> {
  const role = memberRoleOf(member.role);
  const previous = memberRoleOf(previousRole);
  if (role === previous) return;
  const membershipVersion = await bumpMembershipVersion(security.db, org.id, member.userId);
  // The whole footing at this version (ADR 0042): read after the version moved, so the newest event holds the newest teams.
  const teams = await teamsOfMember(security.db, org.id, member.userId);
  await security.outbox.enqueue(org, ACCOUNTS_EVENT_TYPES.memberRoleChanged, accountsUrn("person", member.userId), {
    org: org.id,
    memberId: member.id,
    userId: member.userId,
    role,
    previousRole: previous,
    by,
    membershipVersion,
    teams,
  });
  await security.audit.record({
    action: "member.role_changed",
    actorType: "user",
    actorId: by,
    organizationId: org.id,
    userId: member.userId,
    target: member.id,
    ip: ip ?? null,
    detail: { role, previousRole: previous },
  });
}

export type { AuditInput };
