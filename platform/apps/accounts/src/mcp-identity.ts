import type { SigningKeyCheck } from "./mcp-public-key.js";
import { sql } from "kysely";
import { generateRandomString } from "better-auth/crypto";
import { currentTrace } from "@admetos/sdk/trace";
import { AGENT_AUTHORITY_APP, AGENT_TOKEN_GRANT, MCP_AUDIENCE, MCP_GATEWAY_APP, OrgClaim, mcpGrantKind, sortedTeamIds } from "@admetos/contracts";
import { INSTALLATION_STATUS } from "./installations.js";
import type { Sql } from "./limits.js";
import { graphSource, grantsGraph, type GraphSource } from "./mcp-graph-source.js";
import { clientFields, readRegistrationMatches, type ClientRecord } from "./mcp-registration.js";
import { mcpGrantTicketNonce } from "@admetos/contracts";
import { ticketReceipt } from "./mcp-ticket-receipt.js";
import { strongestRole } from "./org.js";
import { canManage, firstReadCeiling, readPrincipalState } from "./mcp-boundaries.js";

/** Single-statement reads on the primary Accounts database. Each catalog
 * request, exchange and redemption reads again. Nothing is cached across
 * requests. Never combine the role from one membership version with team
 * claims loaded after that version changed. */
interface MemberRow {
  role: string | null;
  verified: number | null;
  slug: string | null;
  orgName: string | null;
  version: number | null;
  teams: string;
}
const memberFields = sql`m.role, u."emailVerified" as verified, o.slug, o.name as "orgName", v.version,
  (select json_group_array(t."teamId") from "orgTeamMember" t
    where t."organizationId" = m."organizationId" and t."userId" = m."userId") as teams`;
const memberJoins = sql`left join "user" u on u.id = m."userId"
  left join organization o on o.id = m."organizationId"
  left join "membershipVersion" v on v."organizationId" = m."organizationId" and v."userId" = m."userId"`;

export function liveMembership(id: string, row: MemberRow): OrgClaim | undefined {
  if (!row.role || row.verified !== 1) return;
  const teams = sortedTeamIds(JSON.parse(row.teams));
  const parsed = OrgClaim.safeParse({
    id, slug: row.slug, name: row.orgName, role: strongestRole(row.role),
    ...(row.version === null ? {} : { membershipVersion: row.version }),
    ...(teams.length ? { teams } : {}),
  });
  return parsed.success ? parsed.data : undefined;
}

export interface CredentialRow extends MemberRow {
  id: string;
  userId: string;
  organizationId: string;
  membershipVersion: number | null;
  requiresSelection: number;
  readGrantLimit: number | null;
  grantAvailable: number;
  readGrantsUsed?: number;
  readGrantMask?: number | null;
  perToolKey: number;
  fixedKey: number;
  inputReview: string | null;
  scopes: string;
  expiresAt: number;
  revokedAt: number | null;
}
type Lookup = { hash: string; ordinary?: boolean } | { keyId: string; userId: string; orgId: string };

function credentialQuery(lookup: Lookup, usage = false) {
  // Only key redemption needs the private fingerprint table. For a live
  // exchange readPrincipalState already selects the immutable boundary.
  // The ordinary path is guarded in SQL, including on cache collisions.
  // Keep the boundary table out of that conditional write entirely.
  const reviewed = "hash" in lookup && !lookup.ordinary ? sql`case when k."fixedReadDigest" is not null then (
    select json_extract(b.boundary,'$.fixedReadInputs') from "mcpBoundary" b
    where b."organizationId"=k."organizationId" and b.selector=json_array('key',k."userId",k.id)
      and b."keyId"=k.id and b.revision=1 and json_extract(b.receipt,'$.digest')=k."fixedReadDigest"
  ) end` : sql`null`;
  const where = "hash" in lookup
    ? sql`k."keyHash" = ${lookup.hash}${lookup.ordinary ? sql` and k."fixedReadDigest" is null` : sql``}`
    : sql`k.id = ${lookup.keyId} and k."userId" = ${lookup.userId} and k."organizationId" = ${lookup.orgId}`;
  return sql<CredentialRow>`
    select k.id, k."userId", k."organizationId", k."membershipVersion", k.scopes, k."requiresSelection", k."readGrantLimit",
      (k."readGrantLimit" is null or k."readGrantsUsed"<k."readGrantLimit") as "grantAvailable",
      (k."readGrantMask" is not null) as "perToolKey",
      ${usage ? sql`k."readGrantsUsed", k."readGrantMask",` : sql``}
      (k."fixedReadDigest" is not null) as "fixedKey", ${reviewed} as "inputReview",
      k."expiresAt", k."revokedAt", ${memberFields}
    from "mcpAccessKey" k
    left join member m on m."userId" = k."userId" and m."organizationId" = k."organizationId"
    ${memberJoins}
    where ${where} limit 2`;
}

