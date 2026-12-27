-- A removed and then reinstalled app can still have the same primary key.
-- Stamp the return to active at the row transition, including from older
-- writers. A live grant refresh and removal itself keep the last generation.
alter table "appInstallation" add column "generation" integer not null default 1;

create trigger "appInstallation_reinstalled" after update of "status" on "appInstallation"
when old."status" = 'removed' and new."status" = 'active'
begin
  update "appInstallation" set "generation" = old."generation" + 1 where "id" = new."id";
end;
