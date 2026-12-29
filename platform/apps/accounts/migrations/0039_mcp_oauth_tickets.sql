-- ADR 0204. The optional ticket policy lives with the immutable consent
-- approval from 0030. The editable client selection is independent.
alter table "mcpReadApproval" add column "tickets" text check (
  "tickets" is null or (json_valid("tickets") and length(cast("tickets" as blob))<=2048)
);

create trigger "mcpReadApproval_tickets" before insert on "mcpReadApproval"
when new.tickets is not null begin
  -- Limit stored data to the closed commitment format, even if a later
  -- application writer supplies an additional field.
  select case when json_type(new.tickets) is not 'object'
      or (select count(*) from json_each(new.tickets))<>3
      or json_extract(new.tickets,'$.v') is not 1
      or json_type(new.tickets,'$.readListDigest') is not 'text'
      or length(json_extract(new.tickets,'$.readListDigest'))<>71
      or substr(json_extract(new.tickets,'$.readListDigest'),1,7)<>'sha256:'
      or substr(json_extract(new.tickets,'$.readListDigest'),8) glob '*[^0-9a-f]*'
      or json_type(new.tickets,'$.inputs') is not 'object'
      or (select count(*) from json_each(new.tickets,'$.inputs'))<>3
      or json_extract(new.tickets,'$.inputs.v') is not 1
      or json_type(new.tickets,'$.inputs.nonce') is not 'text'
      or length(json_extract(new.tickets,'$.inputs.nonce'))<>36
      or json_extract(new.tickets,'$.inputs.nonce') not glob '????????-????-4???-[89ab]???-????????????'
      or length(replace(json_extract(new.tickets,'$.inputs.nonce'),'-',''))<>32
      or replace(json_extract(new.tickets,'$.inputs.nonce'),'-','') glob '*[^0-9a-f]*'
      or json_type(new.receipt,'$.nonce') is not 'text'
      or json_extract(new.receipt,'$.nonce')=json_extract(new.tickets,'$.inputs.nonce')
      or new."at"<=0 or json_extract(new.boundary,'$.expiresAt')*1000-new."at" not between 1 and 2592000000
      or json_type(new.tickets,'$.inputs.hashes') is not 'array'
      or json_array_length(new.tickets,'$.inputs.hashes') not between 1 and 12
      or json_array_length(new.tickets,'$.inputs.hashes') is not
        (select sum(json_array_length(value,'$.tools')) from json_each(new.boundary,'$.apps'))
      or json_array_length(new.tickets,'$.inputs.hashes') is not
        (select count(distinct value) from json_each(new.tickets,'$.inputs.hashes')
          where type='text' and length(value)=71 and substr(value,1,7)='sha256:'
            and substr(value,8) not glob '*[^0-9a-f]*')
    then raise(abort,'Invalid OAuth ticket approval') end;
end;

-- A ticketed consent must be revoked before another review. A regular
-- first-selection approval keeps its existing, explicit release path.
create trigger "mcpConsent_ticket_mode" before update of "mcpReadMode" on "oauthConsent"
when old."mcpReadMode"<>new."mcpReadMode" and exists(
    select 1 from "mcpReadApproval" f where f."consentId"=old.id and f.tickets is not null)
begin select raise(abort,'Revoke the OAuth ticket consent'); end;

-- Every authorization code retains its own random id. The only additional
-- data in the public token is the class and a UUID salt for request proofs.
drop trigger "mcpConsent_code";
create trigger "mcpConsent_code" after insert on "verification"
when case when json_valid(new.value) then json_extract(new.value,'$.type')='authorization_code' else 0 end
begin
  insert into "mcpOAuthGrant" (id,"codeHash","consentId","expiresAt")
    select (case when a."mcpReadMode"<>1 then '' when f.tickets is null then 'r1_' else 'r2_' end)
      ||lower(hex(randomblob(16)))||case when f.tickets is not null then '_'||json_extract(f.tickets,'$.inputs.nonce') else '' end,
      new.identifier,a.id,cast(strftime('%s',new."expiresAt") as integer)+960
    from "oauthConsent" a join "oauthClient" c on c."clientId"=a."clientId"
    join "oauthClientResource" r on r."clientId"=a."clientId" and r."resourceId"='urn:admetos:mcp'
    left join "mcpReadApproval" f on f."consentId"=a.id and a."mcpReadMode"=1
    where a."clientId"=json_extract(new.value,'$.query.client_id') and a."userId"=json_extract(new.value,'$.userId')
      and a."referenceId"=json_extract(new.value,'$.referenceId') and c."softwareId" is null and c."tokenEndpointAuthMethod"='none';
  delete from "mcpOAuthGrant" where rowid in (
    select rowid from "mcpOAuthGrant" where "expiresAt"<=cast(strftime('%s','now') as integer) order by "expiresAt" limit 2
  );
