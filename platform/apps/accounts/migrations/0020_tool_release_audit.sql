-- ADR 0026. An operator registration and the recipients of its workspace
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

create trigger "toolRelease_capture" after insert on "toolRelease"
begin
  insert into "auditLog" ("id", "at", "actorType", "actorId", "action", "target", "outcome", "ip", "traceId", "detail")
    values (new."id", new."at", 'operator', new."actorId", 'operator.app_registered', new."appId", 'success',
            new."ip", new."traceId", new."registration");

  -- Only auditLog retains this value. Erasure can clear it before dispatch.
  update "toolRelease" set "ip" = null where "id" = new."id";

  insert into "toolReleaseGroup" ("releaseId", "pin", "members")
    select new."id", "tools", json_group_array(json_array("organizationId", "id"))
    from (
      select "id", "organizationId", "tools",
             row_number() over (partition by "tools" order by "id") - 1 as "position"
      from "appInstallation" where "appId" = new."appId" and "status" = 'active'
    )
    group by "tools", ("position" / 256);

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
