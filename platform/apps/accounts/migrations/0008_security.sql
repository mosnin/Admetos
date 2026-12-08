-- Security tables Accounts reads and writes with raw SQL, outside Better Auth's schema.
--
-- rateLimitHit: one row per counted action (src/limits.ts). A limit is a sliding
-- window over these rows, so it holds across Worker isolates and deploys. The
-- cron deletes expired rows.
--
-- auditLog: the append-only security audit log (src/audit.ts, specs/console.md
-- "Audit log"). The triggers refuse every UPDATE and DELETE, so a row cannot be
-- rewritten or removed, by Accounts or by anyone with the database binding.
-- No foreign keys: a row about a deleted workspace or account stays.
--
-- eventOutbox: platform events Accounts publishes on the bus (src/outbox.ts,
-- specs/events.md "Platform publishers"), written in the same request as the
-- change and sent by the request and the cron until the bus takes them.

create table "rateLimitHit" ("key" text not null, "at" integer not null, "expiresAt" integer not null);

create index "rateLimitHit_key_at_idx" on "rateLimitHit" ("key", "at");

create index "rateLimitHit_expiresAt_idx" on "rateLimitHit" ("expiresAt");

create table "auditLog" ("seq" integer primary key autoincrement, "id" text not null unique, "at" integer not null, "organizationId" text, "userId" text, "actorType" text not null, "actorId" text not null, "action" text not null, "target" text, "outcome" text not null, "ip" text, "traceId" text, "detail" text);

create index "auditLog_organizationId_seq_idx" on "auditLog" ("organizationId", "seq");

create index "auditLog_userId_seq_idx" on "auditLog" ("userId", "seq");

create trigger "auditLog_no_update" before update on "auditLog" begin select raise(abort, 'auditLog is append-only'); end;

create trigger "auditLog_no_delete" before delete on "auditLog" begin select raise(abort, 'auditLog is append-only'); end;

create table "eventOutbox" ("id" text not null primary key, "organizationId" text not null, "orgSlug" text not null, "orgName" text not null, "envelope" text not null, "createdAt" integer not null, "attempts" integer not null default 0, "nextAttemptAt" integer not null, "sentAt" integer, "lastError" text);

create index "eventOutbox_pending_idx" on "eventOutbox" ("sentAt", "nextAttemptAt");