export async function credentialState(store: Sql, lookup: { hash: string }) {
  const { rows } = await credentialQuery(lookup).execute(store);
  // A key and its membership must each identify a single row.
  return rows.length === 1 ? rows[0] : undefined;
}

export function keyPrincipalState(store: Sql, keyId: string, userId: string, orgId: string, apps?: readonly string[], signingKey?: SigningKeyCheck, usage: boolean | "plan" = false) {
  return readPrincipalState(store, credentialQuery({ keyId, userId, orgId }, !!usage), orgId, { kind: "key", keyId, userId }, apps,
    signingKey, usage === "plan" ? "ticket-plan" : undefined);
}

export function prospectiveMemberQuery(userId: string, orgId: string) {
  return sql<MemberRow>`select ${memberFields}
    from member m ${memberJoins}
    where m."userId" = ${userId} and m."organizationId" = ${orgId} limit 2`;
}

/** A prospective key has no credential yet. Resolve its verified owner,
 * role, teams and limits together, including the expected empty key slot. */
export function prospectiveKeyState(store: Sql, keyId: string, userId: string, orgId: string) {
  return readPrincipalState(store, prospectiveMemberQuery(userId, orgId), orgId, { kind: "key", keyId, userId });
}

/** Commit only a use of the key and membership we just verified. If the
 * state changed after the read, no success row or token may be produced.
 * Migration 0024 maintains lastUsedAt from this same insert. A failure in
 * either write aborts both. The digest is only a bound comparison operand. */
export async function appendKeyUse(db: Sql, row: CredentialRow, digest: string, ip: string | null, at: number) {
  const id = `aud_${generateRandomString(24, "a-z", "A-Z", "0-9")}`;
  const { rows } = await sql<{ seq: number }>`
    insert into "auditLog" ("id","at","organizationId","userId","actorType","actorId","action","target","outcome","ip","traceId","detail")
    with principal as materialized (${credentialQuery({ hash: digest, ordinary: row.fixedKey === 0 })})
    select ${id}, ${at}, p."organizationId", p."userId", 'user', p."userId", 'mcp_key.used', p.id, 'success',
      ${ip}, ${currentTrace()?.traceId ?? null}, ${JSON.stringify({ via: MCP_GATEWAY_APP })}
    from principal p
    where (select count(*) from principal) = 1
      and p.id = ${row.id} and p."userId" = ${row.userId} and p."organizationId" = ${row.organizationId}
      and p."revokedAt" is null and p."expiresAt" = ${row.expiresAt} and p."expiresAt" > ${at}
      and p."readGrantLimit" is ${row.readGrantLimit} and p."grantAvailable" = 1
      and p."perToolKey" is ${row.perToolKey}
      and p."fixedKey" = ${row.fixedKey} and p."inputReview" is ${row.inputReview}
      and p.scopes = ${row.scopes} and p."requiresSelection" = ${row.requiresSelection}
      and p."membershipVersion" is ${row.membershipVersion} and p."membershipVersion" is p.version
      and p.verified = 1 and p.role = ${row.role} and p.slug = ${row.slug}
      and p."orgName" = ${row.orgName} and p.teams = ${row.teams}
    returning seq`.execute(db);
  if (rows.length > 1) throw Error("Unexpected access key audit result");
  return rows.length === 1;
}

