-- ADR 0173. Add the reversible restriction to the same salted receipt
-- event as each permissions revision. No names or connection identifiers.
-- The safety transition and its audit must commit or fail together.
-- Reference this view in the writer so an older schema cannot accept a
-- change without its safety-aware audit. Never project the session token.
create view "mcpSafetySession" as
  select s.id, s."userId" from "session" s
    join "user" u on u.id = s."userId" and u."emailVerified" = 1
    where unixepoch(s."expiresAt") > unixepoch();

drop trigger "mcpBoundary_created";
drop trigger "mcpBoundary_changed";

create trigger "mcpBoundary_created" after insert on "mcpBoundary" begin
  insert into "auditLog" ("id", "at", "organizationId", "userId", "actorType", "actorId", "action", "target", "outcome", "traceId", "detail")
  values ('aud_' || lower(hex(randomblob(12))), new.updatedAt, new.organizationId, new.updatedBy, 'user', new.updatedBy, 'mcp_permissions.changed',
    new.kind, 'success', new.traceId, json_patch(json_object('revision', new.revision, 'mode', json_extract(new.boundary, '$.mode'),
      'requireSelection', coalesce(json_extract(new.boundary, '$.requireSelection'), 0)),
      json_object('expiresAt', json_extract(new.boundary, '$.expiresAt'),
        'safety', json_extract(new.boundary,'$.safety'),
        'receipt', case when json_extract(new.receipt,'$.revision') = new.revision then json_extract(new.receipt,'$.digest') end)));
  select case when (json_type(new.boundary,'$.safety') is not null) and changes() <> 1
    then raise(abort, 'missing safety audit') end;
end;

create trigger "mcpBoundary_changed" after update on "mcpBoundary" begin
  insert into "auditLog" ("id", "at", "organizationId", "userId", "actorType", "actorId", "action", "target", "outcome", "traceId", "detail")
  values ('aud_' || lower(hex(randomblob(12))), new.updatedAt, new.organizationId, new.updatedBy, 'user', new.updatedBy, 'mcp_permissions.changed',
    new.kind, 'success', new.traceId, json_patch(json_object('revision', new.revision, 'mode', json_extract(new.boundary, '$.mode'),
      'requireSelection', coalesce(json_extract(new.boundary, '$.requireSelection'), 0), 'previous', json_extract(old.boundary, '$.mode'),
      'previousRequireSelection', coalesce(json_extract(old.boundary, '$.requireSelection'), 0)),
      json_object('expiresAt', json_extract(new.boundary, '$.expiresAt'),
        'safety', json_extract(new.boundary,'$.safety'), 'previousSafety', json_extract(old.boundary,'$.safety'),
        'previousExpiresAt', json_extract(old.boundary, '$.expiresAt'),
        'receipt', case when new.receipt is not old.receipt and json_extract(new.receipt,'$.revision') = new.revision
          then json_extract(new.receipt,'$.digest') end,
        'previousReceipt', case when json_extract(old.receipt,'$.revision') = old.revision then json_extract(old.receipt,'$.digest') end)));
  select case when (json_type(new.boundary,'$.safety') is not null or json_type(old.boundary,'$.safety') is not null) and changes() <> 1
    then raise(abort, 'missing safety audit') end;
end;
