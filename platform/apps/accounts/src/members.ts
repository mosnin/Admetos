import type { DBAdapter } from "better-auth";
import { MemberRole, type WorkspaceMembers } from "@admetos/contracts";
import { sql } from "kysely";
import type { Sql } from "./limits.js";
import { strongestRole, type Db } from "./org.js";
import { listTeams } from "./teams.js";

/**
 * The console's rules for people in an org. Better Auth's organization plugin
 * enforces the same ones on its own endpoints; these run first so the pages
 * can say why, and so the rules live in one readable place.
 *
 * - Only owners and admins manage members and invitations.
 * - Nobody grants a role above their own; only an owner touches an owner.
 * - The last owner can be neither demoted nor removed.
 */

export type Role = MemberRole;

const RANK: Record<Role, number> = { member: 0, admin: 1, owner: 2 };

export const NOT_MANAGER = "Only owners and admins can do that";
export const OWNER_ONLY = "Only an owner can do that";
export const LAST_OWNER = "A workspace needs an owner";

export function isRole(value: unknown): value is Role {
  return MemberRole.safeParse(value).success;
}

export function isManager(role: Role | undefined): boolean {
  return role === "owner" || role === "admin";
}

/** The roles `actor` may hand out: their own and below. */
export function assignableRoles(actor: Role): Role[] {
  return isManager(actor) ? MemberRole.options.filter((r) => RANK[r] <= RANK[actor]) : [];
}

export function inviteRefusal(actor: Role, role: Role): string | undefined {
  if (!isManager(actor)) return NOT_MANAGER;
  if (RANK[role] > RANK[actor]) return OWNER_ONLY;
  return undefined;
}

export function roleChangeRefusal(input: { actor: Role; target: Role; to: Role; owners: number }): string | undefined {
  const { actor, target, to, owners } = input;
  if (!isManager(actor)) return NOT_MANAGER;
  if (RANK[to] > RANK[actor] || (target === "owner" && actor !== "owner")) return OWNER_ONLY;
  if (target === "owner" && to !== "owner" && owners <= 1) return LAST_OWNER;
  return undefined;
}

export function removalRefusal(input: { actor: Role; target: Role; owners: number }): string | undefined {
  const { actor, target, owners } = input;
  if (!isManager(actor)) return NOT_MANAGER;
  if (target === "owner" && actor !== "owner") return OWNER_ONLY;
  if (target === "owner" && owners <= 1) return LAST_OWNER;
  return undefined;
}

/** Anyone may leave, except the last owner. */
export function leaveRefusal(role: Role, owners: number): string | undefined {
  return role === "owner" && owners <= 1 ? LAST_OWNER : undefined;
}

/**
 * A person left the org or was removed: their refresh tokens for apps in it
 * are revoked and their consents there forgotten, so their access ends at the
 * next refresh (access tokens are JWTs and live out their 15 minutes). The
 * refresh grant also re-checks membership; this makes the end explicit and
 * means rejoining asks for consent again.
 */
export async function revokeOrgAccess(db: Pick<DBAdapter, "updateMany" | "deleteMany">, orgId: string, userId: string): Promise<void> {
  const where = [
    { field: "userId", value: userId },
    { field: "referenceId", value: orgId },
  ];
  await db.updateMany({ model: "oauthRefreshToken", where: [...where, { field: "revoked", value: null }], update: { revoked: new Date() } });
  await db.deleteMany({ model: "oauthConsent", where });
}

export interface MemberView {
  id: string;
  userId: string;
  name: string;
  email: string;
  role: Role;
}

/** The org's members with their names and addresses, owners first. */
export async function listMembers(db: Db, orgId: string): Promise<MemberView[]> {
  const rows = await db.findMany<{ id: string; userId: string; role: string }>({ model: "member", where: [{ field: "organizationId", value: orgId }] });
  if (!rows.length) return [];
  const users = await db.findMany<{ id: string; name: string; email: string }>({
    model: "user",
    where: [{ field: "id", operator: "in", value: rows.map((r) => r.userId) }],
  });
  const byId = new Map(users.map((u) => [u.id, u]));
  return rows
    .map((r) => ({ id: r.id, userId: r.userId, name: byId.get(r.userId)?.name ?? "", email: byId.get(r.userId)?.email ?? "", role: strongestRole(r.role) }))
    .sort((a, b) => RANK[b.role] - RANK[a.role] || a.email.localeCompare(b.email));
}

export interface InvitationRow {
  id: string;
  organizationId: string;
  email: string;
  role: string | null;
  status: string;
  expiresAt: Date;
}

