-- ADR 0170. Zero is an ordinary consent. One pins the first read review
-- on every new code. Two applies live settings to *future* codes only.
alter table "oauthConsent" add column "mcpReadMode" integer not null default 0 check ("mcpReadMode" in (0,1,2));
create table "mcpReadApproval" (
  "consentId" text primary key not null references "oauthConsent"(id) on delete cascade,
  "clientRow" text not null, "registrationRevision" integer not null check ("registrationRevision">=0),
  "at" integer not null, "boundary" text not null check (json_valid("boundary") and length(cast("boundary" as blob))<=65536),
  "receipt" text not null check (json_valid("receipt") and length(cast("receipt" as blob))<=192)
);
create trigger "mcpReadApproval_immutable" before update on "mcpReadApproval" begin
  select raise(abort,'Read approval is immutable');
end;
create trigger "mcpReadApproval_retained" before delete on "mcpReadApproval"
when exists (select 1 from "oauthConsent" where id=old."consentId") begin
  select raise(abort,'Revoke the consent');
end;
create trigger "mcpReadApproval_insert" before insert on "mcpReadApproval"
when exists (select 1 from "mcpReadApproval" where "consentId"=new."consentId")
  or not exists (select 1 from "oauthConsent" where id=new."consentId" and "mcpReadMode"=1 and "mcpBound"=1)
begin select raise(abort,'Invalid read approval'); end;

create trigger "mcpReadMode_change" after update of "mcpReadMode" on "oauthConsent"
when old."mcpReadMode" <> new."mcpReadMode" begin
  select case when old."mcpReadMode"<>1 or new."mcpReadMode"<>2 or
    not exists (select 1 from "mcpReadApproval" where "consentId"=old.id)
    then raise(abort,'Invalid read approval transition') end;
  insert into "auditLog" ("id","at","organizationId","userId","actorType","actorId","action","target","outcome","detail")
    values ('aud_'||lower(hex(randomblob(12))),unixepoch()*1000,old."referenceId",old."userId",'user',old."userId",
      'mcp_consent.changed','client','success','{"futureSignIns":"current"}');
  select case when changes()<>1 then raise(abort,'Missing read approval transition audit') end;
end;

-- Preserve 0026's authorization and retention rules. Prefixing the
-- random id makes the limit survive refresh and prevents an earlier
-- issuer from treating a limited token as an ordinary authorization.
drop trigger "mcpConsent_code";
create trigger "mcpConsent_code" after insert on "verification"
when case when json_valid(new.value) then json_extract(new.value,'$.type')='authorization_code' else 0 end
begin
  insert into "mcpOAuthGrant" (id,"codeHash","consentId","expiresAt")
    select (case when a."mcpReadMode"=1 then 'r1_' else '' end)||lower(hex(randomblob(16))),
      new.identifier,a.id,cast(strftime('%s',new."expiresAt") as integer)+960
    from "oauthConsent" a join "oauthClient" c on c."clientId"=a."clientId"
    join "oauthClientResource" r on r."clientId"=a."clientId" and r."resourceId"='urn:admetos:mcp'
    where a."clientId"=json_extract(new.value,'$.query.client_id') and a."userId"=json_extract(new.value,'$.userId')
      and a."referenceId"=json_extract(new.value,'$.referenceId') and c."softwareId" is null and c."tokenEndpointAuthMethod"='none';
  delete from "mcpOAuthGrant" where rowid in (
    select rowid from "mcpOAuthGrant" where "expiresAt"<=cast(strftime('%s','now') as integer) order by "expiresAt" limit 2
  );
end;

-- No pending capability, OAuth query, code or token is stored here.
-- The view is always empty. Both selections must be new.
create view "mcpApproveReads" ("id","clientId","userId","org","resources","scopes","claims","date",
  "at","boundary","trace","receipt","beforeSeq") as
  select null,null,null,null,null,null,null,null,null,null,null,null,null where 0;

create trigger "mcpApproveReads_write" instead of insert on "mcpApproveReads" begin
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
      or (select sum(json_array_length(value,'$.tools')) from json_each(new.boundary,'$.apps')) > 64
      or json_extract(new.receipt,'$.revision') is not 1
      or json_type(new.receipt,'$.digest') is not 'text'
      or new."beforeSeq" is not coalesce((select max(seq) from "auditLog"),0)
      or exists (select 1 from "oauthConsent" where "clientId"=new."clientId"
        and "userId"=new."userId" and "referenceId"=new.org)
      or exists (select 1 from "mcpBoundary" where "organizationId"=new.org
        and selector=json_array('client',new."userId",new."clientId"))
    then raise(abort,'Invalid initial MCP selection') end;

  insert into "mcpBoundary" ("organizationId","selector","kind","userId","revision","boundary",
      "updatedAt","updatedBy","traceId","receipt")
    values (new.org,json_array('client',new."userId",new."clientId"),'client',new."userId",1,
      new.boundary,new.at,new."userId",new.trace,new.receipt);
  select case when changes()<>1 or not exists (
    select 1 from "auditLog" where seq>new."beforeSeq" and "organizationId"=new.org and "userId"=new."userId"
      and action='mcp_permissions.changed' and target='client' and outcome='success'
      and json_extract(detail,'$.receipt')=json_extract(new.receipt,'$.digest')
  ) then raise(abort,'Missing MCP selection audit') end;

  insert into "oauthConsent"
    ("id","clientId","userId","referenceId","resources","scopes","requestedUserInfoClaims","createdAt","updatedAt","mcpReadMode")
    values (new.id,new."clientId",new."userId",new.org,new.resources,new.scopes,new.claims,new.date,new.date,1);
  select case when changes()<>1 or not exists (
    select 1 from "oauthConsent" where id=new.id and "mcpBound"=1 and "mcpReadMode"=1 and scopes=new.scopes
  ) or not exists (
    select 1 from "auditLog" where seq>new."beforeSeq" and "organizationId"=new.org and "userId"=new."userId"
      and action='mcp_consent.granted' and target='client' and outcome='success'
  ) then raise(abort,'Missing MCP consent or audit') end;
  insert into "mcpReadApproval" ("consentId","clientRow","registrationRevision","at","boundary","receipt")
    select new.id,c.id,c."mcpRevision",new.at,new.boundary,new.receipt
    from "oauthClient" c where c."clientId"=new."clientId";
  select case when changes()<>1 then raise(abort,'Missing first read approval') end;
end;
