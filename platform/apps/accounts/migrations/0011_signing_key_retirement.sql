-- signingKeyRetirement: an operator's immediate retirement of a signing key (src/keys.ts, ADR 0028),
-- carried out after the request in resumable steps: announce to every workspace, revoke the
-- refresh tokens issued while the key was current, end the sessions alive then. `phase` and
-- `orgCursor` say where it stands; `leaseUntil` keeps two drives off the same row, and a drive
-- that dies leaves it to run out. `sessions` is the count to end, taken when the key was retired.
-- Finished rows are deleted after 30 days (src/retention.ts); the audit log keeps the record.

create table "signingKeyRetirement" ("kid" text not null primary key, "windowFrom" integer not null, "windowTo" integer not null, "sessions" integer not null, "phase" text not null, "orgCursor" text, "leaseUntil" integer, "startedAt" integer not null, "finishedAt" integer);

create index "signingKeyRetirement_finishedAt_idx" on "signingKeyRetirement" ("finishedAt");
