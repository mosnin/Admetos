// @ts-ignore: Workers expose this through nodejs_compat, as in queries.ts.
import { AsyncLocalStorage as NodeAsyncLocalStorage } from "node:async_hooks";
import type { DBAdapter } from "better-auth";
import { APIError } from "better-auth/api";
import { constantTimeEqual, generateRandomString, makeSignature } from "better-auth/crypto";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { sql } from "kysely";
import { MCP_AUDIENCE, MCP_CLIENT_SCOPES, McpClientRules, mcpClientAllowed, isMcpReadScope, mcpGrantKind, type Scope } from "@admetos/contracts";
import { createLogger } from "@admetos/sdk/trace";
import type { Sql } from "./limits.js";
import { insertReadConsent, type ConsentReadApproval } from "./mcp-consent-reads.js";
import { clientFields, readRegistrationMatches, registration, type ClientRecord } from "./mcp-registration.js";
import { consentScopes } from "./mcp.js";

interface ReviewIdentity {
  userId: string;
  sessionId: string;
  orgId: string;
}
interface ReviewState extends ReviewIdentity {
  decision?: { review: McpConsent; approved: Scope[]; reads?: ConsentReadApproval; useCurrent?: boolean };
}
interface ReviewContext {
  run<R>(store: ReviewState, callback: () => R): R;
  getStore(): ReviewState | undefined;
}

// Bind the provider's own workspace resolution to the review. Checking
// just the form would leave a gap if another tab changed the active org
// after that check but before the provider processed the request.
const reviewContext: ReviewContext = new NodeAsyncLocalStorage();
export function withConsentReview<R>(review: ReviewState, callback: () => R): R {
  return reviewContext.run(review, callback);
}
export function sameConsentWorkspace(userId: string, sessionId: string, orgId: string) {
  const expected = reviewContext.getStore();
  return !expected || (expected.userId === userId && expected.sessionId === sessionId && expected.orgId === orgId);
}

type ConsentRecord = ClientRecord & {
  name: string | null;
  slug: string;
  workspace: string;
  workspaceRevision: number;
  ticketPolicy: string | null;
  consentId: string | null;
  consentRevision: number | null;
  prior: string | null;
  selected: number;
  readMode: number | null;
  ticketed: 0 | 1 | 2; // none, independent, required together
  firstEnd: number | null;
  changedRegistration: number;
};
const single = (params: URLSearchParams, key: string) => params.getAll(key).length === 1 ? params.get(key)! : "";

/** Only a signed, single-resource public MCP request may reach this
 * screen. The provider independently verifies it at the consent endpoint. */