export interface ConsentRow extends MemberRow, ClientRecord {
  metadata: string | null;
  audience: string | null;
  scopes: string | null;
  bound: number | null;
  grantId?: string | null;
  ceiling?: string | null;
  readMode: number | null;
  initialAt?: number | null;
  initialBoundary?: string | null;
  initialReceipt?: string | null;
  initialTickets?: string | null;
  consentId?: string | null;
  consentRevision?: number | null;
  usedSlots?: string | null;
  sessionEnd?: string | null;
  refreshEnd?: string | null;
}
export async function consentState(
  store: Sql, org: string, user: string, client: string, apps?: readonly string[], sid?: string, grantId?: string, signingKey?: SigningKeyCheck, budget: boolean | "plan" = false,
) {
  // Specialists have no ordinary consent. Match the live session and
  // longest still-unrevoked gateway refresh grant for that same connection.
  // Better Auth stores UTC ISO instants in SQLite, so MAX is chronological.
  // Include neither a refresh token nor a session credential in the result.
  const dock = sid ? sql`,
    (select s."expiresAt" from session s where s.id = ${sid} and s."userId" = m."userId") as "sessionEnd",
    (select max(f."expiresAt") from "oauthRefreshToken" f
       where f."sessionId" = ${sid} and f."userId" = m."userId" and f."clientId" = c."clientId"
         and f."referenceId" = m."organizationId" and f.revoked is null
         and exists (select 1 from json_each(case when json_valid(f.resources) then f.resources else '[]' end) j
           where typeof(j.key) = 'integer' and j.type = 'text' and j.atom = ${MCP_AUDIENCE})) as "refreshEnd"` : sql``;
  // Only the bearer path looks up an authorization. The management
  // screen and specialists do not present an OAuth grant id.
  const authorization = grantId ? sql`, g.id as "grantId", g.ceiling` : sql``;
  const lineage = grantId ? sql`left join "mcpOAuthGrant" g on g.id=${grantId} and g."consentId"=a.id
    and g."expiresAt">cast(strftime('%s','now') as integer)` : sql``;
  // An ordinary token still needs the mode to refuse a missing pin. It
  // never needs a second join or the full review. The management page
  // presents the maximum for a *new* sign-in under the current mode.
  const kind = grantId ? mcpGrantKind(grantId) : undefined;
  const pinned = kind === "firstReads" || kind === "tickets";
  const withApproval = pinned || (!grantId && !sid);
  const usage = ((!grantId && !sid) || (budget && kind === "tickets")) ? sql`,case when f.tickets is not null then (
    select json_group_array(slot) from "mcpOAuthTicketUse" h where h."consentId"=a.id) end as "usedSlots"` : sql``;
  const record = withApproval ? sql`, f."at" as "initialAt", f.boundary as "initialBoundary",
    f.receipt as "initialReceipt", f.tickets as "initialTickets", a.id as "consentId",
    a."mcpRevision" as "consentRevision" ${usage}` : sql``;
  const approval = withApproval ? sql`left join "mcpReadApproval" f on ${readRegistrationMatches}
    ${pinned ? sql`and g.id is not null` : sql`and a."mcpReadMode"=1`}` : sql``;
  // Collapsing identical records is safe. Conflicting rows never combine
  // their scopes and the order in which SQLite finds them cannot matter.
  const query = sql<ConsentRow>`
    select distinct ${memberFields}, ${clientFields}, c.metadata, r."resourceId" as audience,
      a.scopes, a."mcpBound" as bound, a."mcpReadMode" as "readMode" ${authorization} ${record} ${dock}
    from member m ${memberJoins}
    left join "oauthClient" c on c."clientId" = ${client} and coalesce(c.disabled,0) = 0
    left join "oauthClientResource" r on r."clientId" = c."clientId" and r."resourceId" = ${MCP_AUDIENCE}
    left join "oauthConsent" a on a."referenceId" = m."organizationId" and a."userId" = m."userId" and a."clientId" = c."clientId"
    ${lineage} ${approval}
    where m."userId" = ${user} and m."organizationId" = ${org} limit 2`;
  const state = await readPrincipalState(store, query, org,
    { kind: "client", userId: user, clientId: client, compareFirst: withApproval }, apps, signingKey,
    budget === "plan" ? "ticket-plan" : undefined);
  if (!state) return;
  const { identity } = state;
  if (pinned || identity.readMode === 1) {
    if (!withApproval || !identity.readMode || (grantId && identity.grantId !== grantId)) return;
    try {
      if (identity.initialTickets != null) {
        if (identity.readMode !== 1 || (grantId && kind !== "tickets")) return;
        const { file } = await ticketReceipt(org, user, client, identity);
        if (grantId && mcpGrantTicketNonce(grantId) !== file.approval.tickets.inputs.nonce) return;
        state.limits.firstReads = file.approval.boundary;
        state.limits.oauthApproval = file.approval;
      } else {
        if (kind === "tickets") return;
        state.limits.firstReads = await firstReadCeiling(org, user, client, identity);
      }
    } catch { return; }
  }
  return state;
}