end;

-- An independently selected task has no write path to mcpBoundary.
-- Validate the same scope union and deadlines as 0030.
create view "mcpApproveTickets" ("id","clientId","userId","org","resources","scopes","claims","date",
  "at","boundary","trace","receipt","tickets","beforeSeq") as
  select null,null,null,null,null,null,null,null,null,null,null,null,null,null where 0;

create trigger "mcpApproveTickets_write" instead of insert on "mcpApproveTickets" begin
  -- Guard the join between a provider grant and a product restriction.
  -- The issuer validates scopes against the current reviewed products.
  -- Require exactly their union plus any selected protocol permissions.
  select case when new.resources is not '["urn:admetos:mcp"]'
      or json_type(new.scopes) is not 'array'
      or (select count(distinct value) from json_each(new.scopes) where type='text') <> json_array_length(new.scopes)
      or exists (
        select value from json_each(new.scopes) where value not in ('openid','offline_access')
        except select s.value from json_each(new.boundary,'$.apps') a, json_each(a.value,'$.scopes') s
      )
      or exists (
        select s.value from json_each(new.boundary,'$.apps') a, json_each(a.value,'$.scopes') s
        except select value from json_each(new.scopes) where value not in ('openid','offline_access')
      )
      or json_extract(new.boundary,'$.version') is not 1
      or json_extract(new.boundary,'$.mode') is not 'custom'
      or json_type(new.boundary,'$.graph') is not 'false'
      or json_type(new.boundary,'$.expiresAt') is not 'integer'
      or json_extract(new.boundary,'$.expiresAt') - unixepoch() not between 1 and 2592000
      or json_type(new.boundary,'$.apps') is not 'array'
      or json_array_length(new.boundary,'$.apps') not between 1 and 12
      or exists (select 1 from json_each(new.boundary) where key not in ('version','mode','graph','expiresAt','apps'))
      or exists (
        select 1 from json_each(new.boundary,'$.apps') where
          json_type(value,'$.app') is not 'text' or json_type(value,'$.binding') is not 'text'
          or json_type(value,'$.tools') is not 'array' or json_array_length(value,'$.tools')=0
          or json_type(value,'$.scopes') is not 'array' or json_array_length(value,'$.scopes')=0
      )
      or (select sum(json_array_length(value,'$.tools')) from json_each(new.boundary,'$.apps')) > 12
      or json_type(new.tickets) is not 'object'
      or json_extract(new.receipt,'$.revision') is not 1
      or json_type(new.receipt,'$.digest') is not 'text'
      or new."beforeSeq" is not coalesce((select max(seq) from "auditLog"),0)
      or exists (select 1 from "oauthConsent" where "clientId"=new."clientId"
        and "userId"=new."userId" and "referenceId"=new.org)
    then raise(abort,'Invalid OAuth ticket selection') end;

  insert into "oauthConsent"
    ("id","clientId","userId","referenceId","resources","scopes","requestedUserInfoClaims","createdAt","updatedAt","mcpReadMode")
    values (new.id,new."clientId",new."userId",new.org,new.resources,new.scopes,new.claims,new.date,new.date,1);
  select case when changes()<>1 or not exists (
    select 1 from "oauthConsent" where id=new.id and "mcpBound"=1 and "mcpReadMode"=1 and scopes=new.scopes
  ) or not exists (
    select 1 from "auditLog" where seq>new."beforeSeq" and "organizationId"=new.org and "userId"=new."userId"
      and action='mcp_consent.granted' and target='client' and outcome='success'
  ) then raise(abort,'Missing MCP consent or audit') end;
  insert into "mcpReadApproval" ("consentId","clientRow","registrationRevision","at","boundary","receipt","tickets")
    select new.id,c.id,c."mcpRevision",new.at,new.boundary,new.receipt,new.tickets
    from "oauthClient" c where c."clientId"=new."clientId" and coalesce(c.disabled,0)=0
      and coalesce(c."skipConsent",0)=0 and c."softwareId" is null and c."tokenEndpointAuthMethod"='none';
  select case when changes()<>1 then raise(abort,'Missing first read approval') end;
  insert into "auditLog" ("id","at","organizationId","userId","actorType","actorId","action","target","outcome","traceId","detail")
    values ('aud_'||lower(hex(randomblob(16))),new.at,new.org,new."userId",'user',new."userId",
      'mcp_permissions.changed','consent','success',new.trace,
      json_object('revision',1,'mode','custom','expiresAt',json_extract(new.boundary,'$.expiresAt'),
        'oncePerTool',json('true'),'readGrantLimit',json_array_length(new.tickets,'$.inputs.hashes'),
        'receipt',json_extract(new.receipt,'$.digest')));
  select case when changes()<>1 then raise(abort,'Missing OAuth ticket audit') end;
