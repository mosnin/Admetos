-- ADR 0080. An absent row inherits. One indexed lookup for the workspace,
-- subject and connection. The JSON tuple is made only from verified ids.
create table "mcpBoundary" (
  "organizationId" text not null references "organization" ("id") on delete cascade,
  "selector" text not null,
  "kind" text not null check ("kind" in ('workspace', 'team', 'agent', 'person', 'client', 'key')),
  "userId" text references "user" ("id") on delete cascade,
  "teamId" text references "orgTeam" ("id") on delete cascade,
  "keyId" text references "mcpAccessKey" ("id") on delete cascade,
  "revision" integer not null check ("revision" > 0),
  "boundary" text not null check (json_valid("boundary")),
  "updatedAt" integer not null,
  "updatedBy" text not null,
  "traceId" text,
  primary key ("organizationId", "selector"),
  check (("kind" in ('workspace', 'team', 'agent')) = ("userId" is null)),
  check (length(cast("boundary" as blob)) <= case when "kind" = 'team' then 65536 else 524288 end),
  check (("kind" = 'team') = ("teamId" is not null)),
  check (("kind" = 'key') = ("keyId" is not null))
);
create index "mcpBoundary_userId_idx" on "mcpBoundary" ("userId");
create index "mcpBoundary_teamId_idx" on "mcpBoundary" ("teamId") where "teamId" is not null;
create index "mcpBoundary_keyId_idx" on "mcpBoundary" ("keyId");

-- A single statement commits the edit and its audit record or neither.
-- Keep selectors, URLs, scopes, tools and arguments out of the log.
create trigger "mcpBoundary_created" after insert on "mcpBoundary" begin
  insert into "auditLog" ("id", "at", "organizationId", "userId", "actorType", "actorId", "action", "target", "outcome", "traceId", "detail")
  values ('aud_' || lower(hex(randomblob(12))), new.updatedAt, new.organizationId, new.updatedBy, 'user', new.updatedBy, 'mcp_permissions.changed',
    new.kind, 'success', new.traceId, json_patch(json_object('revision', new.revision, 'mode', json_extract(new.boundary, '$.mode'),
      'requireSelection', coalesce(json_extract(new.boundary, '$.requireSelection'), 0)),
      json_object('expiresAt', json_extract(new.boundary, '$.expiresAt'))));
end;
create trigger "mcpBoundary_changed" after update on "mcpBoundary" begin
  insert into "auditLog" ("id", "at", "organizationId", "userId", "actorType", "actorId", "action", "target", "outcome", "traceId", "detail")
  values ('aud_' || lower(hex(randomblob(12))), new.updatedAt, new.organizationId, new.updatedBy, 'user', new.updatedBy, 'mcp_permissions.changed',
    new.kind, 'success', new.traceId, json_patch(json_object('revision', new.revision, 'mode', json_extract(new.boundary, '$.mode'),
      'requireSelection', coalesce(json_extract(new.boundary, '$.requireSelection'), 0), 'previous', json_extract(old.boundary, '$.mode'),
      'previousRequireSelection', coalesce(json_extract(old.boundary, '$.requireSelection'), 0)),
      json_object('expiresAt', json_extract(new.boundary, '$.expiresAt'), 'previousExpiresAt', json_extract(old.boundary, '$.expiresAt'))));
end;
