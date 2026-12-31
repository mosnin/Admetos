import { MCP_CALL_TTL_SECONDS, OrgId } from "@admetos/contracts";
import type { McpPostgresQuery } from "./mcp-postgres.js";

/** One primary writer shared by every replica of this product. Return
 * true only after committing a new, unique ticket. Never retry an
 * uncertain commit and never store the bearer or a product result. */
export interface McpReadRedemptions {
  redeem(ticket: string, expiresAt: number): Promise<boolean>;
}

export const MCP_READ_REDEMPTIONS_SQL = `create table if not exists admetos_mcp_read_redemptions (
  ticket text primary key check (length(ticket) = 71 and substr(ticket, 1, 7) = 'sha256:'
    and substr(ticket, 8) not glob '*[^a-f0-9]*'),
  expires_at integer not null check (typeof(expires_at) = 'integer' and expires_at > 0)
) without rowid;
create index if not exists admetos_mcp_read_expiry on admetos_mcp_read_redemptions (expires_at);
create trigger if not exists admetos_mcp_read_cleanup after insert on admetos_mcp_read_redemptions
begin
  delete from admetos_mcp_read_redemptions where ticket in (
    select ticket from admetos_mcp_read_redemptions
    where expires_at <= unixepoch() - 600 order by expires_at limit 8
  );
end;`;

/** Apply once, after the base ledger and before enabling organization
 * mode. Leave the unique ticket and every prior tombstone in place.
 * '@legacy' is outside the OrgId domain and unavailable to new writers. */
export const MCP_READ_ORGANIZATIONS_SQL = `alter table admetos_mcp_read_redemptions add column org_id text not null default '@legacy'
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
end;`;

interface Port {
  prepare(statement: string): {
    bind(...values: (number | string)[]): { first<T>(): Promise<T | null> };
  };
}

const future = MCP_CALL_TTL_SECONDS + 5;

function check(ticket: string, expiresAt: number) {
  if (typeof ticket !== "string" || !/^sha256:[a-f0-9]{64}$/.test(ticket) || !Number.isSafeInteger(expiresAt)) {
    throw Error("Invalid MCP read ticket");
  }
  const now = Math.floor(Date.now() / 1000);
  return expiresAt > now && expiresAt <= now + future;
}

function accepted(row: unknown, ticket: string, expiresAt: number) {
  return !!row && typeof row === "object" && !Array.isArray(row) && Object.keys(row).length === 1 &&
    Object.hasOwn(row, "ticket") && (row as { ticket: unknown }).ticket === ticket && check(ticket, expiresAt);
}

const claim = `insert into admetos_mcp_read_redemptions (ticket, expires_at)
  select ?1, ?2 where ?2 > unixepoch() and ?2 <= unixepoch() + ${future}
  on conflict (ticket) do nothing returning ticket`;

/** One SQLite statement. The primary checks its own clock and cleans a
 * bounded number of expired records in the same commit. */
export function d1McpReadRedemptions(db: Port): McpReadRedemptions {
  return {
    async redeem(ticket, expiresAt) {
      if (!check(ticket, expiresAt)) return false;
      const row = await db.prepare(claim).bind(ticket, expiresAt).first<{ ticket: string }>();
      return accepted(row, ticket, expiresAt);
    },
  };
}

/** Optional idle-time cleanup on the same D1 primary. Use its clock and
 * the same grace period as the insert trigger. No caller-supplied cutoff. */
export async function pruneMcpReadRedemptions(db: {
  prepare(statement: string): { run(): Promise<{ meta: { changes: number } }> };
}): Promise<number> {
  const result = await db.prepare(`delete from admetos_mcp_read_redemptions where ticket in (
    select ticket from admetos_mcp_read_redemptions
    where expires_at <= unixepoch() - 600 order by expires_at limit 256
  )`).run();
  return result.meta.changes;
}

const scopedClaim = `insert into admetos_mcp_read_redemptions (ticket, expires_at, org_id)
  select ?1, ?2, ?3 where ?2 > unixepoch() and ?2 <= unixepoch() + ${future}
  on conflict (ticket) do nothing returning ticket, org_id`;

