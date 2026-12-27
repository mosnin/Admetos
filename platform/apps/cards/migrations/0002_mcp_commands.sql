-- Workspace reservations for MCP mutations. No arguments, keys or results.
create table if not exists admetos_mcp_commands (
  org_id text not null,
  operation text not null,
  input_digest text not null,
  started_at integer not null,
  completed_at integer,
  primary key (org_id, operation)
) without rowid;
create index if not exists admetos_mcp_completed on admetos_mcp_commands (completed_at)
  where completed_at is not null;
