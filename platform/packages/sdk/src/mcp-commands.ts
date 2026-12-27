import { MCP_COMPLETED_DAYS, checkMcpCommandAddress, checkMcpCommandInput } from "./mcp-command-data.js";
export * from "./mcp-command-data.js";
export * from "./mcp-postgres.js";
import type { McpCommandEvidence } from "@admetos/contracts";

/**
 * A single owner may start a mutation. Store no arguments, raw keys or
 * responses. An absent completion is unresolved forever unless the owner
 * reconciles it using product records. It does not become safe on timeout.
 */
export type Admission = "start" | "submitted" | "complete" | "conflict";

export interface McpCommands {
  /** Atomically reserve an operation id, comparing its immutable input digest. */
  reserve(operation: string, input: string, orgId: string): Promise<Admission>;
  /** Record a successful submission. A refusal or unacknowledged write stays unresolved. */
  complete(operation: string, input: string, orgId: string): Promise<void>;
  /** Optional, primary read only. Never reserve, complete or reset in this method. */
  observe?(operation: string, orgId: string): Promise<McpCommandEvidence>;
}

export const MCP_COMMANDS_SQL = `create table if not exists admetos_mcp_commands (
  org_id text not null,
  operation text not null,
  input_digest text not null,
  started_at integer not null,
  completed_at integer,
  primary key (org_id, operation)
) without rowid;
create index if not exists admetos_mcp_completed on admetos_mcp_commands (completed_at)
  where completed_at is not null;`;

interface MaintenancePort {
  prepare(statement: string): {
    bind(cutoff: number): { run(): Promise<{ meta: { changes: number } }> };
  };
}

export async function pruneMcpCommands(db: MaintenancePort, now = Date.now()): Promise<number> {
  const cutoff = now - MCP_COMPLETED_DAYS * 86_400_000;
  const result = await db.prepare(`delete from admetos_mcp_commands where (org_id, operation) in (
    select org_id, operation from admetos_mcp_commands
    where completed_at < ? order by completed_at limit 1000
  )`).bind(cutoff).run();
  return result.meta.changes;
}

/** Structural subset of D1. No Workers types required by a Node consumer. */
interface SqlPort {
  prepare(statement: string): {
    bind(...values: (string | number)[]): {
      first<T>(): Promise<T | null>;
    };
  };
}

/** Every write is one conditional statement against the primary database.
 * Neither an eventually consistent cache nor a process-local lock suffices. */
export function d1McpCommands(db: SqlPort): McpCommands & Required<Pick<McpCommands, "observe">> {
  async function read(operation: string, orgId: string) {
    const row = await db.prepare("select input_digest, completed_at from admetos_mcp_commands where org_id = ? and operation = ?")
      .bind(orgId, operation).first<{ input_digest: string; completed_at: number | null }>();
    if (row === null) return;
    checkMcpCommandInput(row.input_digest);
    if (row.completed_at !== null && (!Number.isSafeInteger(row.completed_at) || row.completed_at <= 0)) {
      throw new Error("Invalid command state");
    }
    return { state: row.completed_at === null ? "submitted" as const : "complete" as const, digest: row.input_digest };
  }
  return {
    async observe(operation, orgId) {
      checkMcpCommandAddress(operation, orgId);
      const row = await read(operation, orgId);
      return row ? { operation, ...row } : { operation, state: "absent" };
    },
    async reserve(operation, input, orgId) {
      checkMcpCommandAddress(operation, orgId);
      checkMcpCommandInput(input);
      const started = await db.prepare(`insert into admetos_mcp_commands (org_id, operation, input_digest, started_at)
        values (?, ?, ?, ?) on conflict (org_id, operation) do nothing returning operation`)
        .bind(orgId, operation, input, Date.now()).first<{ operation: string }>();
      if (started?.operation === operation) return "start";
      if (started !== null) throw Error("Invalid command receipt");
      const old = await read(operation, orgId);
      return old?.digest === input ? old.state : "conflict";
    },
    async complete(operation, input, orgId) {
      checkMcpCommandAddress(operation, orgId);
      checkMcpCommandInput(input);
      const row = await db.prepare(`update admetos_mcp_commands set completed_at = ?
        where org_id = ? and operation = ? and input_digest = ? and completed_at is null returning operation`)
        .bind(Date.now(), orgId, operation, input).first<{ operation: string }>();
      if (row?.operation !== operation) throw new Error("MCP completion not recorded");
    },
  };
}