export async function mcpConsent(
  store: Sql, identity: ReviewIdentity, oauthQuery: string, secret: string,
) {
  if (oauthQuery.length > 32_768 || !await verifyOAuthQueryParams(oauthQuery, secret)) return;
  const query = new URLSearchParams(oauthQuery);
  const clientId = single(query, "client_id");
  const redirect = single(query, "redirect_uri");
  const raw = single(query, "scope");
  if (!clientId || single(query, "resource") !== MCP_AUDIENCE || !raw ||
      !URL.canParse(redirect) || single(query, "code_challenge_method") !== "S256") return;
  const asked = [...new Set(raw.split(" ").filter(Boolean))];
  const scopes = MCP_CLIENT_SCOPES.filter(scope => asked.includes(scope));
  if (!scopes.length || scopes.length !== asked.length) return;

  // Neither a client secret nor a refresh token belongs on this path.
  const { rows } = await sql<ConsentRecord>`
    select ${clientFields}, c.name, o.slug, o.name as workspace, a.id as "consentId",
      coalesce(policy.revision,0) as "workspaceRevision",
      case when json_type(policy.boundary,'$.clients.requireOAuthTickets') is 'true'
        then json_extract(policy.boundary,'$.clients') end as "ticketPolicy",
      a."mcpRevision" as "consentRevision", a.scopes as prior,
      a."mcpReadMode" as "readMode",
      coalesce((select case when json_type(f.tickets,'$.inputs.issueTogether') is 'true' then 2 else 1 end
        from "mcpReadApproval" f where f."consentId"=a.id and f.tickets is not null),0) as ticketed,
      case when a."mcpReadMode"=1 then (select json_extract(f.boundary,'$.expiresAt')
        from "mcpReadApproval" f where f."consentId"=a.id) end as "firstEnd",
      case when a."mcpReadMode"=1 and not exists(select 1 from "mcpReadApproval" f
        where ${readRegistrationMatches}) then 1 else 0 end as "changedRegistration",
      coalesce((select b.revision from "mcpBoundary" b where b."organizationId"=m."organizationId"
        and b.selector=json_array('client',m."userId",c."clientId")),0) as selected
    from "oauthClient" c
    join "oauthClientResource" r on r."clientId" = c."clientId" and r."resourceId" = ${MCP_AUDIENCE}
    join member m on m."organizationId" = ${identity.orgId} and m."userId" = ${identity.userId}
    join organization o on o.id = m."organizationId"
    join "user" u on u.id = m."userId" and u."emailVerified" = 1
    left join "mcpBoundary" policy on policy."organizationId"=m."organizationId" and policy.selector='["workspace"]'
    left join "oauthConsent" a on a."clientId" = c."clientId" and a."userId" = m."userId" and a."referenceId" = m."organizationId"
    where c."clientId" = ${clientId} limit 2`.execute(store);
  const row = rows[0];
  if (rows.length !== 1 || !row || !row.publicClient || !row.slug) return;
  const registrationInfo = await registration(row);
  if (!registrationInfo || (row.consentId && !Number.isSafeInteger(row.consentRevision))) return;
  if (row.ticketed && row.readMode !== 1) return;
  if (row.readMode === 1 && (!row.firstEnd || !Number.isSafeInteger(row.firstEnd) || (!row.ticketed && row.selected < 1))) return;
  // Under mandatory tasks, show how to enroll an unreviewed client.
  // Only the credential requirement is deferred until the user creates
  // a task. The live grant rechecks the entire rule on every request.
  const policy = row.ticketPolicy && McpClientRules.safeParse(JSON.parse(row.ticketPolicy)).data;
  if (row.ticketPolicy && !policy) return;
  const registrationNeeds = policy && !mcpClientAllowed({ ...policy, requireOAuthTickets: undefined }, {
    kind: "oauth", registration: registrationInfo.pin, dpop: registrationInfo.dpop,
  }) ? policy.requireDpop && !registrationInfo.dpop ? "proof" : "review" : undefined;
  const previous = consentScopes(row.prior).sort();
  const url = new URL(redirect);
  const returnsTo = url.host || url.protocol;
  const stamp = await makeSignature(JSON.stringify([
    "admetos.mcp.consent/v1", identity.userId, identity.sessionId, identity.orgId,
    row.slug, row.workspace, oauthQuery, registrationInfo.pin, row.name, row.consentId, row.consentRevision, previous,
    row.readMode, row.firstEnd, row.selected, row.changedRegistration, row.ticketed, row.workspaceRevision, !!policy, registrationNeeds,
  ]), secret);
  return {
    identity, oauthQuery, stamp, scopes, clientId, registrationId: registrationInfo.pin.id, pin: registrationInfo.pin,
    workspaceRevision: row.workspaceRevision, requiresTickets: !!policy, registrationNeeds,
    canChooseReads: !policy && row.consentId === null && row.selected === 0 && scopes.some(isMcpReadScope),
    canChooseTickets: !registrationNeeds && row.consentId === null && scopes.some(isMcpReadScope),
    ticketed: row.ticketed > 0, issueTogether: row.ticketed === 2,
    readMode: row.readMode, firstEnd: row.firstEnd, selectionRevision: row.selected, changedRegistration: !!row.changedRegistration,
    registrationRevision: registrationInfo.revision, dpop: registrationInfo.dpop, consentId: row.consentId, consentRevision: row.consentRevision,
    clientName: row.name, returnsTo, protocol: url.protocol,
    previous, replacing: row.consentId !== null, workspace: row.workspace, slug: row.slug,
  };
}
export type McpConsent = NonNullable<Awaited<ReturnType<typeof mcpConsent>>>;

/** Sign-in is required if the host asked for OIDC. Everything else,
 * including a refresh grant, is optional. Never pass undefined to the
 * provider on a failed selection, since omission would mean all scopes. */
export function approvedMcpScopes(review: McpConsent, form: URLSearchParams):
  { approved: Scope[]; useCurrent: boolean } | "stale" | "invalid" {
  const stamp = single(form, "mcp_review");
  if (!stamp || !constantTimeEqual(stamp, review.stamp)) return "stale";
  const selected = form.getAll("permission");
  const optional = review.scopes.filter(scope => scope !== "openid" && selected.includes(scope));
  if (optional.length !== selected.length) return "invalid";
  const approved = review.scopes.filter(scope => scope === "openid" || optional.includes(scope));
  if (!approved.length) return "invalid";
  const useCurrent = form.has("useCurrent");
  if (review.requiresTickets && !review.ticketed && (optional.length || useCurrent)) return "invalid";
  if (useCurrent && (review.ticketed || review.readMode !== 1 || single(form, "useCurrent") !== "yes")) return "invalid";
  if (review.ticketed && (review.firstEnd! <= Math.floor(Date.now() / 1000) ||
      optional.some(s => !review.previous.includes(s)))) return "invalid";
  if (review.readMode === 1 && !useCurrent &&
      (review.changedRegistration || optional.some(s => s !== "offline_access" && !review.previous.includes(s)))) return "invalid";
  return { approved, useCurrent };
}

