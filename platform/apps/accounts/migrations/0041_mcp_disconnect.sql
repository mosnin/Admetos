-- ADR 0206. Keep the local delivery of a disconnect atomic even with
-- several regional issuers. JWTs remain subject to their own lifetime
-- and all new MCP grants still require the live consent.
create index "oauthAccessToken_mcp_consent" on "oauthAccessToken" ("referenceId","userId","clientId");

drop index "auditLog_mcp_settings";
create index "auditLog_mcp_settings" on "auditLog" ("organizationId","seq" desc)
  where "action" in ('mcp_permissions.changed', 'mcp_clients.changed', 'mcp_consent.granted', 'mcp_consent.changed', 'mcp_consent.disconnected');

-- The signed form and exact review fields are checked by Accounts
-- before the insert. No queued action, raw grant or form is persisted.
create view "mcpDisconnect" (id,"userId",org,"clientId",revision,"sessionId",deadline,trace) as
  select null,null,null,null,null,null,null,null where 0;
create trigger "mcpDisconnect_apply" instead of insert on "mcpDisconnect" begin
  select case when new.deadline is null or typeof(new.deadline)<>'integer'
    or new.deadline<=unixepoch() or new.deadline>unixepoch()+300 or not exists (
      select 1 from "oauthConsent" a
      join "oauthClient" c on c."clientId"=a."clientId"
      join "session" s on s.id=new."sessionId" and s."userId"=a."userId"
        and (case when typeof(s."expiresAt")='integer' then s."expiresAt" else unixepoch(s."expiresAt")*1000 end)
          > unixepoch()*1000 + cast(substr(strftime('%f','now'),4) as integer)
      join "user" u on u.id=s."userId" and u."emailVerified"=1
      join member m on m."userId"=u.id and m."organizationId"=new.org
      where a.id=new.id and a."userId"=new."userId" and a."referenceId"=new.org
        and a."clientId"=new."clientId" and a."mcpRevision"=new.revision
        and (a."mcpBound"=1 or (c."softwareId" is null and c."tokenEndpointAuthMethod"='none' and exists(
          select 1 from "oauthClientResource" r where r."clientId"=c."clientId" and r."resourceId"='urn:admetos:mcp')))
    ) then raise(abort,'MCP disconnect unavailable') end;

  -- Keep a minimal event. Client names, identifiers, callback addresses,
  -- membership versions, scopes, session and inputs stay out of the log.
  insert into "auditLog" (id,at,"organizationId","userId","actorType","actorId",action,target,outcome,"traceId",detail)
    select 'aud_' || lower(hex(randomblob(12))), unixepoch()*1000 + cast(substr(strftime('%f','now'),4) as integer),
      new.org,new."userId",'user',new."userId",'mcp_consent.disconnected','client','success',new.trace,
      json_object('revision',a."mcpRevision",'firstReads',a."mcpReadMode"=1,'oncePerTool',exists(
        select 1 from "mcpReadApproval" f where f."consentId"=a.id and f.tickets is not null))
    from "oauthConsent" a where a.id=new.id;
  select case when changes()<>1 then raise(abort,'Missing disconnect audit') end;

  -- Retire pending provider codes linked to this exact consent. Legacy
  -- codes without a grant link cannot obtain a new bound authorization.
  delete from "verification" where identifier in (
    select "codeHash" from "mcpOAuthGrant" where "consentId"=new.id
  ) and case when json_valid(value) then json_extract(value,'$.type')='authorization_code' else 0 end;
  select case when exists (
    select 1 from "mcpOAuthGrant" g join "verification" v on v.identifier=g."codeHash"
    where g."consentId"=new.id and case when json_valid(v.value)
      then json_extract(v.value,'$.type')='authorization_code' else 0 end
  ) then raise(abort,'Authorization code still present') end;

  -- Exact client, member and workspace. Retire rotated rows too, so a
  -- later presentation cannot affect a new login or a different workspace.
  delete from "oauthAccessToken" where "referenceId"=new.org and "userId"=new."userId" and "clientId"=new."clientId";
  delete from "oauthRefreshToken" where "referenceId"=new.org and "userId"=new."userId" and "clientId"=new."clientId";
  delete from "oauthConsent" where id=new.id and "userId"=new."userId" and "referenceId"=new.org
    and "clientId"=new."clientId" and "mcpRevision"=new.revision;
  select case when changes()<>1
    or exists (select 1 from "oauthConsent" where id=new.id)
    or exists (select 1 from "oauthAccessToken" where "referenceId"=new.org and "userId"=new."userId" and "clientId"=new."clientId")
    or exists (select 1 from "oauthRefreshToken" where "referenceId"=new.org and "userId"=new."userId" and "clientId"=new."clientId")
    or exists (select 1 from "mcpOAuthGrant" where "consentId"=new.id)
    or exists (select 1 from "mcpReadApproval" where "consentId"=new.id)
    or exists (select 1 from "mcpOAuthTicketUse" where "consentId"=new.id)
    then raise(abort,'Incomplete MCP disconnect') end;
end;
