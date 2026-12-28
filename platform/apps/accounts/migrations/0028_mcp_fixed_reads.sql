-- ADR 0152. A fixed read key has an immutable receipt for one custom
-- selection and always requires that selection. Existing keys keep the
-- previous initial off state or explicit inheritance.
alter table "mcpAccessKey" add column "fixedReadDigest" text check (
  "fixedReadDigest" is null or (
    "requiresSelection" = 1 and length("fixedReadDigest") = 71
    and substr("fixedReadDigest",1,7) = 'sha256:'
    and substr("fixedReadDigest",8) not glob '*[^0-9a-f]*'
    and length("keyHash") = 64 and "keyHash" not glob '*[^0-9a-f]*'
    and typeof("createdAt") = 'integer' and typeof("expiresAt") = 'integer'
    and "expiresAt" - "createdAt" between 1 and 2592000000
  )
);

drop trigger "mcpAccessKey_selection";
create trigger "mcpAccessKey_selection" after insert on "mcpAccessKey"
when new."requiresSelection" = 1 and new."fixedReadDigest" is null begin
  insert into "mcpBoundary" ("organizationId","selector","kind","userId","keyId",
    "revision","boundary","updatedAt","updatedBy")
  values (new."organizationId", json_array('key', new."userId", new.id), 'key',
    new."userId", new.id, 1, '{"version":1,"mode":"off"}', new."createdAt", new."userId");
end;

-- Revocation, last-used tracking and deletion remain available.
create trigger "mcpAccessKey_fixed_read" before update of
  "fixedReadDigest","id","userId","organizationId","membershipVersion","scopes",
  "expiresAt","createdAt","keyHash","hint","name" on "mcpAccessKey"
when old."fixedReadDigest" is not null or new."fixedReadDigest" is not null begin
  select raise(abort, 'Replace the fixed read key');
end;

-- Earlier editor versions cannot replace this selection. Cover a
-- replacement with the same selector even when its kind changes.
create trigger "mcpBoundary_fixed_read_insert" before insert on "mcpBoundary"
when exists (
  select 1 from "mcpBoundary" b join "mcpAccessKey" k on k.id=b."keyId"
  where b."organizationId"=new."organizationId" and b.selector=new.selector and k."fixedReadDigest" is not null
) or (new.kind = 'key' and exists (
  select 1 from "mcpAccessKey" k where k.id = new."keyId" and k."fixedReadDigest" is not null and (
    new."organizationId" is not k."organizationId" or new."userId" is not k."userId"
    or new.selector is not json_array('key', k."userId", k.id)
    or new."updatedAt" is not k."createdAt" or new."updatedBy" is not k."userId"
    or new.revision is not 1 or json_extract(new.receipt,'$.revision') is not 1
    or json_extract(new.receipt,'$.digest') is not k."fixedReadDigest"
    or json_extract(new.boundary,'$.version') is not 1
    or json_extract(new.boundary,'$.mode') is not 'custom'
    or json_type(new.boundary,'$.graph') is not 'false'
    or json_type(new.boundary,'$.apps') is not 'array'
    or coalesce(json_array_length(new.boundary,'$.apps'),0) not between 1 and 12
    or exists (select 1 from "mcpBoundary" b where b."keyId" = k.id)
  )
)) begin
  select raise(abort, 'Invalid fixed read selection');
end;

create trigger "mcpBoundary_fixed_read_update" before update on "mcpBoundary"
when exists (
  select 1 from "mcpBoundary" b join "mcpAccessKey" k on k.id=b."keyId"
  where b."organizationId"=new."organizationId" and b.selector=new.selector and k."fixedReadDigest" is not null
) or ((old.kind = 'key' or new.kind = 'key') and exists (
  select 1 from "mcpAccessKey" k where k.id in (old."keyId",new."keyId") and k."fixedReadDigest" is not null
)) begin
  select raise(abort, 'Replace the fixed read key');
end;

-- Deleting the key, account or workspace still cascades. A caller may
-- never remove the selection alone and then supply a different document.
create trigger "mcpBoundary_fixed_read_delete" before delete on "mcpBoundary"
when old.kind = 'key' and exists (
  select 1 from "mcpAccessKey" k join "user" u on u.id=k."userId"
    join organization o on o.id=k."organizationId"
  where k.id=old."keyId" and k."fixedReadDigest" is not null
) begin
  select raise(abort, 'Revoke and delete the fixed read key');
end;

-- The view has no rows. Its trigger is a single write command for D1.
-- There is no pending request table or duplicate copy of the selection.
-- The bearer never enters the database. The key hash, consent receipt
-- and tool list never enter the key creation audit record.
create view "mcpIssueFixedRead" ("id","userId","organizationId","name","scopes","keyHash","hint",
  "membershipVersion","createdAt","expiresAt","boundary","receipt","ip","traceId") as
  select null,null,null,null,null,null,null,null,null,null,null,null,null,null where 0;

create trigger "mcpIssueFixedRead_write" instead of insert on "mcpIssueFixedRead" begin
  insert into "mcpAccessKey" ("id","userId","organizationId","name","scopes","keyHash","hint",
      "membershipVersion","createdAt","expiresAt","requiresSelection","fixedReadDigest")
    values (new.id,new."userId",new."organizationId",new.name,new.scopes,new."keyHash",new.hint,
      new."membershipVersion",new."createdAt",new."expiresAt",1,json_extract(new.receipt,'$.digest'));

  -- The existing boundary trigger also commits its salted audit reference.
  insert into "mcpBoundary" ("organizationId","selector","kind","userId","keyId","revision","boundary",
      "updatedAt","updatedBy","traceId","receipt")
    values (new."organizationId",json_array('key',new."userId",new.id),'key',new."userId",new.id,1,
      new.boundary,new."createdAt",new."userId",new."traceId",new.receipt);

  -- One reserved audit ID per signed request. Retention exceeds the
  -- confirmation window, including after deletion of the credential.
  insert into "auditLog" ("id","at","organizationId","userId","actorType","actorId","action","target",
      "outcome","ip","traceId","detail")
    values ('aud_fixed_' || new.id,new."createdAt",new."organizationId",new."userId",'user',new."userId",
      'mcp_key.created',new.id,'success',new.ip,new."traceId",
      json_object('fixedRead',json('true'),'requiresSelection',json('true'),'expiresAt',new."expiresAt"));
end;
