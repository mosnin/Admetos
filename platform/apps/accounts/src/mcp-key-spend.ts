import { sql } from "kysely";
import type { McpFixedReadInputs, OrgClaim } from "@admetos/contracts";
import { currentTrace } from "@admetos/sdk/trace";
import type { Sql } from "./limits.js";
import type { LimitSnapshot } from "./mcp-boundaries.js";
import { prospectiveMemberQuery } from "./mcp-identity.js";
import { readSlots, type ReadSlotSpend } from "./mcp-read-slots.js";

/** One exchange only. Recheck the primary at the point of debit. The
 * snapshot was already validated against every required permission layer.
 * A parent edit, a different role or team, or a changed product stops the
 * whole reservation. Previously spent inputs only suppress their slots. */
export function keyReadSpend(
  db: Sql, actor: { userId: string; org: OrgClaim; exp: number }, key: string,
  member: { role: string; teams: string }, inputs: McpFixedReadInputs, current: LimitSnapshot,
): ReadSlotSpend {
  const { org, userId, exp } = actor;
  const selector = JSON.stringify(["key", userId, key]);
  if (current.org !== org.id || !current.selections.some(r => r.target === selector && r.ruleRevision === 1)) {
    throw Error("Missing fixed read selection");
  }
  const policies = JSON.stringify(current.selections.map(r => [r.target, r.ruleRevision]));
  return async (deadline, cells) => {
    const { reads, checks, accepted } = readSlots(org.id, exp, inputs, current, deadline, cells);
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
          and (select count(*) from principal)=1 and k."membershipVersion" is p.version
          and p.version is ${org.membershipVersion ?? null} and p.verified=1 and p.role=${member.role}
          and p.teams=${member.teams} and p.slug=${org.slug} and p."orgName"=${org.name}
          and not exists (
            select 1 from json_each(${policies}) r left join "mcpBoundary" b
              on b."organizationId"=k."organizationId" and b.selector=json_extract(r.value,'$[0]')
            where b.revision is not json_extract(r.value,'$[1]'))
          and ${sql.join(checks, sql` and `)}
      )
      insert into "mcpReserveFixedSlot" (id,"at","organizationId","userId","keyId","target",
        "traceId","detail","slot","deadline")
        select json_extract(r.value,'$.id'),${at},${org.id},${userId},${key},json_extract(r.value,'$.app'),
          ${currentTrace()?.traceId ?? null},json_extract(r.value,'$.detail'),json_extract(r.value,'$.slot'),
          cast(${deadline} as integer)
        from available cross join json_each(${JSON.stringify(reads)}) r
        where (spent & (1 << json_extract(r.value,'$.slot')))=0 order by r.key
      returning id,slot`.execute(db);
    return accepted(rows);
  };
}