/** A code can outlive a consent edit. Check the selected scopes again
 * before signing. This also covers a refresh already being processed
 * when the grant changed. No narrowing can silently turn into omission. */
export async function mcpConsentGrant(
  store: Sql, user: string, org: string, client: string, scopes: readonly string[], refreshing: boolean, hash: string,
): Promise<{ mcpGrant?: string } | undefined> {
  const code = refreshing
    ? sql`(select f."authorizationCodeId" from "oauthRefreshToken" f where f.token=${hash}
        and f."userId"=a."userId" and f."clientId"=a."clientId" and f."referenceId"=a."referenceId")`
    : sql`${hash}`;
  const { rows } = await sql<{ scopes: string; legacy: number; grantId: string | null; readMode: number }>`
    select a.scopes, a."mcpBound"=0 as legacy, a."mcpReadMode" as "readMode", g.id as "grantId" from "oauthConsent" a
    join "oauthClient" c on c."clientId" = a."clientId" and c."tokenEndpointAuthMethod" = 'none'
      and c."softwareId" is null and coalesce(c."skipConsent",0) = 0 and coalesce(c.disabled,0) = 0
    join "oauthClientResource" r on r."clientId" = a."clientId" and r."resourceId" = ${MCP_AUDIENCE}
    left join "mcpOAuthGrant" g on g."codeHash" = ${code} and g."consentId"=a.id and g.ceiling is null
      and g."expiresAt">cast(strftime('%s','now') as integer)
    where a."referenceId" = ${org} and a."userId" = ${user} and a."clientId" = ${client}
      and case when substr(g.id,1,3) in ('r1_','r2_') then exists(select 1 from "mcpReadApproval" f where ${readRegistrationMatches}
        and case when substr(g.id,1,3)='r1_' then f.tickets is null else
          a."mcpReadMode"=1 and f.tickets is not null and substr(g.id,37)=json_extract(f.tickets,'$.inputs.nonce')
          and json_extract(f.boundary,'$.expiresAt')>unixepoch() end)
        else 1 end limit 2`.execute(store);
  const row = rows[0];
  if (rows.length !== 1 || !row || !scopes.length) return;
  const saved = new Set(consentScopes(row.scopes));
  if ((refreshing && !saved.has("offline_access")) || !scopes.every(s => saved.has(s))) return;
  if (row.grantId) {
    const kind = mcpGrantKind(row.grantId);
    if (!kind || (kind === "ordinary" ? row.readMode === 1 : !row.readMode)) return;
  }
  return row.grantId ? { mcpGrant: row.grantId } : row.legacy && row.readMode === 0 ? {} : undefined;
}

/** The provider validates the OAuth request and chooses insert or update.
 * Its default consent write is unconditional. Restrict those two adapter
 * methods for this request only. The write, revision increment, mandatory
 * audit and refresh revocation are one D1 statement including triggers. */
