-- Match the registered application lookup used by MCP and the manifest registrar.
-- An existing workspace can have both native and web clients for one software id.
create index "oauthClient_softwareId_applicationType_idx" on "oauthClient" ("softwareId", "applicationType");
