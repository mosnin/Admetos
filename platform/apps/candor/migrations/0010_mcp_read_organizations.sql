alter table admetos_mcp_read_redemptions add column org_id text not null default '@legacy'
  check (org_id = '@legacy' or (length(org_id) between 12 and 68 and substr(org_id, 1, 4) = 'org_'
    and substr(org_id, 5) not glob '*[^a-zA-Z0-9]*' and instr(org_id, char(0)) = 0));
create trigger admetos_mcp_read_owner before insert on admetos_mcp_read_redemptions
when new.org_id = '@legacy'
begin
  select raise(abort, 'Verified organization required for a new MCP read');
end;
create trigger admetos_mcp_read_immutable before update of org_id on admetos_mcp_read_redemptions
begin
  select raise(abort, 'The MCP read organization is immutable');
end;
