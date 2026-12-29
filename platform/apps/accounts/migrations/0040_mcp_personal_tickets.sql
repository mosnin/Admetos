-- ADR 0205. A client review can edit both personal credential rules
-- and the agent rule together. Each has an independent revision.
alter table "mcpBoundary" add column "ticketRevision" integer not null default 0
  check (typeof("ticketRevision")='integer' and "ticketRevision" between 0 and revision);

-- Validate both arms of an upsert. A legacy editor can preserve a rule
-- while changing unrelated settings but cannot clear or install it.
create trigger "mcpBoundary_tickets_created" after insert on "mcpBoundary" begin
  select case when (json_type(new.boundary,'$.clients.requireOAuthTickets') is not null
    or json_type(new.boundary,'$.clients.requireKeyTickets') is not null)
    and (new.kind <> 'workspace' or new.selector <> '["workspace"]'
      or coalesce(json_type(new.boundary,'$.clients.requireOAuthTickets'),'true') <> 'true'
      or (json_type(new.boundary,'$.clients.requireKeyTickets') is not null
        and (json_type(new.boundary,'$.clients.requireKeyTickets') is not 'true'
          or json_type(new.boundary,'$.clients.keys') is not 'true')))
    then raise(abort, 'invalid personal ticket rule') end;
  select case when (json_type(new.boundary,'$.clients.requireOAuthTickets') is not null
    or json_type(new.boundary,'$.clients.requireKeyTickets') is not null)
    then case when new.revision <> 1 or new.ticketRevision <> new.revision
        or json_extract(new.receipt,'$.revision') is not new.revision
      then raise(abort, 'personal ticket edit required') end
    else case when new.ticketRevision <> 0 then raise(abort, 'unexpected ticket revision') end end;
end;

create trigger "mcpBoundary_tickets_changed" after update on "mcpBoundary" begin
  select case when (json_type(new.boundary,'$.clients.requireOAuthTickets') is not null
    or json_type(new.boundary,'$.clients.requireKeyTickets') is not null)
    and (new.kind <> 'workspace' or new.selector <> '["workspace"]'
      or coalesce(json_type(new.boundary,'$.clients.requireOAuthTickets'),'true') <> 'true'
      or (json_type(new.boundary,'$.clients.requireKeyTickets') is not null
        and (json_type(new.boundary,'$.clients.requireKeyTickets') is not 'true'
          or json_type(new.boundary,'$.clients.keys') is not 'true')))
    then raise(abort, 'invalid personal ticket rule') end;
  select case when json_type(new.boundary,'$.clients.requireOAuthTickets') is not json_type(old.boundary,'$.clients.requireOAuthTickets')
    or json_type(new.boundary,'$.clients.requireKeyTickets') is not json_type(old.boundary,'$.clients.requireKeyTickets')
    then case when new.revision <> old.revision + 1 or new.ticketRevision <> new.revision
        or json_extract(new.receipt,'$.revision') is not new.revision
      then raise(abort, 'personal ticket edit required') end
    else case when new.ticketRevision <> old.ticketRevision then raise(abort, 'unexpected ticket revision') end end;
end;

-- SQLite may skip delete triggers on REPLACE. Protect the workspace
-- tuple and reject an explicit collision on its internal row number.
create trigger "mcpBoundary_tickets_insert" before insert on "mcpBoundary"
when exists (
  select 1 from "mcpBoundary" b
  where ((b."organizationId"=new."organizationId" and b.selector=new.selector) or b.rowid=new.rowid)
    and (json_type(b.boundary,'$.clients.requireOAuthTickets') is not null
    or json_type(b.boundary,'$.clients.requireKeyTickets') is not null)
    and (b.kind is not new.kind or b.rowid=new.rowid or new.revision <> b.revision + 1
      or ((json_type(new.boundary,'$.clients.requireOAuthTickets') is not json_type(b.boundary,'$.clients.requireOAuthTickets')
    or json_type(new.boundary,'$.clients.requireKeyTickets') is not json_type(b.boundary,'$.clients.requireKeyTickets'))
        and (new.ticketRevision <> new.revision or json_extract(new.receipt,'$.revision') is not new.revision)))
) begin
  select raise(abort, 'personal ticket edit required');
end;
create trigger "mcpBoundary_tickets_rowid" before update on "mcpBoundary"
when old.rowid is not new.rowid begin
  select raise(abort, 'immutable permission row');
end;
create trigger "mcpBoundary_tickets_delete" before delete on "mcpBoundary"
when (json_type(old.boundary,'$.clients.requireOAuthTickets') is not null
    or json_type(old.boundary,'$.clients.requireKeyTickets') is not null)
  and exists (select 1 from organization where id=old."organizationId") begin
  select raise(abort, 'personal ticket edit required');
end;

-- The audit contains only mode bits, counts and the same workspace
-- settings as 0035. Keep the paired safety audit required by 0037.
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
      'oauthTickets', coalesce(json_extract(new.boundary,'$.clients.requireOAuthTickets'), 0),
      'keyTickets', coalesce(json_extract(new.boundary,'$.clients.requireKeyTickets'), 0),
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
      'oauthTickets', coalesce(json_extract(new.boundary,'$.clients.requireOAuthTickets'), 0),
      'keyTickets', coalesce(json_extract(new.boundary,'$.clients.requireKeyTickets'), 0),
      'dpop', coalesce(json_extract(new.boundary,'$.clients.requireDpop'), 0), 'oauth', coalesce(json_extract(new.boundary, '$.clients.oauth'), 'all'),
      'approved', coalesce(json_array_length(new.boundary,'$.clients.approved'), 0), 'keys', coalesce(json_extract(new.boundary,'$.clients.keys'), 1),
      'specialists', coalesce(json_extract(new.boundary,'$.clients.specialists'), 1), 'agents', coalesce(json_extract(new.boundary,'$.clients.agents'), 1)));
  select case when changes() <> 1 then raise(abort, 'missing client audit') end;
end;
