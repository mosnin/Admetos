-- Teams inside a workspace (ADR 0042, src/teams.ts). A team is a named set of the workspace's
-- members. Accounts' own tables beside Better Auth's, read and written with raw SQL; named orgTeam
-- so Better Auth's optional teams feature can never claim the same names.
--
-- orgTeam: one row per team. The name is unique in its workspace whatever its letter case.
-- orgTeamMember: one row per (team, person). organizationId is kept on the row so a person's teams
-- in a workspace are one index read (the token's org.teams claim) and their removal one statement.
-- Every change to a person's teams moves their membershipVersion (0012) forward, as a role change
-- does: teams are part of the membership's footing. Ids only.

create table "orgTeam" ("id" text not null primary key, "organizationId" text not null references "organization" ("id") on delete cascade, "name" text not null, "createdAt" integer not null, "updatedAt" integer not null);

create unique index "orgTeam_organizationId_name_uidx" on "orgTeam" ("organizationId", lower("name"));

create table "orgTeamMember" ("teamId" text not null references "orgTeam" ("id") on delete cascade, "organizationId" text not null, "userId" text not null, "createdAt" integer not null, primary key ("teamId", "userId"));

create index "orgTeamMember_organizationId_userId_idx" on "orgTeamMember" ("organizationId", "userId");
