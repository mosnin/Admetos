-- ADR 0193. A writer changing the optional rules must advance the
-- input revision explicitly. A prior build cannot accidentally clear
-- them on an upsert. Ordinary edits retain the last input revision.
alter table "mcpBoundary" add column "inputRevision" integer not null default 0
  check (typeof("inputRevision") = 'integer' and "inputRevision" between 0 and "revision");

drop trigger "mcpBoundary_created";
drop trigger "mcpBoundary_changed";

-- Keep private choices in Accounts. Only counts and the existing
-- salted whole-document receipt go into the audit record.

create trigger "mcpBoundary_created" after insert on "mcpBoundary" begin
  select case when json_type(new.boundary,'$.inputLimits') is not null
    and (new.inputRevision <> new.revision or json_extract(new.receipt,'$.revision') is not new.revision)
    then raise(abort, 'input edit required') end;
  select case when json_type(new.boundary,'$.inputLimits') is not null and
    (json_type(new.boundary,'$.inputLimits') is not 'array'
     or length(cast(json_extract(new.boundary,'$.inputLimits') as blob)) > 16384
     or not coalesce((select sum(json_array_length(value,'$.rules')) from json_each(new.boundary,'$.inputLimits')) between 1 and 32, 0))
    then raise(abort, 'invalid input limits') end;
  insert into "auditLog" ("id", "at", "organizationId", "userId", "actorType", "actorId", "action", "target", "outcome", "traceId", "detail")
  values ('aud_' || lower(hex(randomblob(12))), new.updatedAt, new.organizationId, new.updatedBy, 'user', new.updatedBy, 'mcp_permissions.changed',
    new.kind, 'success', new.traceId, json_patch(json_object('revision', new.revision, 'mode', json_extract(new.boundary, '$.mode'),
      'requireSelection', coalesce(json_extract(new.boundary, '$.requireSelection'), 0)),
      json_object('expiresAt', json_extract(new.boundary, '$.expiresAt'),
        'inputRules', (select sum(json_array_length(value,'$.rules')) from json_each(new.boundary,'$.inputLimits')),
        'changeApproval', json_extract(new.boundary,'$.changeApproval'),
        'changeReview', json_extract(new.boundary,'$.requireChangeReview'),
        'safety', json_extract(new.boundary,'$.safety'),
        'receipt', case when json_extract(new.receipt,'$.revision') = new.revision then json_extract(new.receipt,'$.digest') end)));
  select case when (json_type(new.boundary,'$.inputLimits') is not null
    or json_type(new.boundary,'$.changeApproval') is not null
    or json_type(new.boundary,'$.requireChangeReview') is not null
    or json_type(new.boundary,'$.safety') is not null) and changes() <> 1
    then raise(abort, 'missing safety audit') end;
end;

create trigger "mcpBoundary_changed" after update on "mcpBoundary" begin
  select case when json_extract(new.boundary,'$.inputLimits') is not json_extract(old.boundary,'$.inputLimits')
    then case when new.revision <> old.revision + 1 or new.inputRevision <> new.revision
      or json_extract(new.receipt,'$.revision') is not new.revision
      then raise(abort, 'input edit required') end
    else case when new.inputRevision <> old.inputRevision then raise(abort, 'unexpected input revision') end end;
  select case when json_type(new.boundary,'$.inputLimits') is not null and
    (json_type(new.boundary,'$.inputLimits') is not 'array'
     or length(cast(json_extract(new.boundary,'$.inputLimits') as blob)) > 16384
     or not coalesce((select sum(json_array_length(value,'$.rules')) from json_each(new.boundary,'$.inputLimits')) between 1 and 32, 0))
    then raise(abort, 'invalid input limits') end;
  insert into "auditLog" ("id", "at", "organizationId", "userId", "actorType", "actorId", "action", "target", "outcome", "traceId", "detail")
  values ('aud_' || lower(hex(randomblob(12))), new.updatedAt, new.organizationId, new.updatedBy, 'user', new.updatedBy, 'mcp_permissions.changed',
    new.kind, 'success', new.traceId, json_patch(json_object('revision', new.revision, 'mode', json_extract(new.boundary, '$.mode'),
      'requireSelection', coalesce(json_extract(new.boundary, '$.requireSelection'), 0), 'previous', json_extract(old.boundary, '$.mode'),
      'previousRequireSelection', coalesce(json_extract(old.boundary, '$.requireSelection'), 0)),
      json_object('expiresAt', json_extract(new.boundary, '$.expiresAt'),
        'inputRules', (select sum(json_array_length(value,'$.rules')) from json_each(new.boundary,'$.inputLimits')),
        'changeApproval', json_extract(new.boundary,'$.changeApproval'),
        'changeReview', json_extract(new.boundary,'$.requireChangeReview'),
        'safety', json_extract(new.boundary,'$.safety'),
        'previousInputRules', (select sum(json_array_length(value,'$.rules')) from json_each(old.boundary,'$.inputLimits')),
        'previousChangeApproval', json_extract(old.boundary,'$.changeApproval'),
        'previousChangeReview', json_extract(old.boundary,'$.requireChangeReview'), 'previousSafety', json_extract(old.boundary,'$.safety'),
        'previousExpiresAt', json_extract(old.boundary, '$.expiresAt'),
        'receipt', case when new.receipt is not old.receipt and json_extract(new.receipt,'$.revision') = new.revision
          then json_extract(new.receipt,'$.digest') end,
        'previousReceipt', case when json_extract(old.receipt,'$.revision') = old.revision then json_extract(old.receipt,'$.digest') end)));
  select case when (json_type(new.boundary,'$.inputLimits') is not null or json_type(old.boundary,'$.inputLimits') is not null
    or json_type(new.boundary,'$.changeApproval') is not null
    or json_type(new.boundary,'$.requireChangeReview') is not null
    or json_type(new.boundary,'$.safety') is not null or json_type(old.boundary,'$.safety') is not null
    or json_type(old.boundary,'$.changeApproval') is not null
    or json_type(old.boundary,'$.requireChangeReview') is not null) and changes() <> 1
    then raise(abort, 'missing safety audit') end;
end;
