-- One revision per account. A conditional insert replaces the previous revision.
-- Ending sessions, changing access and writing the receipt succeed or fail together.
-- Restoration grants no new sessions, keys or tokens.
create table "platformControl" (
  "userId" text not null primary key on conflict replace references "user" ("id") on delete cascade,
  "revision" text not null unique,
  "action" text not null check ("action" in ('account.sessions_ended', 'account.suspended', 'account.restored')),
  "actorId" text not null check ("actorId" <> "userId"),
  "reason" text not null check ("reason" in ('request', 'security', 'policy', 'resolved')),
  "at" integer not null
);

create trigger "platformControl_apply" after insert on "platformControl" begin
  insert into "auditLog" ("id", "at", "userId", "actorType", "actorId", "action", "target", "outcome", "detail")
  values (new."revision", new."at", new."userId", 'operator', new."actorId", new."action", new."userId", 'success',
    json_object('reason', new."reason", 'sessions', (select count(*) from "session" where "userId" = new."userId" and "expiresAt" > strftime('%Y-%m-%dT%H:%M:%fZ', new."at" / 1000.0, 'unixepoch'))));
  update "oauthRefreshToken" set "revoked" = strftime('%Y-%m-%dT%H:%M:%fZ', new."at" / 1000.0, 'unixepoch')
    where new."action" <> 'account.restored' and "userId" = new."userId" and "revoked" is null;
  update "oauthAccessToken" set "revoked" = strftime('%Y-%m-%dT%H:%M:%fZ', new."at" / 1000.0, 'unixepoch')
    where new."action" <> 'account.restored' and "userId" = new."userId" and "revoked" is null;
  update "mcpAccessKey" set "revokedAt" = new."at"
    where new."action" = 'account.suspended' and "userId" = new."userId" and "revokedAt" is null;
  delete from "session" where new."action" <> 'account.restored' and "userId" = new."userId";
end;

-- Close the gap between checking an account and issuing a credential.
create trigger "platformControl_session" before insert on "session"
when exists (select 1 from "platformControl" where "userId" = new."userId" and "action" = 'account.suspended')
begin select raise(abort, 'Account unavailable'); end;

create trigger "platformControl_refresh" before insert on "oauthRefreshToken"
when exists (select 1 from "platformControl" where "userId" = new."userId" and "action" = 'account.suspended')
begin select raise(abort, 'Account unavailable'); end;

create trigger "platformControl_access" before insert on "oauthAccessToken"
when exists (select 1 from "platformControl" where "userId" = new."userId" and "action" = 'account.suspended')
begin select raise(abort, 'Account unavailable'); end;

create trigger "platformControl_mcp" before insert on "mcpAccessKey"
when exists (select 1 from "platformControl" where "userId" = new."userId" and "action" = 'account.suspended')
begin select raise(abort, 'Account unavailable'); end;

-- One recent second factor per owner. Session deletion also removes its proof.
create table "platformProof" (
  "sessionId" text not null primary key references "session" ("id") on delete cascade,
  "userId" text not null unique references "user" ("id") on delete cascade,
  "at" integer not null
);
