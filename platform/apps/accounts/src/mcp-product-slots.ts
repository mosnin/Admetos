import { sql } from "kysely";
import { MCP_DISCOVERY_WIDTH, MCP_READ_LIST_APPS, Slug } from "@admetos/contracts";
import { INSTALLATION_STATUS } from "./installations.js";

/** One active web registration. Two matching registrations are ambiguous
 * even if only one is enabled. Use the same join for paging and exchange. */
export const registrationJoin = sql`left join "oauthClient" c on coalesce(c.disabled, 0) = 0 and c.id = (
  select min(id) from (
    select r.id from "oauthClient" r
    where r."softwareId" = i."appId" and r."applicationType" = 'web' limit 2
  ) having count(*) = 1
)`;

export type ProductSlot = {
  requestedApp: string | null; installedOrg: string | null; installedApp: string | null;
  installedScopes: string | null; installedTools: string | null; installedReview: string | null;
  productClient: string | null; productName: string | null; productScopes: string | null; productMetadata: string | null;
};

/** One additional row per explicit product, including a positive indication
 * of a miss. Preserve the original JSON columns without nesting or copying
 * them into a permission row. Only the authenticated bounded target set is
 * eligible for this optimization. Allow twelve slots only when minting
 * agent reads or checking one complete version 2 ticket request. */
export function productSlots(org: string, apps?: readonly string[], wide = false) {
  if (!apps) return { wanted: sql``, fields: sql``, join: sql`` };
  if (apps.length < 1 || apps.length > (wide ? MCP_READ_LIST_APPS : MCP_DISCOVERY_WIDTH) || new Set(apps).size !== apps.length ||
      apps.some(id => !Slug.safeParse(id).success)) throw Error("Invalid MCP product selection");
  return {
    wanted: sql`union all select null, value from json_each(${JSON.stringify(apps)})`,
    fields: sql`, i."organizationId" as "installedOrg", i."appId" as "installedApp",
      i.scopes as "installedScopes", i.tools as "installedTools", i."mcpGrant" as "installedReview",
      c."clientId" as "productClient", c.name as "productName", c.scopes as "productScopes", c.metadata as "productMetadata"`,
    join: sql`left join "appInstallation" i on i."organizationId" = ${org} and i."appId" = w.app
      and i.status = ${INSTALLATION_STATUS.active} and i."mcpGrant" is not null
      ${registrationJoin}`,
  };
}

/** A missing installation is an explicit non-grant. A missing or repeated
 * row, a different product or an inconsistent tenant fails the snapshot. */
export function checkedRegistrations(org: string, apps: readonly string[], rows?: readonly ProductSlot[]) {
  const expected = new Set(apps);
  const invalid = () => new Error("Inconsistent MCP installation snapshot");
  if (!rows || expected.size !== apps.length || rows.length !== expected.size) throw invalid();
  const entries = [];
  for (const row of rows) {
    if (!row.requestedApp || !expected.delete(row.requestedApp)) throw invalid();
    if (row.installedApp === null && row.installedOrg === null) continue;
    if (row.installedOrg !== org || row.installedApp !== row.requestedApp ||
        typeof row.installedReview !== "string" || typeof row.installedScopes !== "string") throw invalid();
    entries.push({
      appId: row.installedApp, scopes: row.installedScopes, tools: row.installedTools, mcpGrant: row.installedReview,
      clientId: row.productClient, name: row.productName, registeredScopes: row.productScopes, metadata: row.productMetadata,
    });
  }
  return entries;
}
