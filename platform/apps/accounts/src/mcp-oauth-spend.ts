import { sql } from "kysely";
import { MCP_AUDIENCE, mcpGrantTicketNonce, type OrgClaim } from "@admetos/contracts";
import { currentTrace } from "@admetos/sdk/trace";
import type { Sql } from "./limits.js";
import type { LimitSnapshot } from "./mcp-boundaries.js";
import { prospectiveMemberQuery, type ConsentRow } from "./mcp-identity.js";
import { readRegistrationMatches } from "./mcp-registration.js";
import { readSlots, unchangedMember, type ReadSlotSpend } from "./mcp-read-slots.js";

/** The code, refresh and other grants can all refer to one review.
 * Serialize on (consent, slot). Keep the grant check until the same
 * statement as insertion, including the code's continuous scope ceiling. */
export function oauthReadSpend(
  db: Sql, actor: { userId: string; org: OrgClaim; exp: number; clientId: string },
  row: ConsentRow, current: LimitSnapshot,
): ReadSlotSpend {
  const { org, userId, clientId, exp } = actor;
  const { consentId, consentRevision, grantId, initialReceipt, initialTickets, initialBoundary, initialAt, role, teams } = row;
  const approval = current.oauthApproval;
  if (!consentId || !grantId || !initialReceipt || !initialTickets || !initialBoundary || !initialAt || !role ||
      !Number.isSafeInteger(consentRevision) || row.clientId !== clientId || !row.registrationId ||
      row.readMode !== 1 || current.org !== org.id || !approval ||
      mcpGrantTicketNonce(grantId) !== approval.tickets.inputs.nonce) throw Error("Missing ticket authority");
  return async (deadline, cells, requireAll) => {
    const { reads, mask, checks, accepted } = readSlots(org.id, exp, approval.tickets.inputs, current, deadline, cells, requireAll);
    if (!reads.length) return new Set();
    const at = Date.now();
    const { rows } = await sql<{ id: string; slot: number }>`
      with principal as materialized (${prospectiveMemberQuery(userId, org.id)}),
      available as materialized (
        select a.id from "oauthConsent" a
        join "mcpOAuthGrant" g on g.id=${grantId} and g."consentId"=a.id
        join "oauthClient" c on c."clientId"=a."clientId"
        join "mcpReadApproval" f on ${readRegistrationMatches}
        cross join principal p
        where a.id=${consentId} and a."referenceId"=${org.id} and a."userId"=${userId}
          and a."mcpRevision"=${consentRevision} and a.scopes is ${row.scopes}
          and a."mcpBound"=1 and a."mcpReadMode"=1 and a."clientId"=${clientId}
          and c.id=${row.registrationId} and c."mcpRevision"=${row.revision}
          and c.metadata is ${row.metadata} and coalesce(c."dpopBoundAccessTokens",0)=${row.dpop}
          and exists(select 1 from "oauthClientResource" r where r."clientId"=c."clientId" and r."resourceId"=${MCP_AUDIENCE})
          and g.ceiling is ${row.ceiling ?? null} and g."expiresAt">=${deadline}
          and f.receipt=${initialReceipt} and f.boundary=${initialBoundary} and f.tickets=${initialTickets} and f."at"=${initialAt}
          and unixepoch()<${deadline} and ${at}<${deadline * 1000}
          and ${unchangedMember(org, { role, teams }, current)}
          and ${sql.join(checks, sql` and `)}
          ${mask ? sql`and not exists (select 1 from "mcpOAuthTicketUse" h
            where h."consentId"=a.id and ((1 << h.slot) & ${mask})<>0)` : sql``}
      )
      insert into "mcpReserveOAuthTicket" (id,"at","organizationId","userId","consentId",target,
        "traceId",detail,slot,deadline)
        select json_extract(r.value,'$.id'),${at},${org.id},${userId},a.id,json_extract(r.value,'$.app'),
          ${currentTrace()?.traceId ?? null},json_extract(r.value,'$.detail'),json_extract(r.value,'$.slot'),
          cast(${deadline} as integer)
        from available a cross join json_each(${JSON.stringify(reads)}) r
        where not exists (select 1 from "mcpOAuthTicketUse" h
          where h."consentId"=a.id and h.slot=json_extract(r.value,'$.slot'))
        order by r.key
      returning id,slot`.execute(db);
    return accepted(rows);
  };
}
