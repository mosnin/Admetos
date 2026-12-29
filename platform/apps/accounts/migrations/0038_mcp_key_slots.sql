-- ADR 0203. Null retains the pooled or unlimited semantics of all older
-- keys. An immutable exact selection has at most twelve distinct inputs.
-- Its only new state is one bit per approved input in canonical name order.
alter table "mcpAccessKey" add column "readGrantMask" integer check (
  "readGrantMask" is null or (typeof("readGrantMask")='integer' and "readGrantLimit" is not null
    and "readGrantLimit" between 1 and 12 and "readGrantMask" between 0 and (1 << "readGrantLimit")-1)
);

-- Guard all three declared unique keys against accidental REPLACE.
-- Each probe has its own index and runs only at issuance.
create trigger "mcpAccessKey_slot_start" before insert on "mcpAccessKey"
when (new."readGrantMask" is not null and new."readGrantMask" is not 0)
  or exists(select 1 from "mcpAccessKey" k where k.id=new.id and k."fixedReadDigest" is not null)
  or exists(select 1 from "mcpAccessKey" k where k."keyHash"=new."keyHash" and k."fixedReadDigest" is not null)
  or (new."readGrantRef" is not null and exists(
    select 1 from "mcpAccessKey" k where k."readGrantRef"=new."readGrantRef"))
begin
  select raise(abort,'Invalid fixed read key');
end;
-- 0028 protects changes to the fixed row itself. Also prevent a mutable
-- row from displacing it through UPDATE OR REPLACE. 0029 freezes references.
create trigger "mcpAccessKey_slot_collision" before update of id,"keyHash" on "mcpAccessKey"
when (old.id is not new.id and exists(
    select 1 from "mcpAccessKey" k where k.id=new.id and k."fixedReadDigest" is not null))
  or (old."keyHash" is not new."keyHash" and exists(
    select 1 from "mcpAccessKey" k where k."keyHash"=new."keyHash" and k."fixedReadDigest" is not null))
begin
  select raise(abort,'Replace the fixed read key');
end;

-- The existing 0029 counter guard also applies. An old pooled reservation
-- cannot advance the counter without an atomic, strictly increasing mask.
create trigger "mcpAccessKey_slot_increment" before update of "readGrantsUsed","readGrantMask" on "mcpAccessKey"
when (old."readGrantMask" is null and new."readGrantMask" is not null)
  or (old."readGrantMask" is not null and (
    new."readGrantMask" is null or new."readGrantsUsed" is not old."readGrantsUsed"+1
    or (old."readGrantMask" & new."readGrantMask")<>old."readGrantMask"
    or new."readGrantMask"<=old."readGrantMask"
    or ((new."readGrantMask"-old."readGrantMask") & (new."readGrantMask"-old."readGrantMask"-1))<>0
  ))
begin
  select raise(abort,'Invalid per-tool read transition');
end;

create trigger "mcpBoundary_slot_insert" before insert on "mcpBoundary"
when (json_type(new.boundary,'$.oncePerTool') is not null and (
    new.kind is not 'key' or json_type(new.boundary,'$.oncePerTool') is not 'true'
    or json_type(new.boundary,'$.fixedReadListDigest') is not 'text'
    or json_type(new.boundary,'$.fixedReadInputs.hashes') is not 'array'
    or json_array_length(new.boundary,'$.fixedReadInputs.hashes') is not json_extract(new.boundary,'$.readGrantLimit')
  )) or (new.kind='key' and (json_type(new.boundary,'$.oncePerTool') is 'true') <> exists(
    select 1 from "mcpAccessKey" k where k.id=new."keyId" and k."readGrantMask" is 0
  ))
begin
  select raise(abort,'Invalid one-per-tool selection');
end;
create trigger "mcpBoundary_slot_update" before update on "mcpBoundary"
when json_type(new.boundary,'$.oncePerTool') is not null or json_type(old.boundary,'$.oncePerTool') is not null
begin
  select raise(abort,'Replace the fixed read key');
end;

