-- ADR 0199. Keep safety, input and receipt checks from 0035. The
-- existing agentReadRevision marks edits to either the workspace
-- client rule or the requirement for one named agent. Only one of
-- the fields can appear in a valid selection. No row rewrite.
drop trigger "mcpBoundary_created";
drop trigger "mcpBoundary_changed";

-- Keep private choices in Accounts. Only counts and the existing
-- salted whole-document receipt go into the audit record.

create trigger "mcpBoundary_created" after insert on "mcpBoundary" begin
  select case when json_type(new.boundary,'$.clients.agentReads') is not null and
    (new.kind <> 'workspace' or json_type(new.boundary,'$.clients.agents') is not 'true'
      or json_type(new.boundary,'$.clients.agentReads') is not 'text'
      or json_extract(new.boundary,'$.clients.agentReads') not in ('once','fixed','selected'))
    then raise(abort, 'invalid agent rule') end;
  select case when json_type(new.boundary,'$.agentReads') is not null and
    (new.kind <> 'agent' or json_type(new.boundary,'$.clients') is not null
      or json_type(new.boundary,'$.agentReads') is not 'text'
      or json_extract(new.boundary,'$.agentReads') not in ('once','fixed','selected'))
    then raise(abort, 'invalid agent rule') end;
  select case when json_type(new.boundary,'$.clients.agentReads') is not null
    or json_type(new.boundary,'$.agentReads') is not null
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
        'agentReads', json_extract(new.boundary,'$.agentReads'),
        'inputRules', (select sum(json_array_length(value,'$.rules')) from json_each(new.boundary,'$.inputLimits')),
        'changeApproval', json_extract(new.boundary,'$.changeApproval'),
        'changeReview', json_extract(new.boundary,'$.requireChangeReview'),
        'safety', json_extract(new.boundary,'$.safety'),
        'receipt', case when json_extract(new.receipt,'$.revision') = new.revision then json_extract(new.receipt,'$.digest') end)));
  select case when (json_type(new.boundary,'$.clients') is not null
    or json_type(new.boundary,'$.agentReads') is not null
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
      or json_extract(new.boundary,'$.clients.agentReads') not in ('once','fixed','selected'))
    then raise(abort, 'invalid agent rule') end;
  select case when json_type(new.boundary,'$.agentReads') is not null and
    (new.kind <> 'agent' or json_type(new.boundary,'$.clients') is not null
      or json_type(new.boundary,'$.agentReads') is not 'text'
      or json_extract(new.boundary,'$.agentReads') not in ('once','fixed','selected'))
    then raise(abort, 'invalid agent rule') end;
  select case when json_extract(new.boundary,'$.clients.agentReads') is not json_extract(old.boundary,'$.clients.agentReads')
    or json_extract(new.boundary,'$.agentReads') is not json_extract(old.boundary,'$.agentReads')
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
        'agentReads', json_extract(new.boundary,'$.agentReads'),
        'inputRules', (select sum(json_array_length(value,'$.rules')) from json_each(new.boundary,'$.inputLimits')),
        'changeApproval', json_extract(new.boundary,'$.changeApproval'),
        'changeReview', json_extract(new.boundary,'$.requireChangeReview'),
        'safety', json_extract(new.boundary,'$.safety'),
        'previousAgentReads', json_extract(old.boundary,'$.agentReads'),
        'previousInputRules', (select sum(json_array_length(value,'$.rules')) from json_each(old.boundary,'$.inputLimits')),
        'previousChangeApproval', json_extract(old.boundary,'$.changeApproval'),
        'previousChangeReview', json_extract(old.boundary,'$.requireChangeReview'), 'previousSafety', json_extract(old.boundary,'$.safety'),
        'previousExpiresAt', json_extract(old.boundary, '$.expiresAt'),
        'receipt', case when new.receipt is not old.receipt and json_extract(new.receipt,'$.revision') = new.revision
          then json_extract(new.receipt,'$.digest') end,
        'previousReceipt', case when json_extract(old.receipt,'$.revision') = old.revision then json_extract(old.receipt,'$.digest') end)));
  select case when (json_type(new.boundary,'$.clients') is not null
    or json_type(new.boundary,'$.agentReads') is not null
    or json_type(old.boundary,'$.clients') is not null
    or json_type(old.boundary,'$.agentReads') is not null
    or json_type(new.boundary,'$.inputLimits') is not null or json_type(old.boundary,'$.inputLimits') is not null
    or json_type(new.boundary,'$.changeApproval') is not null
    or json_type(new.boundary,'$.requireChangeReview') is not null
    or json_type(new.boundary,'$.safety') is not null or json_type(old.boundary,'$.safety') is not null
    or json_type(old.boundary,'$.changeApproval') is not null
    or json_type(old.boundary,'$.requireChangeReview') is not null) and changes() <> 1
    then raise(abort, 'missing safety audit') end;
end;

-- A previous editor can use an upsert but cannot replace a credential
-- requirement through the insert path. Check the existing row before
-- conflict handling, even when SQLite recursive triggers are disabled.
create trigger "mcpBoundary_agent_insert" before insert on "mcpBoundary"
when exists (
  select 1 from "mcpBoundary" b where b."organizationId"=new."organizationId" and b.selector=new.selector
    and (json_type(b.boundary,'$.agentReads') is not null or json_type(b.boundary,'$.clients.agentReads') is not null)
    and (b.kind is not new.kind or
      ((json_extract(new.boundary,'$.agentReads') is not json_extract(b.boundary,'$.agentReads')
        or json_extract(new.boundary,'$.clients.agentReads') is not json_extract(b.boundary,'$.clients.agentReads'))
        and (new.revision <> b.revision + 1 or new.agentReadRevision <> new.revision
          or json_extract(new.receipt,'$.revision') is not new.revision)))
) begin
  select raise(abort, 'agent edit required');
end;

-- An update never renames a saved target. Protect the source and
-- destination even for UPDATE OR REPLACE. Organization deletion still
-- removes its rows through the existing foreign key.
create trigger "mcpBoundary_identity" before update of "organizationId", selector, kind on "mcpBoundary"
when old."organizationId" is not new."organizationId" or old.selector is not new.selector or old.kind is not new.kind begin
  select raise(abort, 'immutable permission target');
end;
create trigger "mcpBoundary_agent_delete" before delete on "mcpBoundary"
when (json_type(old.boundary,'$.agentReads') is not null or json_type(old.boundary,'$.clients.agentReads') is not null)
  and exists (select 1 from organization where id=old."organizationId") begin
  select raise(abort, 'agent edit required');
end;