export function reviewedConsentAdapter(db: Sql, adapter: DBAdapter): DBAdapter | undefined {
  const decision = reviewContext.getStore()?.decision;
  if (!decision) return;
  const { review, approved, reads, useCurrent } = decision;
  const { identity: { userId, sessionId, orgId }, clientId, consentId } = review;
  const stale = () => new APIError("BAD_REQUEST", {
    error: "invalid_request", error_description: "This consent page has changed. Start again from the client.",
  });

  const live = sql`exists (
    select 1 from "oauthClient" c
    join "oauthClientResource" r on r."clientId"=c."clientId" and r."resourceId"=${MCP_AUDIENCE}
    join "session" s on s.id=${sessionId} and s."userId"=${userId}
      and (case when typeof(s."expiresAt")='integer' then s."expiresAt" else unixepoch(s."expiresAt")*1000 end)
          > unixepoch()*1000 + cast(substr(strftime('%f','now'),4) as integer)
    join "user" u on u.id=s."userId" and u."emailVerified"=1
    join member m on m."userId"=u.id and m."organizationId"=${orgId}
    join organization o on o.id=m."organizationId"
    where c.id=${review.registrationId} and c."clientId"=${clientId} and c.name is ${review.clientName}
      and coalesce(c."dpopBoundAccessTokens",0)=${review.dpop ? 1 : 0}
      and c."mcpRevision"=${review.registrationRevision} and c."tokenEndpointAuthMethod"='none'
      and c."softwareId" is null and coalesce(c."skipConsent",0)=0 and coalesce(c.disabled,0)=0
      and o.slug=${review.slug} and o.name=${review.workspace}
      and coalesce((select revision from "mcpBoundary" where "organizationId"=o.id and selector='["workspace"]'),0)
        =${review.workspaceRevision}
      and (s."activeOrganizationId"=o.id or not exists (
        select 1 from member n where n."userId"=s."userId" and n."organizationId"<>o.id
      ))
  )`;
  const same = sql`"clientId"=${clientId} and "userId"=${userId} and "referenceId"=${orgId}`;
  async function store<T>(data: Record<string, unknown>): Promise<T> {
    if (!Array.isArray(data.scopes) || JSON.stringify(data.scopes) !== JSON.stringify(approved) ||
        !Array.isArray(data.resources) || data.resources.length !== 1 || data.resources[0] !== MCP_AUDIENCE ||
        !(data.updatedAt instanceof Date)) throw stale();
    const resources = JSON.stringify(data.resources);
    const scopes = JSON.stringify(approved);
    const claims = data.requestedUserInfoClaims == null ? null : JSON.stringify(data.requestedUserInfoClaims);
    const now = data.updatedAt.toISOString();
    const id = consentId ?? reads?.consentId ?? generateRandomString(32, "a-z", "A-Z", "0-9");
    if (reads) {
      if (consentId !== null || !(reads.tickets ? review.canChooseTickets : review.canChooseReads) ||
          reads.approved.join(" ") !== approved.join(" ") ||
          !await insertReadConsent(db, { id, live, scopes, resources, claims, now }, review, reads).catch(() => {
            // A storage error may contain SQL parameters. Never pass it
            // through to provider logs or retry an uncertain commit.
            createLogger("accounts").warn("mcp_consent.read_write_failed");
            return false;
          })) throw stale();
      return { ...data, id, userId, clientId, referenceId: orgId } as T;
    }
    // Registration-only enrollment still lets an operator approve a new client.
    if (review.requiresTickets && !review.ticketed &&
        (useCurrent || approved.length !== 1 || approved[0] !== "openid")) throw stale();
    if (useCurrent && (review.ticketed || consentId === null || review.readMode !== 1)) throw stale();
    const lock = review.readMode === 1 ? sql`and coalesce((select revision from "mcpBoundary"
      where "organizationId"=${orgId} and selector=json_array('client',${userId},${clientId})),0)=${review.selectionRevision}
      and exists(select 1 from "mcpReadApproval" f where f."consentId"=${consentId}
        and (f.tickets is not null)=${Number(review.ticketed)}
        and (f.tickets is null or json_extract(f.boundary,'$.expiresAt')>unixepoch()))` : sql``;
    const statement = consentId === null
      ? sql`insert into "oauthConsent"
          (id,"clientId","userId","referenceId",resources,scopes,"requestedUserInfoClaims","createdAt","updatedAt")
          select ${id},${clientId},${userId},${orgId},${resources},${scopes},${claims},${now},${now}
          where ${live} and not exists (select 1 from "oauthConsent" where ${same}) returning id`
      : sql`update "oauthConsent" set resources=${resources}, scopes=${scopes},
          "requestedUserInfoClaims"=${claims}, "updatedAt"=${now}
          ${useCurrent ? sql`, "mcpReadMode"=2` : sql``}
          where id=${id} and "mcpRevision"=${review.consentRevision} and "mcpReadMode"=${review.readMode}
            and ${same} and ${live} ${lock} returning id`;
    const applied = await statement.execute(db).catch(() => {
      createLogger("accounts").warn("mcp_consent.write_failed");
      throw stale();
    });
    if (applied.rows.length !== 1) throw stale();
    return { ...data, id, userId, clientId, referenceId: orgId } as T;
  }
  return {
    ...adapter,
    create: async (input) => {
      if (input.model !== "oauthConsent") return adapter.create(input);
      if (consentId !== null || input.data.clientId !== clientId || input.data.userId !== userId ||
          input.data.referenceId !== orgId) throw stale();
      return store(input.data);
    },
    update: async (input) => {
      if (input.model !== "oauthConsent") return adapter.update(input);
      if (!consentId || input.where.length !== 1 || input.where[0]?.field !== "id" ||
          input.where[0].value !== consentId) throw stale();
      return store(input.update);
    },
  };
}
