import { sql } from "kysely";
import { generateRandomString } from "better-auth/crypto";
import { ACCOUNTS_EVENT_TYPES, MAX_TEAMS_PER_MEMBER, MAX_TEAMS_PER_ORG, TeamId, TeamName, accountsUrn, sortedTeamIds } from "@admetos/contracts";
import type { Sql } from "./limits.js";
import type { OutboxOrg } from "./outbox.js";
import { bumpMembershipVersion, memberRoleOf, type Security } from "./security.js";

/**
 * Teams inside a workspace (ADR 0042, migration 0013). A team is a named set
 * of the workspace's members. Teams are part of a person's footing there, as
 * their role is: every change moves the membership's version forward
 * (`bumpMembershipVersion`), and `member.teams_changed` carries the person's
 * whole footing at that version, read after the version moved, so the event
 * with the highest version always holds the latest footing whatever order
 * concurrent changes ran in.
 *
 * A personal workspace has no teams: every write here refuses one, so a solo
 * account never meets the concept.
 *
 * Writes that must hold an invariant are single conditional statements, so
 * two requests cannot both pass a check: the team must be in the workspace,
 * the person must be a member of it, and they may be in at most
 * `MAX_TEAMS_PER_MEMBER` of its teams (what bounds the `org.teams` claim).
 */

export const NO_TEAMS_IN_PERSONAL = "A personal workspace has no teams";
export const TEAM_NAME_TAKEN = "A team with that name already exists";
export const TOO_MANY_TEAMS = `A workspace holds at most ${MAX_TEAMS_PER_ORG} teams`;
export const TOO_MANY_TEAMS_FOR_MEMBER = `A person can be in at most ${MAX_TEAMS_PER_MEMBER} teams`;
export const NOT_A_TEAM = "That team is not in this workspace";
export const NOT_A_MEMBER = "Only members of the workspace can join its teams";
export const BAD_TEAM_NAME = "Give the team a short name, without an address";

export interface TeamView {
  id: string;
  name: string;
  /** Members' user ids. */
  members: string[];
}

export type TeamOrg = OutboxOrg & { personal: boolean };

/** `tem_` and 26 lowercase letters and digits. */
export function newTeamId(): string {
  return `tem_${generateRandomString(26, "a-z", "0-9")}`;
}

/** The ids of the teams `userId` is in, in `orgId`: distinct and sorted, as the claim and the events carry them. */
export async function teamsOfMember(db: Sql, orgId: string, userId: string): Promise<string[]> {
  const { rows } = await sql<{ teamId: string }>`
    select "teamId" from "orgTeamMember" where "organizationId" = ${orgId} and "userId" = ${userId}`.execute(db);
  return sortedTeamIds(rows.map((r) => r.teamId));
}