-- Preserve the issuance view for older writers. The key, the review,
-- the counters and the creation event commit as one statement.
drop trigger "mcpIssueFixedRead_write";
create trigger "mcpIssueFixedRead_write" instead of insert on "mcpIssueFixedRead" begin
  insert into "mcpAccessKey" ("id","userId","organizationId","name","scopes","keyHash","hint",
      "membershipVersion","createdAt","expiresAt","requiresSelection","fixedReadDigest","readGrantLimit","readGrantRef","readGrantMask")
    values (new.id,new."userId",new."organizationId",new.name,new.scopes,new."keyHash",new.hint,
      new."membershipVersion",new."createdAt",new."expiresAt",1,json_extract(new.receipt,'$.digest'),
      json_extract(new.boundary,'$.readGrantLimit'),
      case when json_type(new.boundary,'$.readGrantLimit')='integer' then lower(hex(randomblob(16))) end,
      case when json_type(new.boundary,'$.oncePerTool')='true' then 0 end);

  insert into "mcpBoundary" ("organizationId","selector","kind","userId","keyId","revision","boundary",
      "updatedAt","updatedBy","traceId","receipt")
    values (new."organizationId",json_array('key',new."userId",new.id),'key',new."userId",new.id,1,
      new.boundary,new."createdAt",new."userId",new."traceId",new.receipt);

  insert into "auditLog" ("id","at","organizationId","userId","actorType","actorId","action","target",
      "outcome","ip","traceId","detail")
    select 'aud_fixed_' || new.id,new."createdAt",new."organizationId",new."userId",'user',new."userId",
      'mcp_key.created',new.id,'success',new.ip,new."traceId",
      json_patch(json_object('fixedRead',json('true'),'requiresSelection',json('true'),'expiresAt',new."expiresAt"),
        json_object('readGrantLimit',k."readGrantLimit",'readGrantRef',k."readGrantRef",
          'oncePerTool',json(case when k."readGrantMask" is 0 then 'true' else 'null' end)))
    from "mcpAccessKey" k where k.id=new.id;
  select case when changes()<>1 then raise(abort,'Fixed read audit unavailable') end;
end;

-- Only the selected slots are attempted. A single trigger failure rolls
-- back every update and audit in the statement. No raw approval, argument
-- hash or bearer is copied to the ledger or to an exchange audit.
create view "mcpReserveFixedSlot" as select null as id, null as "at", null as "organizationId",
  null as "userId", null as "keyId", null as "target", null as "traceId", null as "detail",
  null as "slot", null as "deadline" where 0;

create trigger "mcpReserveFixedSlot_write" instead of insert on "mcpReserveFixedSlot" begin
  select case when typeof(new.slot)<>'integer' or new.slot not between 0 and 11
    or typeof(new.deadline)<>'integer' or new.deadline<=unixepoch()
    or new."at">=new.deadline*1000 then raise(abort,'Invalid per-tool deadline') end;
  update "mcpAccessKey" set "readGrantsUsed"="readGrantsUsed"+1, "readGrantMask"="readGrantMask" | (1 << new.slot)
    where id=new."keyId" and "userId"=new."userId" and "organizationId"=new."organizationId"
      and new.slot<"readGrantLimit" and ("readGrantMask" & (1 << new.slot))=0
      and "readGrantsUsed"<"readGrantLimit" and "fixedReadDigest" is not null
      and "revokedAt" is null and "expiresAt">new."at" and "expiresAt">=new.deadline*1000;
  select case when changes()<>1 then raise(abort,'Per-tool read unavailable') end;
  insert into "auditLog" ("id","at","organizationId","userId","actorType","actorId","action","target",
      "outcome","ip","traceId","detail")
    select new.id,new."at",new."organizationId",new."userId",'user',new."userId",'token.exchanged',new."target",
      'success',null,new."traceId",json_set(new.detail,'$.readGrantLimit',k."readGrantLimit",
        '$.readGrantNumber',k."readGrantsUsed",'$.readGrantRef',k."readGrantRef",
        '$.oncePerTool',json('true'),'$.readGrantSlot',new.slot+1)
    from "mcpAccessKey" k where k.id=new."keyId";
  select case when changes()<>1 then raise(abort,'Per-tool read audit unavailable') end;
end;
