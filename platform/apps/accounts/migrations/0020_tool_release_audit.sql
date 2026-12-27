-- ADR 0026. A tool policy change and the recipients of its workspace
-- notices are one statement. Capture the grant bytes before a later approval,
-- removal or reinstall can change what this particular registration meant.
create index "appInstallation_app_status_idx" on "appInstallation" ("appId", "status");

create table "toolRelease" (
  "seq" integer primary key autoincrement,
  "id" text not null unique,
  "appId" text not null,
  "at" integer not null,
  "actorId" text not null,
  "ip" text,
  "traceId" text,
  "registration" text not null,
  "summary" text not null,
  "declarations" text not null
);

create index "toolRelease_app_seq_idx" on "toolRelease" ("appId", "seq");

-- One copy of a shared pin per group of at most 256 installation addresses.
-- The worker reads only the pin and group id. The audience stays in SQLite.
create table "toolReleaseGroup" (
  "seq" integer primary key autoincrement,
  "releaseId" text not null references "toolRelease" ("id"),
  "pin" text,
  "members" text not null check (json_array_length("members") between 1 and 256),
  "pending" integer check ("pending" >= 0)
);

create index "toolReleaseGroup_release_seq_idx" on "toolReleaseGroup" ("releaseId", "seq");

-- Per-statement dictionary. Sort references to representative rows rather
-- than the often large declaration bytes. Rowids never leave this statement.
-- A zero-byte blob represents a NULL pin, distinct from any text including ''.
create table "toolReleasePin" (
  "releaseId" text not null,
  "pin" text not null,
  "representative" integer not null,
  primary key ("releaseId", "pin")
) without rowid;

create trigger "toolRelease_capture" after insert on "toolRelease"
begin
  insert into "auditLog" ("id", "at", "actorType", "actorId", "action", "target", "outcome", "ip", "traceId", "detail")
    values (new."id", new."at", 'operator', new."actorId", 'operator.tools_published', new."appId", 'success',
            new."ip", new."traceId", new."registration");

  -- Only auditLog retains this value. Erasure can clear it before dispatch.
  update "toolRelease" set "ip" = null where "id" = new."id";

  insert into "toolReleasePin" ("releaseId", "pin", "representative")
    select new."id", ifnull("tools", x''), rowid from "appInstallation"
    where "appId" = new."appId" and "status" = 'active'
    on conflict ("releaseId", "pin") do nothing;

  insert into "toolReleaseGroup" ("releaseId", "members")
    select new."id", "addresses"
    from (
      select "pinId", json_group_array(json_array("organizationId", "id")) as "addresses"
      from (
        select i."id", i."organizationId", p."representative" as "pinId",
               row_number() over (partition by p."representative" order by i."id") - 1 as "position"
        from "appInstallation" i cross join "toolReleasePin" p
        where i."appId" = new."appId" and i."status" = 'active'
          and p."releaseId" = new."id" and p."pin" = ifnull(i."tools", x'')
      )
      group by "pinId", ("position" / 256)
    );

  delete from "toolReleasePin" where "releaseId" = new."id";

  -- Reuse the transient pages before copying one original per group.
  update "toolReleaseGroup" set "pin" = (
    select "tools" from "appInstallation" where "id" = json_extract("members", '$[0][1]')
  ) where "releaseId" = new."id";

  delete from "toolRelease" where "id" = new."id"
    and not exists (select 1 from "toolReleaseGroup" where "releaseId" = new."id");
end;

-- The pending count, every workspace entry and consumption of the group
-- commit together. A competing worker with an old list updates zero rows.
create trigger "toolReleaseGroup_append" after update of "pending" on "toolReleaseGroup"
when old."pending" is null and new."pending" is not null
begin
  insert into "auditLog" ("id", "at", "organizationId", "actorType", "actorId", "action", "target", "outcome", "ip", "traceId", "detail")
    select 'aud_' || lower(hex(randomblob(12))), r."at", json_extract(m.value, '$[0]'), 'operator',
           r."actorId", 'installation.tools_changed', r."appId", 'success', a."ip", r."traceId",
           json_set(r."summary", '$.installationId', json_extract(m.value, '$[1]'), '$.pending', new."pending")
    from "toolRelease" r left join "auditLog" a on a."id" = r."id"
    cross join json_each(new."members") m where r."id" = new."releaseId";

  select case when changes() <> json_array_length(new."members")
    then raise(abort, 'incomplete workspace audit') end;

  delete from "toolReleaseGroup" where "seq" = new."seq";
  delete from "toolRelease" where "id" = new."releaseId"
    and not exists (select 1 from "toolReleaseGroup" where "releaseId" = new."releaseId");
end;

-- An operator stages one private comparison before the provider updates its
-- web client. Only the fresh, opaque revision travels in provider metadata.
-- Each update consumes the matching review. A failed request can leave a
-- short-lived review here but cannot append a notice for an inactive policy.
create table "toolReview" (
  "id" text not null primary key,
  "clientId" text not null,
  "appId" text not null,
  "actorId" text not null,
  "ip" text,
  "traceId" text,
  "expires" integer not null,
  "previous" text not null,
  "revision" text,
  "declarations" text not null,
  "summary" text
);

create index "toolReview_expires_idx" on "toolReview" ("expires");

-- Publishing a different policy without a matching review is refused.
-- Also check no-change edits so a stale form cannot undo a concurrent
-- registration. Rotations, native clients and unrelated metadata are inert.
create trigger "toolReview_publish" after update of "metadata" on "oauthClient"
when old."applicationType" = 'web' and old."softwareId" is not null
  and (case when json_valid(old."metadata") then json_extract(old."metadata", '$.admetos.appId') end) = old."softwareId"
  and (
    (case when json_valid(new."metadata") then json_extract(new."metadata", '$.admetosReview') end)
      is not json_extract(old."metadata", '$.admetosReview')
    or coalesce((case when json_valid(new."metadata") then json_extract(new."metadata", '$.admetos.mcpTools') end), '[]')
      <> coalesce(json_extract(old."metadata", '$.admetos.mcpTools'), '[]')
  )
begin
  select case when not exists (
    select 1 from "toolReview"
    where "id" = json_extract(new."metadata", '$.admetosReview')
      and "clientId" = old."clientId" and "clientId" = new."clientId"
      and "appId" = old."softwareId" and "appId" = new."softwareId"
      and "appId" = json_extract(new."metadata", '$.admetos.appId')
      and new."applicationType" = 'web'
      and "expires" > unixepoch()
      and "revision" is json_extract(old."metadata", '$.admetosReview')
      and "previous" = coalesce(json_extract(old."metadata", '$.admetos.mcpTools'), '[]')
      and "declarations" = coalesce(json_extract(new."metadata", '$.admetos.mcpTools'), '[]')
  ) then raise(abort, 'tool review no longer matches') end;

  insert into "toolRelease" ("id", "appId", "at", "actorId", "ip", "traceId", "registration", "summary", "declarations")
    select "id", "appId", cast(unixepoch('subsec') * 1000 as integer), "actorId", "ip", "traceId",
           json_object('clientId', "clientId"), "summary", "declarations"
    from "toolReview" where "id" = json_extract(new."metadata", '$.admetosReview') and "summary" is not null;

  delete from "toolReview" where "id" = json_extract(new."metadata", '$.admetosReview');
end;
