-- ADR 0198. One bit per fixed input. The subject token expires after
-- at most five minutes. Keep the row past the original deadline even
-- when a particular product ticket or a temporary policy expires sooner.
create table "mcpAgentReadUse" (
  "runRef" text not null primary key check (typeof("runRef")='text' and length("runRef")=64
    and "runRef" not glob '*[^0-9a-f]*'),
  "expiresAt" integer not null check (typeof("expiresAt")='integer' and "expiresAt">0),
  "spent" integer not null check (typeof("spent")='integer' and "spent" between 1 and 4095)
) without rowid;
create index "mcpAgentReadUse_expiry" on "mcpAgentReadUse" ("expiresAt");

create trigger "mcpAgentReadUse_start" before insert on "mcpAgentReadUse"
when (new.spent & (new.spent-1))<>0 or new."expiresAt"<=unixepoch() or new."expiresAt">unixepoch()+360
  or exists(select 1 from "mcpAgentReadUse" u where u."runRef"=new."runRef")
begin
  select raise(abort,'Invalid initial agent read');
end;
create trigger "mcpAgentReadUse_monotone" before update on "mcpAgentReadUse"
when new."runRef" is not old."runRef" or new."expiresAt" is not old."expiresAt"
  or old."expiresAt"<=unixepoch() or (old.spent & new.spent)<>old.spent
  or new.spent<=old.spent or ((new.spent-old.spent) & (new.spent-old.spent-1))<>0
begin
  select raise(abort,'Invalid agent read transition');
end;
-- New runs pay for at most one expired run. Retention also performs a
-- bounded sweep for quiet deployments. No cleanup can erase live usage.
create trigger "mcpAgentReadUse_cleanup" after insert on "mcpAgentReadUse" begin
  delete from "mcpAgentReadUse" where "runRef"=(select "runRef" from "mcpAgentReadUse"
    where "expiresAt" <= unixepoch()-60 order by "expiresAt" limit 1);
end;
create trigger "mcpAgentReadUse_live" before delete on "mcpAgentReadUse"
when old."expiresAt"+60>unixepoch() begin
  select raise(abort,'Active agent read');
end;

-- As in 0029, the write-only view puts the ordinary audit record in
-- the same statement. No raw token, input digest or user data is stored
-- in the temporary usage row. Returning an id requires both writes.
create view "mcpReserveAgentRead" as select null as id, null as "at", null as "organizationId",
  null as "agentId", null as "target", null as "traceId", null as "detail",
  null as "runRef", null as "slot", null as "expiresAt", null as "deadline" where 0;

create trigger "mcpReserveAgentRead_insert" instead of insert on "mcpReserveAgentRead" begin
  select case when typeof(new."slot")<>'integer' or new."slot" not between 0 and 11
    or typeof(new."deadline")<>'integer' or new."deadline"<=unixepoch()
    or new."deadline">new."expiresAt" or new."at">=new."deadline"*1000
    then raise(abort,'Invalid agent read deadline') end;
  -- An explicit update followed by a conditional insert also lets the
  -- table reject a replace even with recursive triggers disabled.
  update "mcpAgentReadUse" set spent=spent | (1 << new."slot")
    where "runRef"=new."runRef" and "expiresAt"=new."expiresAt" and (spent & (1 << new."slot"))=0;
  insert into "mcpAgentReadUse" ("runRef","expiresAt","spent")
    select new."runRef",new."expiresAt",1 << new."slot" where changes()=0;
  select case when not exists (select 1 from "mcpAgentReadUse" u
    where u."runRef"=new."runRef" and u."expiresAt"=new."expiresAt" and (u.spent & (1 << new."slot"))<>0)
    then raise(abort,'Agent read unavailable') end;
  insert into "auditLog" ("id","at","organizationId","userId","actorType","actorId","action","target",
      "outcome","ip","traceId","detail")
    values (new.id,new."at",new."organizationId",null,'agent',new."agentId",'token.exchanged',new."target",
      'success',null,new."traceId",json_set(new.detail,'$.agentReadRef',new."runRef",'$.agentReadNumber',new."slot"+1));
  select case when changes()<>1 then raise(abort,'Agent read audit unavailable') end;
end;
