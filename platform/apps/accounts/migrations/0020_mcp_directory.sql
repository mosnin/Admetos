-- MCP lookups must not scale with unrelated dynamic OAuth registrations
-- or installations that have never been reviewed for MCP. Keep the existing unique keys and semantics.
-- Unregistered software ids consume no entries in this partial index.
create index "oauthClient_softwareId_applicationType_idx"
  on "oauthClient" ("softwareId", "applicationType") where "softwareId" is not null;
create index "appInstallation_org_status_app_idx"
  on "appInstallation" ("organizationId", "status", "appId") where "mcpGrant" is not null;
