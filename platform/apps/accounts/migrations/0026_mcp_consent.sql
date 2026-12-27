-- ADR 0130. Public registrations for the MCP audience only. A consent
-- change and ending the superseded refresh grants must happen together.
alter table "oauthConsent" add column "mcpRevision" integer not null default 0;
-- A consent that predates this migration may have live codes, refresh
-- tokens and access tokens without a grant id. Only those unchanged rows
-- accept the old format. A first reduction ends that exception forever.
alter table "oauthConsent" add column "mcpBound" integer not null default 0 check ("mcpBound" in (0,1));
create table "mcpOAuthGrant" (
  "id" text primary key not null,
  "codeHash" text not null unique,
  "consentId" text not null references "oauthConsent"(id) on delete cascade,
  "expiresAt" integer not null,
  "ceiling" text check ("ceiling" is null or (json_valid("ceiling") and json_type("ceiling")='array'))
);
create index "mcpOAuthGrant_consent" on "mcpOAuthGrant" ("consentId");
create index "mcpOAuthGrant_expiry" on "mcpOAuthGrant" ("expiresAt");
create index "oauthRefreshToken_mcp_consent" on "oauthRefreshToken" ("referenceId","userId","clientId");

drop index "auditLog_mcp_settings";
create index "auditLog_mcp_settings" on "auditLog" ("organizationId","seq" desc)
  where "action" in ('mcp_permissions.changed', 'mcp_clients.changed', 'mcp_consent.granted', 'mcp_consent.changed');

-- Better Auth 1.7 issues authorization codes through verification. Its
-- identifier is the stored token hash, also the authorizationCodeId on
-- every generation of a rotated refresh grant. Never store a raw code.
-- The independent random grant id is the only reference put in a JWT.
-- A missing link after a provider change must stop bound token issuance.
create trigger "mcpConsent_code" after insert on "verification"
when case when json_valid(new.value) then json_extract(new.value,'$.type')='authorization_code' else 0 end
begin
  insert into "mcpOAuthGrant" (id,"codeHash","consentId","expiresAt")
    select lower(hex(randomblob(16))),new.identifier,a.id,cast(strftime('%s',new."expiresAt") as integer)+960
    from "oauthConsent" a join "oauthClient" c on c."clientId"=a."clientId"
    join "oauthClientResource" r on r."clientId"=a."clientId" and r."resourceId"='urn:admetos:mcp'
    where a."clientId"=json_extract(new.value,'$.query.client_id') and a."userId"=json_extract(new.value,'$.userId')
      and a."referenceId"=json_extract(new.value,'$.referenceId') and c."softwareId" is null and c."tokenEndpointAuthMethod"='none';
  -- Keep pace with code creation even when the regular sweep falls behind.
  delete from "mcpOAuthGrant" where rowid in (
    select rowid from "mcpOAuthGrant" where "expiresAt"<=cast(strftime('%s','now') as integer) order by "expiresAt" limit 2
  );
end;

-- Store counts and switches only. Never copy a client URL, callback,
-- name, review proof, list of permissions, session, code or token.
create trigger "mcpConsent_granted" after insert on "oauthConsent"
when new."userId" is not null and new."referenceId" is not null and exists (
  select 1 from "oauthClient" c join "oauthClientResource" r on r."clientId"=c."clientId"
  where c."clientId"=new."clientId" and c."softwareId" is null and c."tokenEndpointAuthMethod"='none'
    and r."resourceId"='urn:admetos:mcp'
) begin
  update "oauthConsent" set "mcpBound"=1 where id=new.id;
  insert into "auditLog" ("id","at","organizationId","userId","actorType","actorId","action","target","outcome","detail")
  select 'aud_' || lower(hex(randomblob(12))), cast(strftime('%s','now') as integer)*1000, new."referenceId",
    new."userId", 'user', new."userId", 'mcp_consent.granted', 'client', 'success',
    json_object('optional',count(distinct case when value <> 'openid' then value end),
      'offline',coalesce(max(value='offline_access'),0), 'graph',coalesce(max(value='events:read'),0))
  from json_each(case when json_valid(new.scopes) then new.scopes else '[]' end);
end;

-- Even re-approving the same scopes retires every open copy of that
-- review. Bump on all writers, including an older Accounts instance.
create trigger "mcpConsent_revision" after update of "scopes" on "oauthConsent"
when old."referenceId" is not null and exists (
  select 1 from "oauthClient" c join "oauthClientResource" r on r."clientId"=c."clientId"
  where c."clientId"=new."clientId" and c."softwareId" is null and c."tokenEndpointAuthMethod"='none'
    and r."resourceId"='urn:admetos:mcp'
) begin
  update "oauthConsent" set "mcpRevision"=old."mcpRevision"+1 where id=new.id;
end;

