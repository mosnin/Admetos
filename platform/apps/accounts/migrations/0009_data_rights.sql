-- Data rights and retention (src/rights.ts, src/retention.ts, ADR 0020).
--
-- The audit log stays append-only with two narrow exceptions, both enforced
-- here so no code path (and nobody with the database binding) can widen them:
--
-- 1. Erasing an account clears the IP of the rows about that person
--    (src/rights.ts). The only UPDATE allowed sets "ip" to null and leaves
--    every other column as it was.
-- 2. The retention job deletes rows past the retention window
--    (src/retention.ts). A DELETE is refused for any row younger than 365
--    days, whatever the job is configured to keep.

drop trigger "auditLog_no_update";

drop trigger "auditLog_no_delete";

create trigger "auditLog_no_update" before update on "auditLog"
when not (
  new."ip" is null
  and new."seq" is old."seq" and new."id" is old."id" and new."at" is old."at"
  and new."organizationId" is old."organizationId" and new."userId" is old."userId"
  and new."actorType" is old."actorType" and new."actorId" is old."actorId"
  and new."action" is old."action" and new."target" is old."target"
  and new."outcome" is old."outcome" and new."traceId" is old."traceId" and new."detail" is old."detail"
)
begin select raise(abort, 'auditLog is append-only'); end;

create trigger "auditLog_no_delete" before delete on "auditLog"
when old."at" > (cast(strftime('%s', 'now') as integer) - 365 * 86400) * 1000
begin select raise(abort, 'auditLog is append-only'); end;

create index "auditLog_actorId_idx" on "auditLog" ("actorId");