/** The confidential Govern web registration must stay eligible for this
 * grant for the entire run. Join it in the same statement as the principal. */
export function agentReadClient(clientId: string) {
  return sql`join "oauthClient" gov on gov."clientId" = ${clientId}
    and gov."softwareId" = ${AGENT_AUTHORITY_APP} and gov."applicationType" = 'web'
    and coalesce(gov.disabled, 0) = 0 and gov."tokenEndpointAuthMethod" = 'client_secret_basic'
    and length(gov."clientSecret") > 0
    and json_extract(gov.metadata, '$.admetos.appId') = ${AGENT_AUTHORITY_APP}
    and json_type(gov.metadata, '$.admetos.firstParty') = 'true'
    and exists (select 1 from json_each(gov."grantTypes") where value = ${AGENT_TOKEN_GRANT})`;
}

export async function agentState(store: Sql, org: string, agent: string, request: {
  apps?: readonly string[]; graph?: boolean; signingKey?: SigningKeyCheck; readClient?: string; ticketPlan?: true; usage?: { ref: string; exp: number };
} | { viewer: string }) {
  // Only an agent's authenticated exchange may preload a product. A human
  // review must prove current administrator membership in the same read.
  const review = "viewer" in request;
  const run = !review && request.readClient !== undefined;
  const guard = review ? sql`and ${canManage(org, request.viewer, true)}` : sql``;
  const graph = review || request.graph;
  // The winning statement must include the source, principal, Govern
  // installation, administrator check (for reviews) and every boundary.
  // Only malformed candidates that passed the SQL prefilter require a
  // fresh statement. Never carry a positive decision across snapshots.
  let after: string | undefined;
  for (let attempt = 0; attempt < 8; attempt++) {
    const usage = !review && run && request.usage;
    const counter = usage ? sql`, coalesce((select case when u."expiresAt"=${usage.exp} then u.spent else -1 end
      from "mcpAgentReadUse" u where u."runRef"=${usage.ref}),0) as "spent"` : sql``;
    const query = sql<GraphSource & { spent?: number; status: string; name: string; slug: string; orgName: string; scopes: string | null }>`
      select p.status, p.name, o.slug, o.name as "orgName", i.scopes ${counter} ${graph ? sql`, g.*` : sql``}
      from "agentPrincipal" p
      join organization o on o.id = p."organizationId"
      ${run ? agentReadClient(request.readClient!) : sql``}
      left join "appInstallation" i on i."organizationId" = p."organizationId"
        and i."appId" = ${AGENT_AUTHORITY_APP} and i.status = ${INSTALLATION_STATUS.active}
      ${graph ? graphSource(org, after) : sql``}
      where p."organizationId" = ${org} and p."agentId" = ${agent} ${guard}
        ${run ? sql`and p."appId" = ${AGENT_AUTHORITY_APP}` : sql``} limit 2`;
    const state = await readPrincipalState(store, query, org, { kind: "agent", agentId: agent }, review ? undefined : request.apps,
      review ? undefined : request.signingKey, !review && request.ticketPlan ? "ticket-plan" : undefined);
    if (!state) return;
    const { status, name, slug, orgName, scopes, graphApp } = state.identity;
    const graphScope = !!graph && grantsGraph(state.identity);
    if (!graph || !graphApp || graphScope || attempt === 7) {
      return { identity: { status, name, slug, orgName, scopes, ...(usage && { spent: state.identity.spent }) }, limits: state.limits, graphScope };
    }
    after = graphApp;
  }
}
