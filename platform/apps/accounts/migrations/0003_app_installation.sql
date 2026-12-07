-- App installations (src/installations.ts, ADR 0010): an org admin's grant of an app's declared
-- scopes to the org; one row per (org, app). Generated with better-auth getMigrations (sqlite);
-- test/migration.test.ts fails if it drifts.

create table "appInstallation" ("id" text not null primary key, "organizationId" text not null references "organization" ("id") on delete cascade, "appId" text not null, "scopes" text not null, "status" text not null, "installedBy" text not null, "createdAt" date not null, "updatedAt" date not null, "removedAt" date, "removedBy" text);

create index "appInstallation_organizationId_idx" on "appInstallation" ("organizationId");

create unique index "appInstallation_organizationId_appId_uidx" on "appInstallation" ("organizationId", "appId");
