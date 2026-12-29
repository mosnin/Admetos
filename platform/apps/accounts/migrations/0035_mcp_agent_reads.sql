-- ADR 0196. Preserve the input and safety checks from 0034. An
-- older writer lacks the revision marker for an agent read rule.
alter table "mcpBoundary" add column "agentReadRevision" integer not null default 0
  check (typeof("agentReadRevision") = 'integer' and "agentReadRevision" between 0 and "revision");

drop trigger "mcpBoundary_created";
drop trigger "mcpBoundary_changed";

-- Keep private choices in Accounts. Only counts and the existing
-- salted whole-document receipt go into the audit record.

create trigger "mcpBoundary_created" after insert on "mcpBoundary" begin
  select case when json_type(new.boundary,'$.clients.agentReads') is not null and
    (new.kind <> 'workspace' or json_type(new.boundary,'$.clients.agents') is not 'true'
      or json_type(new.boundary,'$.clients.agentReads') is not 'text'
      or json_extract(new.boundary,'$.clients.agentReads') not in ('fixed','selected'))
    then raise(abort, 'invalid agent rule') end;
  select case when json_type(new.boundary,'$.clients.agentReads') is not null
    then case when new.agentReadRevision <> new.revision or json_extract(new.receipt,'$.revision') is not new.revision
      then raise(abort, 'agent edit required') end
    else case when new.agentReadRevision <> 0 then raise(abort, 'unexpected agent revision') end end;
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
  select case when (json_type(new.boundary,'$.clients') is not null
    or json_type(new.boundary,'$.inputLimits') is not null
    or json_type(new.boundary,'$.changeApproval') is not null
    or json_type(new.boundary,'$.requireChangeReview') is not null
    or json_type(new.boundary,'$.safety') is not null) and changes() <> 1
    then raise(abort, 'missing safety audit') end;
end;

create trigger "mcpBoundary_changed" after update on "mcpBoundary" begin
  select case when json_type(new.boundary,'$.clients.agentReads') is not null and
    (new.kind <> 'workspace' or json_type(new.boundary,'$.clients.agents') is not 'true'
      or json_type(new.boundary,'$.clients.agentReads') is not 'text'
      or json_extract(new.boundary,'$.clients.agentReads') not in ('fixed','selected'))
    then raise(abort, 'invalid agent rule') end;
  select case when json_extract(new.boundary,'$.clients.agentReads') is not json_extract(old.boundary,'$.clients.agentReads')
    then case when new.revision <> old.revision + 1 or new.agentReadRevision <> new.revision
      or json_extract(new.receipt,'$.revision') is not new.revision
      then raise(abort, 'agent edit required') end
    else case when new.agentReadRevision <> old.agentReadRevision then raise(abort, 'unexpected agent revision') end end;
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
  select case when (json_type(new.boundary,'$.clients') is not null
    or json_type(old.boundary,'$.clients') is not null
    or json_type(new.boundary,'$.inputLimits') is not null or json_type(old.boundary,'$.inputLimits') is not null
    or json_type(new.boundary,'$.changeApproval') is not null
    or json_type(new.boundary,'$.requireChangeReview') is not null
    or json_type(new.boundary,'$.safety') is not null or json_type(old.boundary,'$.safety') is not null
    or json_type(old.boundary,'$.changeApproval') is not null
    or json_type(old.boundary,'$.requireChangeReview') is not null) and changes() <> 1
    then raise(abort, 'missing safety audit') end;
end;

-- Retain the existing per-workspace client audit. Capture the effective
-- agent restriction too, including the return to general access or off.
drop trigger "mcpBoundary_clients_created";
drop trigger "mcpBoundary_clients_changed";

create trigger "mcpBoundary_clients_created" after insert on "mcpBoundary"
when new.kind = 'workspace' and json_type(new.boundary, '$.clients') = 'object'
begin
  insert into "auditLog" ("id","at","organizationId","userId","actorType","actorId","action","target","outcome","traceId","detail")
  values ('aud_' || lower(hex(randomblob(12))), new.updatedAt, new.organizationId, new.updatedBy, 'user', new.updatedBy, 'mcp_clients.changed',
    'workspace', 'success', new.traceId, json_object('revision', new.revision,
      'agentReads', case when json_extract(new.boundary,'$.clients.agents') = 0 then 'off'
        else coalesce(json_extract(new.boundary,'$.clients.agentReads'), 'general') end,
      'dpop', coalesce(json_extract(new.boundary,'$.clients.requireDpop'), 0), 'oauth', json_extract(new.boundary, '$.clients.oauth'),
      'approved', json_array_length(new.boundary,'$.clients.approved'), 'keys', json_extract(new.boundary,'$.clients.keys'),
      'specialists', json_extract(new.boundary,'$.clients.specialists'), 'agents', json_extract(new.boundary,'$.clients.agents')));
  select case when changes() <> 1 then raise(abort, 'missing client audit') end;
end;

create trigger "mcpBoundary_clients_changed" after update on "mcpBoundary"
when new.kind = 'workspace' and json_extract(new.boundary,'$.clients') is not json_extract(old.boundary,'$.clients')
begin
  insert into "auditLog" ("id","at","organizationId","userId","actorType","actorId","action","target","outcome","traceId","detail")
  values ('aud_' || lower(hex(randomblob(12))), new.updatedAt, new.organizationId, new.updatedBy, 'user', new.updatedBy, 'mcp_clients.changed',
    'workspace', 'success', new.traceId, json_object('revision', new.revision,
      'agentReads', case when json_extract(new.boundary,'$.clients.agents') = 0 then 'off'
        else coalesce(json_extract(new.boundary,'$.clients.agentReads'), 'general') end,
      'dpop', coalesce(json_extract(new.boundary,'$.clients.requireDpop'), 0), 'oauth', coalesce(json_extract(new.boundary, '$.clients.oauth'), 'all'),
      'approved', coalesce(json_array_length(new.boundary,'$.clients.approved'), 0), 'keys', coalesce(json_extract(new.boundary,'$.clients.keys'), 1),
      'specialists', coalesce(json_extract(new.boundary,'$.clients.specialists'), 1), 'agents', coalesce(json_extract(new.boundary,'$.clients.agents'), 1)));
  select case when changes() <> 1 then raise(abort, 'missing client audit') end;
end;