end;

-- At most twelve rows per approval. A primary key on (consent,slot)
-- serializes attempts from all grants, refreshes, gateways and sessions.
create table "mcpOAuthTicketUse" (
  "consentId" text not null references "mcpReadApproval" ("consentId") on delete cascade,
  slot integer not null check (typeof(slot)='integer' and slot between 0 and 11),
  "at" integer not null,
  primary key ("consentId",slot)
) without rowid;
create trigger "mcpOAuthTicketUse_immutable" before update on "mcpOAuthTicketUse" begin
  select raise(abort,'OAuth ticket already issued');
end;
create trigger "mcpOAuthTicketUse_retained" before delete on "mcpOAuthTicketUse"
when exists(select 1 from "mcpReadApproval" where "consentId"=old."consentId") begin
  select raise(abort,'OAuth ticket history in use');
end;
create trigger "mcpOAuthTicketUse_insert" before insert on "mcpOAuthTicketUse"
when exists(select 1 from "mcpOAuthTicketUse" where "consentId"=new."consentId" and slot=new.slot)
  or not exists(select 1 from "mcpReadApproval" f where f."consentId"=new."consentId" and f.tickets is not null
    and new.slot<json_array_length(f.tickets,'$.inputs.hashes') and new."at">=f."at"
    and new."at"<json_extract(f.boundary,'$.expiresAt')*1000)
begin select raise(abort,'OAuth ticket unavailable'); end;

create view "mcpReserveOAuthTicket" as select null as id, null as "at", null as "organizationId",
  null as "userId", null as "consentId", null as target, null as "traceId", null as detail,
  null as slot, null as deadline where 0;

create trigger "mcpReserveOAuthTicket_write" instead of insert on "mcpReserveOAuthTicket" begin
  select case when typeof(new.slot)<>'integer' or new.slot not between 0 and 11
    or typeof(new.deadline)<>'integer' or new.deadline<=unixepoch()
    or new."at">=new.deadline*1000 then raise(abort,'Invalid OAuth ticket deadline') end;
  insert into "mcpOAuthTicketUse" ("consentId",slot,"at")
    select a.id,new.slot,new."at"
    from "oauthConsent" a join "mcpReadApproval" f on f."consentId"=a.id
    where a.id=new."consentId" and a."userId"=new."userId" and a."referenceId"=new."organizationId"
      and a."mcpReadMode"=1 and a."mcpBound"=1 and f.tickets is not null
      and json_extract(f.boundary,'$.expiresAt')>=new.deadline;
  select case when changes()<>1 then raise(abort,'OAuth ticket unavailable') end;
  insert into "auditLog" ("id","at","organizationId","userId","actorType","actorId","action","target",
      "outcome","ip","traceId","detail")
    select new.id,new."at",new."organizationId",new."userId",'user',new."userId",'token.exchanged',new.target,
      'success',null,new."traceId",json_set(new.detail,
        '$.readGrantLimit',json_array_length(f.tickets,'$.inputs.hashes'),
        '$.readGrantNumber',(select count(*) from "mcpOAuthTicketUse" where "consentId"=f."consentId"),
        '$.oauthReadReceipt',json_extract(f.receipt,'$.digest'),'$.oncePerTool',json('true'),'$.readGrantSlot',new.slot+1)
    from "mcpReadApproval" f where f."consentId"=new."consentId";
  select case when changes()<>1 then raise(abort,'OAuth ticket audit unavailable') end;
end;