export function isPending(inv: InvitationRow, now = new Date()): boolean {
  return inv.status === "pending" && new Date(inv.expiresAt) > now;
}

export async function findInvitation(db: Db, id: string): Promise<InvitationRow | undefined> {
  if (!id) return undefined;
  return (await db.findOne<InvitationRow>({ model: "invitation", where: [{ field: "id", value: id }] })) ?? undefined;
}

export async function pendingInvitations(db: Db, orgId: string): Promise<InvitationRow[]> {
  const rows = await db.findMany<InvitationRow>({
    model: "invitation",
    where: [
      { field: "organizationId", value: orgId },
      { field: "status", value: "pending" },
    ],
  });
  const now = new Date();
  return rows.filter((r) => isPending(r, now)).sort((a, b) => a.email.localeCompare(b.email));
}

export interface SessionRow {
  id: string;
  token: string;
  userId: string;
  userAgent?: string | null;
  createdAt: Date;
  expiresAt: Date;
}

/** The user's unexpired sessions, newest first. Tokens stay server-side. */
export async function listSessions(db: Db, userId: string): Promise<SessionRow[]> {
  const rows = await db.findMany<SessionRow>({ model: "session", where: [{ field: "userId", value: userId }] });
  const now = new Date();
  return rows.filter((s) => new Date(s.expiresAt) > now).sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

/** What owners and admins see about each member on the members table (Ingot 03): never shown to members. */
export interface MemberFacts {
  twoFactor: boolean;
  /** The last time any of their sessions was used, if they have one left. */
  lastActive?: Date;
}

function asDate(value: unknown): Date | undefined {
  if (value === null || value === undefined) return undefined;
  const d = new Date(typeof value === "string" && /^\d+$/.test(value) ? Number(value) : (value as string | number));
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/** Two-step status and last activity of the org's members, by user id, in two reads. */
export async function memberFacts(db: Sql, orgId: string): Promise<Map<string, MemberFacts>> {
  const { rows } = await sql<{ userId: string; twoFactorEnabled: unknown }>`
    select m."userId" as "userId", u."twoFactorEnabled" as "twoFactorEnabled"
    from "member" m join "user" u on u."id" = m."userId" where m."organizationId" = ${orgId}`.execute(db);
  const { rows: seen } = await sql<{ userId: string; at: unknown }>`
    select s."userId" as "userId", max(s."updatedAt") as "at" from "session" s
    where s."userId" in (select "userId" from "member" where "organizationId" = ${orgId}) group by s."userId"`.execute(db);
  const last = new Map(seen.map((r) => [r.userId, asDate(r.at)]));
  const facts = new Map<string, MemberFacts>();
  for (const r of rows) {
    const at = last.get(r.userId);
    facts.set(r.userId, { twoFactor: r.twoFactorEnabled === true || r.twoFactorEnabled === 1 || r.twoFactorEnabled === "1" || r.twoFactorEnabled === "true", ...(at ? { lastActive: at } : {}) });
  }
  return facts;
}

/**
 * The workspace's people and teams as its members page shows them to `viewerRole` (ADR 0042, 0051), for
 * `GET /v1/orgs/:org/members`: the console's rules, read from the same records. Every member sees every
 * member's name, email, role and teams; last activity and pending invitations are for owners and admins
 * only, and absent otherwise. A personal workspace has no teams.
 */
export async function workspaceMembers(db: Db, security: Sql, org: { id: string; personal: boolean }, viewerRole: Role): Promise<WorkspaceMembers> {
  const manager = isManager(viewerRole);
  const people = await listMembers(db, org.id);
  const facts = manager ? await memberFacts(security, org.id) : undefined;
  const teams = org.personal ? [] : await listTeams(security, org.id);
  const joined = new Set(people.map((m) => m.userId));
  const teamsOf = new Map<string, string[]>();
  for (const t of teams) for (const id of t.members) teamsOf.set(id, [...(teamsOf.get(id) ?? []), t.id]);
  return {
    members: people.map((m) => ({
      userId: m.userId,
      name: m.name,
      email: m.email,
      role: m.role,
      teams: (teamsOf.get(m.userId) ?? []).sort(),
      ...(facts ? { lastActiveAt: facts.get(m.userId)?.lastActive?.toISOString() ?? null } : {}),
    })),
    teams: teams.map((t) => ({ id: t.id, name: t.name, members: t.members.filter((id) => joined.has(id)).length })),
    ...(manager ? { invitations: (await pendingInvitations(db, org.id)).map((i) => ({ id: i.id, email: i.email, role: isRole(i.role) ? i.role : "member" })) } : {}),
  };
}
