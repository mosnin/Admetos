import { sql } from "kysely";
import { MCP_GRAPH_SCOPE } from "@admetos/contracts";
import { INSTALLATION_STATUS, appRecord, installedAgentScopes, list } from "./installations.js";
import { registrationJoin } from "./mcp-product-slots.js";

/** One candidate source of the agent's events:read scope. Keep declarations
 * out of ordinary directory, key and product-exchange reads. */
export interface GraphSource {
  graphApp: string | null;
  installedGraphScopes: string | null;
  graphReview: string | null;
  graphClient: string | null;
  graphScopes: string | null;
  graphMetadata: string | null;
}

/** Narrow by necessary conditions only. The issuer uses installedAgentScopes
 * on the complete registration to decide. An app without an MCP endpoint
 * may supply this scope. Otherwise the installation also needs a current
 * destination review including agent access. Fetch no credentials. */
export function graphSource(org: string, after?: string) {
  return sql`left join (
    select i."appId" as "graphApp", i.scopes as "installedGraphScopes", i."mcpGrant" as "graphReview",
      c."clientId" as "graphClient", c.scopes as "graphScopes", c.metadata as "graphMetadata"
    from "appInstallation" i
    ${registrationJoin}
    where i."organizationId" = ${org} and i.status = ${INSTALLATION_STATUS.active}
      ${after === undefined ? sql`` : sql`and i."appId" > ${after}`}
      and c.id is not null
      and case when json_valid(i.scopes) then exists (
        select 1 from json_each(i.scopes) where type = 'text' and atom = ${MCP_GRAPH_SCOPE}
      ) else 0 end
      and case when json_valid(c.scopes) then exists (
        select 1 from json_each(c.scopes) where type = 'text' and atom = ${MCP_GRAPH_SCOPE}
      ) else 0 end
      and case when json_valid(c.metadata) then
        json_extract(c.metadata, '$.admetos.appId') = i."appId" and exists (
          select 1 from json_each(c.metadata, '$.admetos.agentScopes') where type = 'text' and atom = ${MCP_GRAPH_SCOPE}
        ) and case
          when json_type(c.metadata, '$.admetos.mcpUrl') is null then 1
          when json_valid(i."mcpGrant") then json_extract(i."mcpGrant", '$.url') = json_extract(c.metadata, '$.admetos.mcpUrl')
            and json_extract(i."mcpGrant", '$.protocolVersion') is json_extract(c.metadata, '$.admetos.mcpProtocolVersion')
            and exists (select 1 from json_each(i."mcpGrant", '$.agents') where type = 'text' and atom = ${MCP_GRAPH_SCOPE})
          else 0 end
        else 0 end
    order by i."appId" limit 1
  ) g on 1 = 1`;
}

export function grantsGraph(row: GraphSource) {
  if (!row.graphApp || !row.graphClient) return false;
  const app = appRecord({ clientId: row.graphClient, scopes: row.graphScopes, metadata: row.graphMetadata }, row.graphApp);
  return !!app && installedAgentScopes({ scopes: list(row.installedGraphScopes), mcpGrant: row.graphReview }, app)
    .includes(MCP_GRAPH_SCOPE);
}
