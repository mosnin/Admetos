-- Agents Govern vouched for (src/agents.ts, ADR 0011): one row per agent id, bound to the org of its
-- first agent token, with its display name and an operator kill switch. Generated with better-auth
-- getMigrations (sqlite); test/migration.test.ts fails if it drifts.

create table "agentPrincipal" ("id" text not null primary key, "agentId" text not null unique, "organizationId" text not null references "organization" ("id") on delete cascade, "name" text not null, "status" text not null, "appId" text not null, "createdAt" date not null, "updatedAt" date not null);

create index "agentPrincipal_organizationId_idx" on "agentPrincipal" ("organizationId");
