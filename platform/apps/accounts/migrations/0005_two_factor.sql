-- Two-step verification (ADR 0014): the twoFactor plugin's flag on the user and its table (an
-- authenticator secret and backup codes, both encrypted, and the lockout counter). Email codes live in
-- "verification" and need no table. Generated with better-auth getMigrations (sqlite);
-- test/migration.test.ts fails if it drifts.

alter table "user" add column "twoFactorEnabled" integer default 0;

create table "twoFactor" ("id" text not null primary key, "secret" text not null, "backupCodes" text not null, "userId" text not null references "user" ("id") on delete cascade, "verified" integer, "failedVerificationCount" integer, "lockedUntil" date);

create index "twoFactor_secret_idx" on "twoFactor" ("secret");

create index "twoFactor_userId_idx" on "twoFactor" ("userId");
