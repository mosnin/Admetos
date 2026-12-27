-- Keyset pages and exact lookups for the session-only permission editor.
create index "oauthConsent_mcp_targets" on "oauthConsent" ("referenceId", "userId", "id");
create index "mcpAccessKey_mcp_targets" on "mcpAccessKey" ("organizationId", "userId", "id") where "revokedAt" is null;
create index "orgTeam_mcp_targets" on "orgTeam" ("organizationId", "id");
create index "agentPrincipal_mcp_targets" on "agentPrincipal" ("organizationId", "status", "agentId");
create index "member_mcp_workspaces" on "member" ("userId", "organizationId");
-- A preview counts modes across many connections without selecting boundary documents.
create index "mcpBoundary_mcp_coverage" on "mcpBoundary"
  ("organizationId", "selector", json_extract("boundary",'$.mode'), json_extract("boundary",'$.expiresAt'));
-- One member can have many independent OAuth grants in this workspace.
create index "oauthConsent_mcp_client" on "oauthConsent" ("referenceId", "userId", "clientId");