/** The workspace's teams by name, each with its members. */
export async function listTeams(db: Sql, orgId: string): Promise<TeamView[]> {
  const { rows: teams } = await sql<{ id: string; name: string }>`
    select "id", "name" from "orgTeam" where "organizationId" = ${orgId}`.execute(db);
  if (!teams.length) return [];
  const { rows: members } = await sql<{ teamId: string; userId: string }>`
    select "teamId", "userId" from "orgTeamMember" where "organizationId" = ${orgId}`.execute(db);
  const by = new Map<string, string[]>();
  for (const m of members) by.set(m.teamId, [...(by.get(m.teamId) ?? []), m.userId]);
  return teams
    .map((t) => ({ id: t.id, name: t.name, members: (by.get(t.id) ?? []).sort() }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function roleOf(db: Sql, orgId: string, userId: string): Promise<string | undefined> {
  const { rows } = await sql<{ role: string }>`
    select "role" from "member" where "organizationId" = ${orgId} and "userId" = ${userId}`.execute(db);
  return rows[0]?.role;
}

/**
 * Move the person's membership version forward, then publish their whole
 * footing at it. The footing is read after the version moved: see the module
 * comment for why that ordering is what makes the newest event the truth.
 */
async function publishFooting(security: Security, org: OutboxOrg, userId: string, by: string): Promise<void> {
  const membershipVersion = await bumpMembershipVersion(security.db, org.id, userId);
  const role = await roleOf(security.db, org.id, userId);
  // Removed from the workspace meanwhile: member.removed says it, with a later version.
  if (role === undefined) return;
  const teams = await teamsOfMember(security.db, org.id, userId);
  await security.outbox.enqueue(org, ACCOUNTS_EVENT_TYPES.memberTeamsChanged, accountsUrn("person", userId), {
    org: org.id,
    userId,
    role: memberRoleOf(role),
    teams,
    by,
    membershipVersion,
  });
}

/** Make a team. Owners and admins only; the caller checks the role. Returns the team id, or why not. */
export async function createTeam(security: Security, org: TeamOrg, rawName: string, by: string, ip: string | null = null): Promise<{ id: string } | { refusal: string }> {
  if (org.personal) return { refusal: NO_TEAMS_IN_PERSONAL };
  const name = TeamName.safeParse(rawName);
  if (!name.success) return { refusal: BAD_TEAM_NAME };
  const id = newTeamId();
  const now = Date.now();
  try {
    const { numAffectedRows } = await sql`
      insert into "orgTeam" ("id", "organizationId", "name", "createdAt", "updatedAt")
      select ${id}, ${org.id}, ${name.data}, ${now}, ${now}
      where (select count(*) from "orgTeam" where "organizationId" = ${org.id}) < ${MAX_TEAMS_PER_ORG}`.execute(security.db);
    if (!Number(numAffectedRows ?? 0)) return { refusal: TOO_MANY_TEAMS };
  } catch (err) {
    if (/unique|constraint/i.test(String((err as Error)?.message ?? err))) return { refusal: TEAM_NAME_TAKEN };
    throw err;
  }
  await security.outbox.enqueue(org, ACCOUNTS_EVENT_TYPES.teamUpdated, accountsUrn("team", id), { org: org.id, teamId: id, name: name.data, by });
  await security.audit.record({ action: "team.created", actorType: "user", actorId: by, organizationId: org.id, target: id, ip, detail: {} });
  return { id };
}

/** Rename a team. Owners and admins only. */
export async function renameTeam(security: Security, org: TeamOrg, teamId: string, rawName: string, by: string, ip: string | null = null): Promise<string | undefined> {
  if (!TeamId.safeParse(teamId).success) return NOT_A_TEAM;
  const name = TeamName.safeParse(rawName);
  if (!name.success) return BAD_TEAM_NAME;
  try {
    const { numAffectedRows } = await sql`
      update "orgTeam" set "name" = ${name.data}, "updatedAt" = ${Date.now()} where "id" = ${teamId} and "organizationId" = ${org.id}`.execute(security.db);
    if (!Number(numAffectedRows ?? 0)) return NOT_A_TEAM;
  } catch (err) {
    if (/unique|constraint/i.test(String((err as Error)?.message ?? err))) return TEAM_NAME_TAKEN;
    throw err;
  }
  await security.outbox.enqueue(org, ACCOUNTS_EVENT_TYPES.teamUpdated, accountsUrn("team", teamId), { org: org.id, teamId, name: name.data, by });
  await security.audit.record({ action: "team.renamed", actorType: "user", actorId: by, organizationId: org.id, target: teamId, ip, detail: {} });
  return undefined;
}

/**
 * Put a member in a team. One conditional insert: the team is in the
 * workspace, the person is a member of it, and they are in fewer than
 * `MAX_TEAMS_PER_MEMBER` of its teams. Already in it changes nothing and
 * publishes nothing.
 */
export async function addTeamMember(security: Security, org: TeamOrg, teamId: string, userId: string, by: string, ip: string | null = null): Promise<string | undefined> {
  if (org.personal) return NO_TEAMS_IN_PERSONAL;
  if (!TeamId.safeParse(teamId).success) return NOT_A_TEAM;
  const { numAffectedRows } = await sql`
    insert into "orgTeamMember" ("teamId", "organizationId", "userId", "createdAt")
    select ${teamId}, ${org.id}, ${userId}, ${Date.now()}
    where exists (select 1 from "orgTeam" where "id" = ${teamId} and "organizationId" = ${org.id})
      and exists (select 1 from "member" where "organizationId" = ${org.id} and "userId" = ${userId})
      and (select count(*) from "orgTeamMember" where "organizationId" = ${org.id} and "userId" = ${userId}) < ${MAX_TEAMS_PER_MEMBER}
    on conflict ("teamId", "userId") do nothing`.execute(security.db);
  if (!Number(numAffectedRows ?? 0)) {
    // Say which check failed; nothing was written.
    const { rows: team } = await sql`select 1 from "orgTeam" where "id" = ${teamId} and "organizationId" = ${org.id}`.execute(security.db);
    if (!team.length) return NOT_A_TEAM;
    if ((await roleOf(security.db, org.id, userId)) === undefined) return NOT_A_MEMBER;
    if ((await teamsOfMember(security.db, org.id, userId)).includes(teamId)) return undefined;
    return TOO_MANY_TEAMS_FOR_MEMBER;
  }
  await publishFooting(security, org, userId, by);
  await security.audit.record({ action: "team.member_added", actorType: "user", actorId: by, organizationId: org.id, userId, target: teamId, ip, detail: {} });
  return undefined;
}

/** Take a member out of a team. Not in it changes nothing and publishes nothing. */
export async function removeTeamMember(security: Security, org: TeamOrg, teamId: string, userId: string, by: string, ip: string | null = null): Promise<string | undefined> {
  if (!TeamId.safeParse(teamId).success) return NOT_A_TEAM;
  const { numAffectedRows } = await sql`
    delete from "orgTeamMember" where "teamId" = ${teamId} and "organizationId" = ${org.id} and "userId" = ${userId}`.execute(security.db);
  if (!Number(numAffectedRows ?? 0)) return undefined;
  await publishFooting(security, org, userId, by);
  await security.audit.record({ action: "team.member_removed", actorType: "user", actorId: by, organizationId: org.id, userId, target: teamId, ip, detail: {} });
  return undefined;
}

/**
 * Delete a team. Each member's new footing is published first, then
 * `team.deleted`, so a product that drops the team on `team.deleted` has
 * already moved its members.
 */
export async function deleteTeam(security: Security, org: TeamOrg, teamId: string, by: string, ip: string | null = null): Promise<string | undefined> {
  if (!TeamId.safeParse(teamId).success) return NOT_A_TEAM;
  const { rows: members } = await sql<{ userId: string }>`
    select "userId" from "orgTeamMember" where "teamId" = ${teamId} and "organizationId" = ${org.id}`.execute(security.db);
  await sql`delete from "orgTeamMember" where "teamId" = ${teamId} and "organizationId" = ${org.id}`.execute(security.db);
  const { numAffectedRows } = await sql`delete from "orgTeam" where "id" = ${teamId} and "organizationId" = ${org.id}`.execute(security.db);
  if (!Number(numAffectedRows ?? 0)) return NOT_A_TEAM;
  for (const m of members) await publishFooting(security, org, m.userId, by);
  await security.outbox.enqueue(org, ACCOUNTS_EVENT_TYPES.teamDeleted, accountsUrn("team", teamId), { org: org.id, teamId, by });
  await security.audit.record({ action: "team.deleted", actorType: "user", actorId: by, organizationId: org.id, target: teamId, ip, detail: { members: members.length } });
  return undefined;
}

/**
 * A person left or was removed: they leave every team there. Called before
 * `member.removed` is published, which says it for every product (no
 * `teams_changed` follows: the removal's version is newer).
 */
export async function leaveAllTeams(db: Sql, orgId: string, userId: string): Promise<void> {
  await sql`delete from "orgTeamMember" where "organizationId" = ${orgId} and "userId" = ${userId}`.execute(db);
}

/** A workspace is deleted: its teams go with it, wherever foreign keys are not enforced too. */
export async function deleteOrgTeams(db: Sql, orgId: string): Promise<void> {
  await sql`delete from "orgTeamMember" where "organizationId" = ${orgId}`.execute(db);
  await sql`delete from "orgTeam" where "organizationId" = ${orgId}`.execute(db);
}
