-- The event types an installation grants on the bus (src/installations.ts `installationGrant`,
-- specs/events.md "Installations"): the manifest's `events.subscribes` filters at install time.
-- NULL on rows installed before this column: those grant what the manifest declares now.
-- test/migration.test.ts fails if it drifts from the Better Auth schema.

alter table "appInstallation" add column "subscribes" text;
