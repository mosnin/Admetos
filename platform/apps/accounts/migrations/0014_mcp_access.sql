-- MCP access for clients that do not register themselves the usual way (ADR 0058, 0059).
--
-- clientMetadataCache: one row per client ID metadata document URL Accounts has read (src/cimd.ts):
-- its ETag, when it was last read, and until when it is fresh. The client itself is the oauthClient
-- row the provider keeps (clientDiscoveryId 'cimd'). Times are epoch milliseconds.
--
-- mcpAccessKey: a workspace-scoped key a person mints for a client that takes only a pasted token
-- (src/access-keys.ts). Only the SHA-256 of the key is kept, with its last four characters to tell
-- keys apart. membershipVersion is the membership's version when the key was minted: once the
-- membership moves past it (a role or team change, a removal), the key stops working. Times are
-- epoch milliseconds.

create table "clientMetadataCache" ("clientId" text not null primary key, "etag" text, "fetchedAt" integer not null, "freshUntil" integer not null);

create table "mcpAccessKey" ("id" text not null primary key, "userId" text not null references "user" ("id") on delete cascade, "organizationId" text not null references "organization" ("id") on delete cascade, "name" text not null, "scopes" text not null, "keyHash" text not null unique, "hint" text not null, "membershipVersion" integer, "createdAt" integer not null, "expiresAt" integer not null, "revokedAt" integer, "lastUsedAt" integer);

create index "mcpAccessKey_userId_idx" on "mcpAccessKey" ("userId");

create index "mcpAccessKey_organizationId_userId_idx" on "mcpAccessKey" ("organizationId", "userId");
