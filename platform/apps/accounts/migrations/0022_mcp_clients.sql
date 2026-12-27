-- A registration that returns to an earlier callback set still needs a
-- fresh workspace review. The row id also participates in the binding.
alter table "oauthClient" add column "mcpRevision" integer not null default 0;

create trigger "oauthClient_mcp_revision" after update of
  "clientId","clientDiscoveryId","redirectUris","disabled","applicationType","tokenEndpointAuthMethod",
  "grantTypes","responseTypes","requirePKCE","skipConsent","softwareId" on "oauthClient"
when new.clientId is not old.clientId or new.clientDiscoveryId is not old.clientDiscoveryId
  or new.redirectUris is not old.redirectUris or new.disabled is not old.disabled
  or new.applicationType is not old.applicationType or new.tokenEndpointAuthMethod is not old.tokenEndpointAuthMethod
  or new.grantTypes is not old.grantTypes or new.responseTypes is not old.responseTypes
  or new.requirePKCE is not old.requirePKCE or new.skipConsent is not old.skipConsent or new.softwareId is not old.softwareId
begin
  update "oauthClient" set "mcpRevision" = old.mcpRevision + 1 where id = new.id;
end;

-- One entry per distinct consenting client, independent of the number
-- of members. Never return a list of people to the review form.
create index "oauthConsent_mcp_registrations" on "oauthConsent" ("referenceId","clientId");

-- Keep normal permission auditing and record changes to the client rules
-- separately. Never put client ids, callback URLs or pin values in logs.
create trigger "mcpBoundary_clients_created" after insert on "mcpBoundary"
when new.kind = 'workspace' and json_type(new.boundary, '$.clients') = 'object'
begin
  insert into "auditLog" ("id","at","organizationId","userId","actorType","actorId","action","target","outcome","traceId","detail")
  values ('aud_' || lower(hex(randomblob(12))), new.updatedAt, new.organizationId, new.updatedBy, 'user', new.updatedBy, 'mcp_clients.changed',
    'workspace', 'success', new.traceId, json_object('revision', new.revision, 'oauth', json_extract(new.boundary, '$.clients.oauth'),
      'approved', json_array_length(new.boundary,'$.clients.approved'), 'keys', json_extract(new.boundary,'$.clients.keys'),
      'specialists', json_extract(new.boundary,'$.clients.specialists'), 'agents', json_extract(new.boundary,'$.clients.agents')));
end;

create trigger "mcpBoundary_clients_changed" after update on "mcpBoundary"
when new.kind = 'workspace' and json_extract(new.boundary,'$.clients') is not json_extract(old.boundary,'$.clients')
begin
  insert into "auditLog" ("id","at","organizationId","userId","actorType","actorId","action","target","outcome","traceId","detail")
  values ('aud_' || lower(hex(randomblob(12))), new.updatedAt, new.organizationId, new.updatedBy, 'user', new.updatedBy, 'mcp_clients.changed',
    'workspace', 'success', new.traceId, json_object('revision', new.revision, 'oauth', coalesce(json_extract(new.boundary, '$.clients.oauth'), 'all'),
      'approved', coalesce(json_array_length(new.boundary,'$.clients.approved'), 0), 'keys', coalesce(json_extract(new.boundary,'$.clients.keys'), 1),
      'specialists', coalesce(json_extract(new.boundary,'$.clients.specialists'), 1), 'agents', coalesce(json_extract(new.boundary,'$.clients.agents'), 1)));
end;
