-- The reviewed destination and agent scope ceiling of an installation.
-- Leave old rows NULL. The workspace must review a destination before
-- Accounts releases any MCP audience tokens for that installation.
alter table "appInstallation" add column "mcpGrant" text;
