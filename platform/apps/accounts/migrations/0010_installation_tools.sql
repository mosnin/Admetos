-- The tool declarations an installation grants (src/installations.ts, ADR 0026): the manifest's
-- `mcp.tools` at install time, as JSON. The MCP gateway checks every call against this pin, never
-- looser than what the app declares now; a re-registration that would loosen it, or adds a tool,
-- waits for an org admin. NULL on rows installed before this column: those pin nothing, so every
-- tool is undeclared at the gateway until an admin approves the app's declarations.
-- test/migration.test.ts fails if it drifts from the Better Auth schema.

alter table "appInstallation" add column "tools" text;