/** Bind only to a verified organization. The ticket alone is still the
 * unique key. A different organization never supplies another use. */
export function d1McpOrgReadRedemptions(db: Port, organization: string): McpReadRedemptions {
  const valid = OrgId.safeParse(organization).success;
  return {
    async redeem(ticket, expiresAt) {
      if (!valid || !check(ticket, expiresAt)) return false;
      const row = await db.prepare(scopedClaim).bind(ticket, expiresAt, organization)
        .first<{ ticket: string; org_id: string }>();
      return !!row && typeof row === "object" && !Array.isArray(row) && Object.keys(row).length === 2 &&
        Object.hasOwn(row, "ticket") && Object.hasOwn(row, "org_id") &&
        row.ticket === ticket && row.org_id === organization && check(ticket, expiresAt);
    },
  };
}

/** A dedicated writable node:sqlite primary. Never join an outer transaction
 * that can roll back the ticket after the read has escaped. Exhaust RETURNING
 * synchronously to confirm the implicit commit before yielding to another task. */
export function sqliteMcpReadRedemptions(db: {
  readonly isTransaction: boolean;
  prepare(statement: string): { all(ticket: string, expires: number): unknown[] };
}): McpReadRedemptions {
  const insert = db.prepare(claim);
  return {
    async redeem(ticket, expiresAt) {
      if (!check(ticket, expiresAt) || db.isTransaction !== false) return false;
      const rows = insert.all(ticket, expiresAt);
      return db.isTransaction === false && Array.isArray(rows) && rows.length === 1 && accepted(rows[0], ticket, expiresAt);
    },
  };
}

/** Run as the migration owner after the optional commands migration.
 * Grant the product role only schema usage and select, insert and delete
 * on this table. Require row security and a non-owner service role. */
export const MCP_POSTGRES_READ_REDEMPTIONS_SQL = `create schema if not exists admetos_mcp;
revoke all on schema admetos_mcp from public;
create table admetos_mcp.read_redemptions (
  ticket text collate "C" primary key check (ticket ~ '^sha256:[0-9a-f]{64}$'),
  expires_at bigint not null check (expires_at > 0)
);
revoke all on table admetos_mcp.read_redemptions from public;
create index mcp_read_expiry on admetos_mcp.read_redemptions (expires_at);
alter table admetos_mcp.read_redemptions enable row level security;
create policy ticket_read on admetos_mcp.read_redemptions for select using (true);
create policy ticket_start on admetos_mcp.read_redemptions for insert with check
  (expires_at > extract(epoch from statement_timestamp())
  and expires_at <= floor(extract(epoch from statement_timestamp())) + ${future});
create policy ticket_prune on admetos_mcp.read_redemptions for delete using
  (expires_at <= extract(epoch from statement_timestamp()) - 600);`;

/** Use one autocommit statement at the primary. No read replica or outer
 * transaction can confirm the durable right to run a product handler. */
export function postgresMcpReadRedemptions(query: McpPostgresQuery): McpReadRedemptions {
  return {
    async redeem(ticket, expiresAt) {
      if (!check(ticket, expiresAt)) return false;
      const rows = await query(`with pruned as (
        delete from admetos_mcp.read_redemptions where ticket in (
          select ticket from admetos_mcp.read_redemptions
          where expires_at <= extract(epoch from statement_timestamp()) - 600
          order by expires_at, ticket limit 8
        )
      ) insert into admetos_mcp.read_redemptions (ticket, expires_at)
        select $1, $2::bigint where $2::bigint > extract(epoch from statement_timestamp())
          and $2::bigint <= floor(extract(epoch from statement_timestamp())) + ${future}
        on conflict (ticket) do nothing returning ticket`, [ticket, String(expiresAt)]);
      return Array.isArray(rows) && rows.length === 1 && accepted(rows[0], ticket, expiresAt);
    },
  };
}
