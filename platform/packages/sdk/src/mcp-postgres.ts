import type { McpCommands } from "./mcp-commands.js";
import { MCP_COMPLETED_DAYS, checkMcpCommandAddress, checkMcpCommandInput } from "./mcp-command-data.js";

/** Pass a parameterized driver on the product's primary in autocommit
 * mode. A successful reply must mean the statement has committed. */
export type McpPostgresQuery = (statement: string, values: string[]) => PromiseLike<readonly unknown[]>;

/** Apply once under a dedicated migration owner in the product database.
 * Keep this schema off all public API lists. Grant the service only the
 * documented columns. No grants to the product's end users. */
export const MCP_POSTGRES_COMMANDS_SQL = `create schema admetos_mcp;
revoke all on schema admetos_mcp from public;
create table admetos_mcp.commands (
  org_id text collate "C" not null check (octet_length(org_id) between 1 and 512),
  operation text collate "C" not null check (operation ~ '^sha256:[0-9a-f]{64}$'),
  input_digest text collate "C" not null check (input_digest ~ '^sha256:[0-9a-f]{64}$'),
  started_at timestamptz not null default statement_timestamp() check (isfinite(started_at)),
  completed_at timestamptz check (isfinite(completed_at)),
  primary key (org_id, operation)
);
revoke all on table admetos_mcp.commands from public;
create index mcp_completed on admetos_mcp.commands (completed_at)
  where completed_at is not null;
alter table admetos_mcp.commands enable row level security;
create policy command_read on admetos_mcp.commands for select using (true);
create policy command_start on admetos_mcp.commands for insert
  with check (completed_at is null and started_at = statement_timestamp());
create policy command_finish on admetos_mcp.commands for update
  using (completed_at is null)
  with check (completed_at = statement_timestamp());
create policy command_prune on admetos_mcp.commands for delete
  using (completed_at < statement_timestamp() - interval '${MCP_COMPLETED_DAYS * 24} hours');`;

function one(rows: readonly unknown[]) {
  if (!Array.isArray(rows) || rows.length > 1) throw Error("Invalid command reply");
  if (!rows.length) return;
  const row: unknown = rows[0];
  if (!row || typeof row !== "object" || Array.isArray(row)) throw Error("Invalid command row");
  return row as Record<string, unknown>;
}

export function postgresMcpCommands(query: McpPostgresQuery): Required<McpCommands> {
  async function read(operation: string, orgId: string) {
    const row = one(await query(`select input_digest, completed_at is not null as completed
      from admetos_mcp.commands where org_id=$1 and operation=$2`, [orgId, operation]));
    if (!row) return;
    const { input_digest, completed } = row;
    checkMcpCommandInput(input_digest);
    if (typeof completed !== "boolean") throw Error("Invalid command state");
    return { digest: input_digest, state: completed ? "complete" as const : "submitted" as const };
  }
  return {
    async observe(operation, orgId) {
      checkMcpCommandAddress(operation, orgId);
      const stored = await read(operation, orgId);
      return stored ? { operation, ...stored } : { operation, state: "absent" };
    },
    async reserve(operation, input, orgId) {
      checkMcpCommandAddress(operation, orgId);
      checkMcpCommandInput(input);
      const inserted = one(await query(`insert into admetos_mcp.commands (org_id, operation, input_digest)
        values ($1,$2,$3) on conflict (org_id, operation) do nothing returning operation`, [orgId, operation, input]));
      if (inserted) {
        if (inserted.operation !== operation) throw Error("Invalid command receipt");
        return "start";
      }
      // ON CONFLICT can see a concurrent insert outside this statement's
      // snapshot. Use a fresh primary statement. A miss never releases work.
      const prior = await read(operation, orgId);
      return prior?.digest === input ? prior.state : "conflict";
    },
    async complete(operation, input, orgId) {
      checkMcpCommandAddress(operation, orgId);
      checkMcpCommandInput(input);
      const updated = one(await query(`update admetos_mcp.commands set completed_at=statement_timestamp()
        where org_id=$1 and operation=$2 and input_digest=$3 and completed_at is null returning operation`,
        [orgId, operation, input]));
      if (updated?.operation !== operation) throw Error("MCP completion not recorded");
    },
  };
}

/** Maintenance identity only. Leave every unresolved operation untouched. */
export async function prunePostgresMcpCommands(query: McpPostgresQuery): Promise<number> {
  const rows = await query(`with batch as (
    select org_id, operation from admetos_mcp.commands
    where completed_at < statement_timestamp() - interval '${MCP_COMPLETED_DAYS * 24} hours'
    order by completed_at limit 1000
  )
  delete from admetos_mcp.commands as c using batch as b
    where c.org_id=b.org_id and c.operation=b.operation and c.completed_at is not null returning 1`, []);
  if (!Array.isArray(rows) || rows.length > 1000) throw Error("Invalid pruning reply");
  return rows.length;
}
