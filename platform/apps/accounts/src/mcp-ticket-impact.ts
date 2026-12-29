import { sql } from "kysely";
import { MCP_AUDIENCE, mcpDigest } from "@admetos/contracts";
import type { Sql } from "./limits.js";
import { canManage } from "./mcp-boundaries.js";
import { publicRegistration } from "./mcp-registration.js";

const LIMIT = 256;

// Bound index work before looking up a registration or approval. Keep a
// compact, ordered witness inside Accounts to catch changes during review,
// including two opposite transitions with no change to the counts.
// SQLite row numbers are local change indicators and convey no authority.
function sample(org: string, kind: "oauth" | "keys") {
  const rows = kind === "oauth" ? sql`
    select cast(rowid as text) as rid, "userId", id, "clientId", "mcpReadMode"
    from "oauthConsent" indexed by "oauthConsent_mcp_targets"
    where "referenceId"=${org} order by "userId", id limit ${LIMIT + 1}` : sql`
    select cast(rowid as text) as rid, "userId", id, "expiresAt", "readGrantMask"
    from "mcpAccessKey" indexed by "mcpAccessKey_mcp_targets"
    where "organizationId"=${org} and "revokedAt" is null order by "userId", id limit ${LIMIT + 1}`;
  const status = kind === "oauth" ? sql`case
    when not exists(select 1 from "oauthClient" c
      join "oauthClientResource" r on r."clientId"=c."clientId" and r."resourceId"=${MCP_AUDIENCE}
      where c."clientId"=a."clientId" and ${publicRegistration}) then -1
    when a."mcpReadMode"=1 and exists(select 1 from "mcpReadApproval" f
      where f."consentId"=a.id and f.tickets is not null) then 1 else 0 end` : sql`case
    when a."expiresAt" <= unixepoch()*1000 + cast(substr(strftime('%f','now'),4) as integer) then -1
    when a."readGrantMask" is not null then 1 else 0 end`;
  return sql`(select json_group_array(json_array(rid,status)) from (
    select a.rid, ${status} as status from (${rows}) a order by a."userId",a.id
  ))`;
}

export function ticketImpactQuery(org: string, actor: string, oauth: boolean, keys: boolean) {
  return sql<{ oauth: string | null; keys: string | null }>`
    select ${oauth ? sample(org, "oauth") : sql`null`} as oauth,
           ${keys ? sample(org, "keys") : sql`null`} as keys
    where ${canManage(org, actor, true)}`;
}

function count(raw: string | null) {
  if (raw === null) return;
  const rows: [string, number][] = JSON.parse(raw);
  const first = rows.slice(0, LIMIT);
  const ticketed = first.filter(([, status]) => status === 1).length;
  const ordinary = first.filter(([, status]) => status === 0).length;
  return { scanned: first.length, total: ticketed + ordinary, ticketed, ordinary, more: rows.length > LIMIT };
}

export async function ticketImpact(store: Sql, org: string, actor: string, oauth: boolean, keys: boolean) {
  const { rows: [record] } = await ticketImpactQuery(org, actor, oauth, keys).execute(store);
  if (!record || (oauth && !record.oauth) || (keys && !record.keys)) return;
  const checks = [];
  if (oauth) checks.push(sql`${sample(org, "oauth")} = ${record.oauth}`);
  if (keys) checks.push(sql`${sample(org, "keys")} = ${record.keys}`);
  const verified = sql.join(checks, sql` and `);
  return {
    oauth: count(record.oauth), keys: count(record.keys), digest: await mcpDigest([org, record.oauth, record.keys]),
    check: () => verified,
  };
}
