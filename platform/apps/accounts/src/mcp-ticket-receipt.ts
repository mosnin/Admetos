import {
  MCP_AUDIENCE, MCP_OAUTH_TICKET_FORMAT, McpOAuthTicketReceipt, mcpDigest, mcpReadInputNames,
  type McpBoundary, type McpOAuthTickets,
} from "@admetos/contracts";
import { sql } from "kysely";
import type { Sql } from "./limits.js";

export type StoredTicketReview = {
  initialAt?: number | null; initialBoundary?: string | null; initialReceipt?: string | null; initialTickets?: string | null;
};

/** Different format and nonce from a saved selection. A public OAuth
 * grant never contains this document, its digest or a per-input hash. */
function document(org: string, user: string, client: string, approvedAt: number, nonce: string, boundary: unknown, tickets: unknown) {
  return McpOAuthTicketReceipt.parse({
    format: MCP_OAUTH_TICKET_FORMAT, organizationId: org, target: ["client", user, client],
    approvedAt, nonce, approval: { boundary, tickets },
  });
}

export async function ticketMarker(
  org: string, user: string, client: string, at: number, boundary: McpBoundary, tickets: McpOAuthTickets,
) {
  const nonce = crypto.randomUUID();
  const digest = await mcpDigest(document(org, user, client, at, nonce, boundary, tickets));
  return JSON.stringify({ revision: 1, nonce, digest });
}

export async function ticketReceipt(org: string, user: string, client: string, row: StoredTicketReview) {
  const invalid = () => Error("Invalid OAuth ticket approval");
  if (!row.initialBoundary || !row.initialAt || !row.initialReceipt || !row.initialTickets) throw invalid();
  const marker = JSON.parse(row.initialReceipt);
  if (marker?.revision !== 1 || typeof marker.nonce !== "string" || typeof marker.digest !== "string") throw invalid();
  const file = document(org, user, client, row.initialAt, marker.nonce, JSON.parse(row.initialBoundary), JSON.parse(row.initialTickets));
  const digest = await mcpDigest(file);
  if (digest !== marker.digest) throw invalid();
  return { file, digest };
}

/** Stored slots are zero based. Owner-facing positions start at one. */
export function consentTicketUsage(limit: number, stored: string | null | undefined) {
  const slots: unknown = stored && JSON.parse(stored);
  if (!Array.isArray(slots) || slots.length > limit || slots.length !== new Set(slots).size ||
      slots.some(n => !Number.isSafeInteger(n) || n < 0 || n >= limit)) throw Error("Invalid OAuth ticket history");
  return { limit, used: slots.length, spent: slots.map(n => Number(n) + 1).sort((a, b) => a - b) };
}

/** Only the owner of this exact, still-connected registration can see
 * the private evidence. No editable selection or OAuth secret is read. */
export async function ownerTicketReview(
  db: Sql, org: string, user: string, client: string, choice: string, digest?: string,
) {
  if (!choice.startsWith("client:")) return;
  const { rows } = await sql<StoredTicketReview & { spent: string }>`
    select f.at as "initialAt", f.receipt as "initialReceipt", f.boundary as "initialBoundary",
      f.tickets as "initialTickets", (select json_group_array(slot) from "mcpOAuthTicketUse" h
        where h."consentId"=a.id) as spent
    from "oauthConsent" a join "mcpReadApproval" f on f."consentId"=a.id
    join "oauthClient" c on c."clientId"=a."clientId" and c.id=f."clientRow"
    join "oauthClientResource" r on r."clientId"=c."clientId" and r."resourceId"=${MCP_AUDIENCE}
    join "user" u on u.id=a."userId" and u."emailVerified"=1
    join member m on m."organizationId"=a."referenceId" and m."userId"=a."userId"
    where a.id=${choice.slice("client:".length)} and a."clientId"=${client} and a."userId"=${user}
      and a."referenceId"=${org} and a."mcpReadMode"=1 and a."mcpBound"=1 and f.tickets is not null
      and coalesce(c.disabled,0)=0 limit 2`.execute(db);
  if (rows.length !== 1) return;
  const row = rows[0]!;
  const result = await ticketReceipt(org, user, client, row);
  if (digest !== undefined && result.digest !== digest) return;
  const { boundary } = result.file.approval;
  const names = mcpReadInputNames(boundary.apps);
  return { file: result.file, status: { digest: result.digest, expiresAt: boundary.expiresAt,
    names, ...(result.file.approval.tickets.inputs.issueTogether && { issueTogether: true as const }),
    usage: consentTicketUsage(names.length, row.spent) } };
}
