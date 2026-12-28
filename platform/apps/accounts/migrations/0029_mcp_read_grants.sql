-- ADR 0167. A lifetime grant limit belongs to one fixed read key.
-- Keep the immutable approved limit on the key and in its receipt.
-- Old credentials have no counter ceiling and retain their prior semantics.
alter table "mcpAccessKey" add column "readGrantLimit" integer check (
  "readGrantLimit" is null or
  ("fixedReadDigest" is not null and typeof("readGrantLimit") = 'integer' and "readGrantLimit" between 1 and 10000)
);
alter table "mcpAccessKey" add column "readGrantsUsed" integer not null default 0 check (
  typeof("readGrantsUsed") = 'integer' and "readGrantsUsed" between 0 and coalesce("readGrantLimit",0)
);
-- This random audit join label has no authentication or authorization role.
-- Keep the issuer's creation event and subsequent debits reconcilable
-- without adding a key identifier, digest or display hint to exchanges.
alter table "mcpAccessKey" add column "readGrantRef" text check (
  ("readGrantLimit" is null and "readGrantRef" is null) or
  ("readGrantLimit" is not null and typeof("readGrantRef")='text' and length("readGrantRef")=32
    and "readGrantRef" not glob '*[^0-9a-f]*')
);
create unique index "mcpAccessKey_grant_ref" on "mcpAccessKey"("readGrantRef") where "readGrantRef" is not null;

create trigger "mcpAccessKey_limit_fixed" before update of "readGrantLimit","readGrantRef" on "mcpAccessKey"
when old."readGrantLimit" is not new."readGrantLimit" or old."readGrantRef" is not new."readGrantRef" begin
  select raise(abort,'Replace the fixed read key');
end;
create trigger "mcpAccessKey_limit_start" before insert on "mcpAccessKey"
when new."readGrantsUsed" is not 0 begin
  select raise(abort,'Invalid initial read grant count');
end;
create trigger "mcpAccessKey_limit_increment" before update of "readGrantsUsed" on "mcpAccessKey"
when new."readGrantsUsed" is not old."readGrantsUsed" + 1 or old."revokedAt" is not null begin
  select raise(abort,'Invalid read grant transition');
end;

-- A capped key requires the matching revision-one boundary from 0028.
-- All other target kinds and mutable selections must omit this field.
create trigger "mcpBoundary_limit_insert" before insert on "mcpBoundary"
when (json_type(new.boundary,'$.readGrantLimit') is not null and (
    new.kind is not 'key' or json_type(new.boundary,'$.readGrantLimit') is not 'integer'
  )) or (new.kind = 'key' and json_extract(new.boundary,'$.readGrantLimit') is not (
    select k."readGrantLimit" from "mcpAccessKey" k where k.id=new."keyId"
  )) begin
  select raise(abort,'Invalid fixed read limit');
end;
create trigger "mcpBoundary_limit_update" before update on "mcpBoundary"
when json_type(new.boundary,'$.readGrantLimit') is not null or json_type(old.boundary,'$.readGrantLimit') is not null begin
  select raise(abort,'Replace the fixed read key');
end;

-- Keep the same issuance interface for uncapped credentials, including
-- older writers. A preview with a ceiling covers it in the signed boundary.
drop trigger "mcpIssueFixedRead_write";
create trigger "mcpIssueFixedRead_write" instead of insert on "mcpIssueFixedRead" begin
  insert into "mcpAccessKey" ("id","userId","organizationId","name","scopes","keyHash","hint",
      "membershipVersion","createdAt","expiresAt","requiresSelection","fixedReadDigest","readGrantLimit","readGrantRef")
    values (new.id,new."userId",new."organizationId",new.name,new.scopes,new."keyHash",new.hint,
      new."membershipVersion",new."createdAt",new."expiresAt",1,json_extract(new.receipt,'$.digest'),
      json_extract(new.boundary,'$.readGrantLimit'),
      case when json_type(new.boundary,'$.readGrantLimit')='integer' then lower(hex(randomblob(16))) end);

  insert into "mcpBoundary" ("organizationId","selector","kind","userId","keyId","revision","boundary",
      "updatedAt","updatedBy","traceId","receipt")
    values (new."organizationId",json_array('key',new."userId",new.id),'key',new."userId",new.id,1,
      new.boundary,new."createdAt",new."userId",new."traceId",new.receipt);

  insert into "auditLog" ("id","at","organizationId","userId","actorType","actorId","action","target",
      "outcome","ip","traceId","detail")
    select 'aud_fixed_' || new.id,new."createdAt",new."organizationId",new."userId",'user',new."userId",
      'mcp_key.created',new.id,'success',new.ip,new."traceId",
      json_patch(json_object('fixedRead',json('true'),'requiresSelection',json('true'),'expiresAt',new."expiresAt"),
        json_object('readGrantLimit',k."readGrantLimit",'readGrantRef',k."readGrantRef"))
    from "mcpAccessKey" k where k.id=new.id;
  select case when changes()<>1 then raise(abort,'Fixed read audit unavailable') end;
end;

-- No durable pending reservation or raw credential. One conditional
-- insert serializes debits with revocation and their success audits.
create view "mcpReserveFixedRead" ("id","at","organizationId","userId","keyId","target","traceId","detail",
    "readGrantLimit","ordinal","readGrantRef") as
  select null,null,null,null,null,null,null,null,null,null,null where 0;
create trigger "mcpReserveFixedRead_write" instead of insert on "mcpReserveFixedRead" begin
  update "mcpAccessKey" set "readGrantsUsed" = new.ordinal
    where id=new."keyId" and "userId"=new."userId" and "organizationId"=new."organizationId"
      and "readGrantLimit"=new."readGrantLimit" and "readGrantRef"=new."readGrantRef" and "readGrantsUsed"+1=new.ordinal
      and "readGrantsUsed"<"readGrantLimit" and "fixedReadDigest" is not null
      and "revokedAt" is null and "expiresAt">new.at and "expiresAt">unixepoch()*1000;
  select case when changes()<>1 then raise(abort,'Read grant unavailable') end;
  insert into "auditLog" ("id","at","organizationId","userId","actorType","actorId","action","target",
      "outcome","ip","traceId","detail")
    values (new.id,new."at",new."organizationId",new."userId",'user',new."userId",'token.exchanged',new."target",
      'success',null,new."traceId",json_set(new.detail,'$.readGrantLimit',new."readGrantLimit",
        '$.readGrantNumber',new.ordinal,'$.readGrantRef',new."readGrantRef"));
  select case when changes()<>1 then raise(abort,'Read grant audit unavailable') end;
end;
