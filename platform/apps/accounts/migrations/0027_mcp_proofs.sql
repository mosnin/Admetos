-- Upgrading a registration changes which tokens the workspace can accept.
-- A later return to the old profile must not restore a previous review.
create trigger "oauthClient_mcp_dpop_revision" after update of "dpopBoundAccessTokens" on "oauthClient"
when coalesce(new.dpopBoundAccessTokens,0) is not coalesce(old.dpopBoundAccessTokens,0)
begin
  update "oauthClient" set "mcpRevision" = old.mcpRevision + 1 where id = new.id;
end;

-- Preserve the two existing audit events, including the return to defaults.
drop trigger "mcpBoundary_clients_created";
drop trigger "mcpBoundary_clients_changed";

create trigger "mcpBoundary_clients_created" after insert on "mcpBoundary"
when new.kind = 'workspace' and json_type(new.boundary, '$.clients') = 'object'
begin
  insert into "auditLog" ("id","at","organizationId","userId","actorType","actorId","action","target","outcome","traceId","detail")
  values ('aud_' || lower(hex(randomblob(12))), new.updatedAt, new.organizationId, new.updatedBy, 'user', new.updatedBy, 'mcp_clients.changed',
    'workspace', 'success', new.traceId, json_object('revision', new.revision,
      'dpop', coalesce(json_extract(new.boundary,'$.clients.requireDpop'), 0), 'oauth', json_extract(new.boundary, '$.clients.oauth'),
      'approved', json_array_length(new.boundary,'$.clients.approved'), 'keys', json_extract(new.boundary,'$.clients.keys'),
      'specialists', json_extract(new.boundary,'$.clients.specialists'), 'agents', json_extract(new.boundary,'$.clients.agents')));
end;

create trigger "mcpBoundary_clients_changed" after update on "mcpBoundary"
when new.kind = 'workspace' and json_extract(new.boundary,'$.clients') is not json_extract(old.boundary,'$.clients')
begin
  insert into "auditLog" ("id","at","organizationId","userId","actorType","actorId","action","target","outcome","traceId","detail")
  values ('aud_' || lower(hex(randomblob(12))), new.updatedAt, new.organizationId, new.updatedBy, 'user', new.updatedBy, 'mcp_clients.changed',
    'workspace', 'success', new.traceId, json_object('revision', new.revision,
      'dpop', coalesce(json_extract(new.boundary,'$.clients.requireDpop'), 0), 'oauth', coalesce(json_extract(new.boundary, '$.clients.oauth'), 'all'),
      'approved', coalesce(json_array_length(new.boundary,'$.clients.approved'), 0), 'keys', coalesce(json_extract(new.boundary,'$.clients.keys'), 1),
      'specialists', coalesce(json_extract(new.boundary,'$.clients.specialists'), 1), 'agents', coalesce(json_extract(new.boundary,'$.clients.agents'), 1)));
end;
