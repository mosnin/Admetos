-- RFC 8628 device authorization (better-auth device-authorization plugin, with the
-- oauth-provider bridge's resources and oauthClientId fields). Generated with
-- better-auth getMigrations (sqlite); test/migration.test.ts fails if it drifts.

create table "deviceCode" ("id" text not null primary key, "deviceCode" text not null, "userCode" text not null, "userId" text, "expiresAt" date not null, "status" text not null, "lastPolledAt" date, "pollingInterval" integer, "clientId" text, "scope" text, "resources" text, "oauthClientId" text);

create unique index "deviceCode_deviceCode_uidx" on "deviceCode" ("deviceCode");

create unique index "deviceCode_userCode_uidx" on "deviceCode" ("userCode");