create trigger "mcpConsent_reduced" after update of "scopes" on "oauthConsent"
when old.scopes is not new.scopes and new."userId" is not null and new."referenceId" is not null and exists (
  select 1 from "oauthClient" c join "oauthClientResource" r on r."clientId"=c."clientId"
  where c."clientId"=new."clientId" and c."softwareId" is null and c."tokenEndpointAuthMethod"='none'
    and r."resourceId"='urn:admetos:mcp'
) and case when json_valid(old.scopes) and json_valid(new.scopes)
    and json_type(old.scopes)='array' and json_type(new.scopes)='array' then exists (
  select value from json_each(old.scopes) except select value from json_each(new.scopes)
) else 1 end begin
  -- The first removal closes renewal. An older signed access token can
  -- keep only scopes continuously present since it was issued. A future
  -- expansion can never bring back a previously withdrawn permission.
  update "mcpOAuthGrant"
    set "ceiling"=case when json_valid(old.scopes) and json_valid(new.scopes)
      and json_type(old.scopes)='array' and json_type(new.scopes)='array' then
        (select json_group_array(value) from (
          select value from json_each(coalesce("mcpOAuthGrant".ceiling,old.scopes))
          intersect select value from json_each(new.scopes)
        )) else '[]' end,
        "expiresAt"=min("expiresAt",cast(strftime('%s','now') as integer)+960)
    where "consentId"=new.id;
  update "oauthConsent" set "mcpBound"=1 where id=new.id and "mcpBound"=0;
  -- Retire even previously rotated records for this grant. Otherwise a
  -- later presentation could trigger the provider's wider response to
  -- refresh token reuse for this entire user and client across workspaces.
  delete from "oauthRefreshToken"
    where "referenceId"=new."referenceId" and "userId"=new."userId" and "clientId"=new."clientId";
end;

create trigger "mcpConsent_changed" after update of "scopes" on "oauthConsent"
when old.scopes is not new.scopes and new."userId" is not null and new."referenceId" is not null and exists (
  select 1 from "oauthClient" c join "oauthClientResource" r on r."clientId"=c."clientId"
  where c."clientId"=new."clientId" and c."softwareId" is null and c."tokenEndpointAuthMethod"='none'
    and r."resourceId"='urn:admetos:mcp'
) begin
  insert into "auditLog" ("id","at","organizationId","userId","actorType","actorId","action","target","outcome","detail")
  select 'aud_' || lower(hex(randomblob(12))), cast(strftime('%s','now') as integer)*1000, new."referenceId",
    new."userId", 'user', new."userId", 'mcp_consent.changed', 'client', 'success',
    json_object('optional',count(distinct case when value <> 'openid' then value end),
      'offline',coalesce(max(value='offline_access'),0), 'graph',coalesce(max(value='events:read'),0))
  from json_each(case when json_valid(new.scopes) then new.scopes else '[]' end);
end;
-- Either order of concurrent statements must close a late refresh token.
-- An issue that passed the claim hook before a narrower consent committed
-- must not leave a reusable credential after that commit.
create trigger "mcpConsent_refresh" after insert on "oauthRefreshToken"
when new."revoked" is null and exists (
  select 1 from "oauthClient" c join "oauthClientResource" r on r."clientId"=c."clientId"
  where c."clientId"=new."clientId" and c."softwareId" is null and c."tokenEndpointAuthMethod"='none'
    and r."resourceId"='urn:admetos:mcp'
) and not exists (
  select 1 from "oauthConsent" a
  where a."referenceId"=new."referenceId" and a."userId"=new."userId" and a."clientId"=new."clientId"
    and (a."mcpBound"=0 or exists (
      select 1 from "mcpOAuthGrant" g where g."codeHash"=new."authorizationCodeId" and g."consentId"=a.id
        and g.ceiling is null and g."expiresAt">cast(strftime('%s','now') as integer)
    ))
    and case when json_valid(a.scopes) and json_valid(new.scopes) then
      exists (select 1 from json_each(a.scopes) where value='offline_access')
      and not exists (select value from json_each(new.scopes) except select value from json_each(a.scopes))
      else 0 end
) begin
  delete from "oauthRefreshToken" where id=new.id;
end;

-- Keep one lineage while its latest refresh token or access token
-- might still be used. The provider enforces each credential's own TTL.
create trigger "mcpConsent_rotated" after insert on "oauthRefreshToken"
when new."revoked" is null and new."authorizationCodeId" is not null
begin
  update "mcpOAuthGrant" set "expiresAt"=max("expiresAt",cast(strftime('%s',new."expiresAt") as integer)+960)
    where "codeHash"=new."authorizationCodeId" and ceiling is null and
      "expiresAt">cast(strftime('%s','now') as integer) and "consentId" in (
        select id from "oauthConsent" a where a."clientId"=new."clientId" and a."userId"=new."userId"
          and a."referenceId"=new."referenceId"
      );
end;

create trigger "mcpConsent_removed" after delete on "oauthConsent"
when old."userId" is not null and old."referenceId" is not null and exists (
  select 1 from "oauthClient" c join "oauthClientResource" r on r."clientId"=c."clientId"
  where c."clientId"=old."clientId" and c."softwareId" is null and c."tokenEndpointAuthMethod"='none'
    and r."resourceId"='urn:admetos:mcp'
) begin
  delete from "oauthRefreshToken"
    where "referenceId"=old."referenceId" and "userId"=old."userId" and "clientId"=old."clientId";
end;
