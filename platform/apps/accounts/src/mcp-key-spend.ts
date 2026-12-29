import { sql } from "kysely";
import type { McpFixedReadInputs, OrgClaim } from "@admetos/contracts";
import { currentTrace } from "@admetos/sdk/trace";
import type { Sql } from "./limits.js";
import type { LimitSnapshot } from "./mcp-boundaries.js";
import { prospectiveMemberQuery } from "./mcp-identity.js";
import { readProductChecks, readSlots, unchangedMember, type ReadSlotSpend } from "./mcp-read-slots.js";

/** One exchange only. Recheck the primary at the point of debit. The
 * snapshot was already validated against every required permission layer.
 * A parent edit, a different role or team, or a changed product stops the
 * whole reservation. Previously spent inputs only suppress their slots. */
export function keyReadSpend(
  db: Sql, actor: { userId: string; org: OrgClaim; exp: number }, key: string,
  member: { role: string; teams: string }, inputs: McpFixedReadInputs, current: LimitSnapshot,
): ReadSlotSpend {
  const { org, userId, exp } = actor;
  checkSelection(current, org, userId, key);
  return async (deadline, cells, requireAll) => {
    const { reads, mask, checks, accepted } = readSlots(org.id, exp, inputs, current, deadline, cells, requireAll);
    if (!reads.length) return new Set();
    const at = Date.now();
    const { rows } = await sql<{ id: string; slot: number }>`
      with principal as materialized (${prospectiveMemberQuery(userId, org.id)}),
      available as materialized (
        select k."readGrantMask" as spent
        from "mcpAccessKey" k cross join principal p
        where k.id=${key} and k."organizationId"=${org.id} and k."userId"=${userId}
          and k."revokedAt" is null and k."expiresAt">=${deadline * 1000} and k."fixedReadDigest" is not null
          and k."readGrantLimit"=${inputs.hashes.length} and k."readGrantsUsed"<k."readGrantLimit"
          and k."readGrantMask" is not null and unixepoch()<${deadline} and ${at}<${deadline * 1000}
          and k."membershipVersion" is p.version and ${unchangedMember(org, member, current)}
          and ${sql.join(checks, sql` and `)}
      )
      insert into "mcpReserveFixedSlot" (id,"at","organizationId","userId","keyId","target",
        "traceId","detail","slot","deadline")
        select json_extract(r.value,'$.id'),${at},${org.id},${userId},${key},json_extract(r.value,'$.app'),
          ${currentTrace()?.traceId ?? null},json_extract(r.value,'$.detail'),json_extract(r.value,'$.slot'),
          cast(${deadline} as integer)
        from available cross join json_each(${JSON.stringify(reads)}) r
        where ${mask ? sql`(spent & ${mask})=0 and` : sql``} (spent & (1 << json_extract(r.value,'$.slot')))=0 order by r.key
      returning id,slot`.execute(db);
    return accepted(rows);
  };
}

function checkSelection(current: LimitSnapshot, org: OrgClaim, userId: string, key: string) {
  const selector = JSON.stringify(["key", userId, key]);
  if (current.org !== org.id || !current.selections.some(r => r.target === selector && r.ruleRevision === 1)) {
    throw Error("Missing fixed read selection");
  }
}

/** One pooled key, one exchange. Bind the decision to the same primary
 * write as the counter and audit. Never compare a stale counter value.
 * AuditLog supplies the affected products directly from its insert rows.
 * The outer k alias always denotes the key being charged. */
export function poolGuard(
  actor: { org: OrgClaim; userId: string }, key: string,
  member: { role: string; teams: string }, current: LimitSnapshot,
) {
  const { org, userId } = actor;
  checkSelection(current, org, userId, key);
  return (apps: readonly string[]) => {
    const checks = readProductChecks(org.id, current, apps);
    return sql`k.id=${key} and k."organizationId"=${org.id} and k."userId"=${userId}
      and k."readGrantMask" is null
      and exists (with principal as materialized (${prospectiveMemberQuery(userId, org.id)})
        select 1 from principal p where k."membershipVersion" is p.version
        and ${unchangedMember(org, member, current)})
      and ${sql.join(checks, sql` and `)}`;
  };
}
export type PoolGuard = ReturnType<typeof poolGuard>;
