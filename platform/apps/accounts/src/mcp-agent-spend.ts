import { sql } from "kysely";
import {
  AGENT_AUTHORITY_APP, mcpDigest,
  type McpFixedReadInputs,
} from "@admetos/contracts";
import { currentTrace } from "@admetos/sdk/trace";
import { AGENT_AUTHORITY_SCOPE, AGENT_STATUS } from "./agent-authority.js";
import { INSTALLATION_STATUS } from "./installations.js";
import type { Sql } from "./limits.js";
import type { LimitSnapshot } from "./mcp-boundaries.js";
import { agentReadClient } from "./mcp-identity.js";
import { readSlots, type ReadSlotSpend } from "./mcp-read-slots.js";

/** The audit and short-lived spend row share a non-secret run reference.
 * Never use a request id, app ticket, argument digest or list as the key. */
export async function agentReadReference(issuer: unknown, jti: unknown) {
  if (typeof issuer !== "string" || !issuer || typeof jti !== "string" || !/^[A-Za-z0-9]{32}$/.test(jti)) {
    throw Error("Missing agent run identity");
  }
  return (await mcpDigest(["admetos.agent-spend/v1", issuer, jti])).slice("sha256:".length);
}

interface Actor {
  agentId: string; clientId: string; org: { id: string; slug: string }; exp: number;
}
/** Only bind after validating a signed agent read grant. Each caller must
 * first authorize the exact tool, proof and scopes at this snapshot.
 * The returned closure belongs to a single exchange and never crosses
 * the private Accounts boundary. The database serializes separate calls. */
export function agentReadSpend(
  db: Sql, actor: Actor, issuer: unknown, jti: unknown, inputs: McpFixedReadInputs, current: LimitSnapshot,
): ReadSlotSpend {
  const { id: org, slug } = actor.org;
  const { agentId, clientId, exp } = actor;
  const ids = [JSON.stringify(["workspace"]), JSON.stringify(["agent", agentId])];
  const policies = ids.map(target => {
    const row = current.selections.find(s => s.target === target);
    if (!row || current.org !== org || current.selections.length !== ids.length) throw Error("Missing agent policies");
    return sql`(select b.revision from "mcpBoundary" b where b."organizationId" = ${org} and b.selector = ${target})
      is ${row.ruleRevision}`;
  });
  return async (deadline, cells, requireAll) => {
    const { reads, mask, checks, accepted } = readSlots(org, exp, inputs, current, deadline, cells, requireAll);
    if (!reads.length) return new Set();
    const ref = await agentReadReference(issuer, jti);
    const at = Date.now();
    const { rows } = await sql<{ id: string; slot: number }>`
      with available as materialized (
        select coalesce((select spent from "mcpAgentReadUse" where "runRef" = ${ref}), 0) as spent
        from "agentPrincipal" p
        join organization o on o.id = p."organizationId"
        ${agentReadClient(clientId)}
        join "appInstallation" g on g."organizationId" = p."organizationId"
          and g."appId" = ${AGENT_AUTHORITY_APP} and g.status = ${INSTALLATION_STATUS.active}
        where p."organizationId" = ${org} and p."agentId" = ${agentId} and p."appId" = ${AGENT_AUTHORITY_APP}
          and p.status = ${AGENT_STATUS.active} and o.slug = ${slug}
          and exists (select 1 from json_each(g.scopes) where value = ${AGENT_AUTHORITY_SCOPE})
          and unixepoch() < ${deadline} and ${at} < ${deadline * 1000}
          and ${sql.join([...policies, ...checks], sql` and `)}
      )
      insert into "mcpReserveAgentRead" (id,"at","organizationId","agentId","target","traceId","detail",
        "runRef","slot","expiresAt","deadline")
        select json_extract(r.value,'$.id'),${at},${org},${agentId},json_extract(r.value,'$.app'),
          ${currentTrace()?.traceId ?? null},json_extract(r.value,'$.detail'),${ref},json_extract(r.value,'$.slot'),
          cast(${exp} as integer),cast(${deadline} as integer)
        from available cross join json_each(${JSON.stringify(reads)}) r
        where ${mask ? sql`(spent & ${mask})=0 and` : sql``} (spent & (1 << json_extract(r.value,'$.slot'))) = 0 order by r.key
      returning id,slot`.execute(db);
    return accepted(rows);
  };
}
