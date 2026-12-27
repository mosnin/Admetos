-- ADR 0106. Preserve the policy on all existing keys and allow staged
-- migration before upgrading Accounts. New issuers specify this bit.
alter table "mcpAccessKey" add column "requiresSelection" integer not null default 0
  check ("requiresSelection" in (0, 1));

-- One insert creates the key, its initial block and the corresponding
-- permission audit record (0018). Any failure rolls back the entire insert.
-- Never copy a bearer, key hash or name into the permission record.
create trigger "mcpAccessKey_selection" after insert on "mcpAccessKey"
when new."requiresSelection" = 1 begin
  insert into "mcpBoundary" ("organizationId","selector","kind","userId","keyId",
    "revision","boundary","updatedAt","updatedBy")
  values (new."organizationId", json_array('key', new."userId", new.id), 'key',
    new."userId", new.id, 1, '{"version":1,"mode":"off"}', new."createdAt", new."userId");
end;

create trigger "mcpAccessKey_fixed_selection" before update of "requiresSelection" on "mcpAccessKey"
when new."requiresSelection" is not old."requiresSelection" begin
  select raise(abort, 'An access key cannot change its selection requirement');
end;

-- Protect the initial block across a staged upgrade. The live issuer also
-- checks the bit independently, including when a selection row is absent.
create trigger "mcpBoundary_key_inheritance" before update of "boundary" on "mcpBoundary"
when old."kind" = 'key' and json_extract(new."boundary", '$.mode') = 'inherit'
  and exists (select 1 from "mcpAccessKey" k where k.id = old."keyId" and k."requiresSelection" = 1) begin
  select raise(abort, 'This key requires an individual selection');
end;
