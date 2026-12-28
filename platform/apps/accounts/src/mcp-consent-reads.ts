import { constantTimeEqual, generateRandomString, makeSignature } from "better-auth/crypto";
import { sql, type RawBuilder } from "kysely";
import {
  canonicalJson, formatMcpReadList, isMcpReadScope, MCP_READ_LIST_LIMIT, McpBoundary, mcpGrantKind, type Scope,
} from "@admetos/contracts";
import { currentTrace } from "@admetos/sdk/trace";
import type { Sql } from "./limits.js";
import { inspectLimits, readPrincipalState, receiptMarker } from "./mcp-boundaries.js";
import type { McpConsent } from "./mcp-consent.js";
import { liveMembership, prospectiveMemberQuery } from "./mcp-identity.js";
import { readMenu, requestedReads, reviewReads } from "./mcp-read-review.js";

const REVIEW_MS = 5 * 60_000;
export const OAUTH_READ_MINUTES = [15, 60, 480, 1440, 10080, 43200] as const;

async function firstConnection(db: Sql, review: McpConsent) {
  const { identity: { userId, orgId }, clientId, dpop, pin } = review;
  if (!review.canChooseReads || review.consentId !== null) return;
  const target = { kind: "client" as const, userId, clientId };
  const state = await readPrincipalState(db, prospectiveMemberQuery(userId, orgId), orgId, target);
  const org = state && liveMembership(orgId, state.identity);
  if (!state || !org || org.slug !== review.slug || org.name !== review.workspace) return;
  const { layers, via } = inspectLimits({ kind: "person", userId, org, clientId, registration: pin, dpop }, state.limits);
  if (layers.pop()?.revision !== 0 || via.kind !== "oauth") return;
  const offered = review.scopes.filter(isMcpReadScope);
  if (!offered.length) return;
  return { org, state, target, via, offered, parents: layers.map(l => l.boundary) };
}

const common = ["oauth_query", "mcp_review", "step"];
const validForm = (form: URLSearchParams, fields: string[], count = 0) =>
  form.size === fields.length + count && fields.every(field => form.getAll(field).length === 1);

/** Both the existing provider proof and our review stamp must still be
 * valid. Never infer a read list or refresh choice from the OAuth query. */
export async function consentReads(db: Sql, review: McpConsent, form: URLSearchParams, secret: string) {
  const step = form.get("step");
  const proof = form.get("mcp_review");
  if (!proof || proof.length > 128 || !constantTimeEqual(proof, review.stamp) ||
      form.get("oauth_query") !== review.oauthQuery || !review.canChooseReads) return;
  if (step === "choose") {
    const after = form.get("after");
    if (!validForm(form, after === null ? common : [...common, "after"])) return;
    const actor = await firstConnection(db, review);
    const menu = actor && await readMenu(db, actor, actor.offered, after ?? undefined);
    return menu && { step, menu } as const;
  }
  if (step !== "preview" && step !== "approve") return;
  const confirming = step === "approve";
  const choices = form.getAll("choice");
  const stay = form.has("stay");
  const fields = [...common, "readList", "minutes", ...(stay ? ["stay"] : []),
    ...(confirming ? ["start", "readReview", "confirm"] : [])];
  if (!validForm(form, fields, choices.length) || choices.length > MCP_READ_LIST_LIMIT ||
      (confirming && (choices.length || form.get("confirm") !== "yes")) ||
      (stay && (form.get("stay") !== "yes" || !review.scopes.includes("offline_access")))) return;

  const list = requestedReads(form.get("readList")!, choices);
  const minutes = OAUTH_READ_MINUTES.find(m => String(m) === form.get("minutes"));
  const now = Date.now();
  const start = confirming ? Number(form.get("start")) : now;
  if (!minutes || !list || !Number.isSafeInteger(start) || start > now || now >= start + REVIEW_MS ||
      (confirming && (String(start) !== form.get("start") || form.get("readReview")!.length > 128))) return;
  const queryExpires = Number(new URLSearchParams(review.oauthQuery).get("exp")) * 1000;
  if (!Number.isSafeInteger(queryExpires) || queryExpires <= now) return;
  const actor = await firstConnection(db, review);
  if (!actor) return;
  const checked = await reviewReads(db, actor, actor.offered, list);
  if (!checked) return;
  const { scopes, access, apps } = checked;
  const expiresAt = Math.floor(Math.min(start / 1000 + minutes * 60, access.expiresAt ?? Infinity));
  if (expiresAt * 1000 <= now + 1000) return;
  const boundary = McpBoundary.parse({ ...checked.boundary, expiresAt });
  const approved = review.scopes.filter(s => s === "openid" || (s === "offline_access" && stay) || scopes.includes(s));
  const revisions = actor.state.limits.selections.map(r => [r.target!, r.ruleRevision ?? 0] as const)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const readList = formatMcpReadList(list);
  const stamp = await makeSignature(canonicalJson([
    "admetos.consent-reads/v1", review.stamp, actor.org, approved, boundary, readList, minutes, start, revisions,
  ]), secret);
  if (confirming && !constantTimeEqual(stamp, form.get("readReview")!)) return;
  const choice = { start, minutes, expiresAt, stay, readList, approved, stamp, apps };
  if (step === "preview") return { step, choice } as const;
  return { step, reads: {
    consentId: generateRandomString(32, "a-z", "A-Z", "0-9"),
    approved, boundary, revisions, until: Math.min(queryExpires, start + REVIEW_MS, expiresAt * 1000),
    identity: actor.state.identity, target: actor.target,
  } } as const;
}

export type ConsentReadStep = NonNullable<Awaited<ReturnType<typeof consentReads>>>;
export type ConsentReadApproval = Extract<ConsentReadStep, { step: "approve" }>["reads"];
export type ConsentReadPreview = Extract<ConsentReadStep, { step: "preview" }>["choice"];

/** The provider creates a code after saving consent. A concurrent
 * revocation or reset must never substitute a different grant here. */
export async function matchesReadCode(db: Sql, hash: string, consentId: string) {
  const { rows } = await sql<{ id: string }>`select id from "mcpOAuthGrant"
    where "codeHash"=${hash} and "consentId"=${consentId} and ceiling is null and "expiresAt">unixepoch()`.execute(db);
  return rows.length === 1 && mcpGrantKind(rows[0]!.id) === "firstReads";
}

interface Insert {
  id: string;
  live: RawBuilder<unknown>;
  resources: string;
  scopes: string;
  claims: string | null;
  now: string;
}

/** The provider still owns validation, the code and token lifecycle.
 * Only its first consent insert can be replaced. Check the live identity
 * and every observed revision in the same statement that writes both
 * records. Never fall back to a scope-only write on a failed attempt. */
export async function insertReadConsent(db: Sql, data: Insert, review: McpConsent, reads: ConsentReadApproval) {
  const { userId, orgId } = review.identity;
  const { clientId } = review;
  const { boundary, identity, revisions, target, until } = reads;
  if (target.clientId !== clientId || target.userId !== userId) return false;
  const at = Date.now();
  const receipt = await receiptMarker(orgId, target, 1, at, boundary);
  const { rows } = await sql<{ id: string }>`
    insert into "mcpApproveReads" (id,"clientId","userId",org,resources,scopes,claims,date,at,boundary,trace,receipt,"beforeSeq")
    with principal as materialized (${prospectiveMemberQuery(userId, orgId)})
    select ${data.id},${clientId},${userId},${orgId},${data.resources},${data.scopes},${data.claims},${data.now},
      ${at},${JSON.stringify(boundary)},${currentTrace()?.traceId ?? null},${receipt},coalesce((select max(seq) from "auditLog"),0)
    from principal p
    where ${data.live} and (select count(*) from principal)=1
      and p.role=${identity.role} and p.verified=1 and p.slug=${review.slug} and p."orgName"=${review.workspace}
      and p.version is ${identity.version} and p.teams=${identity.teams}
      and unixepoch()<${Math.floor(until / 1000)}
      and not exists (select 1 from "oauthConsent" where "clientId"=${clientId} and "userId"=${userId} and "referenceId"=${orgId})
      and not exists (
        select 1 from json_each(${JSON.stringify(revisions)}) r
        left join "mcpBoundary" b on b."organizationId"=${orgId} and b.selector=json_extract(r.value,'$[0]')
        where coalesce(b.revision,0) <> json_extract(r.value,'$[1]'))
    returning id`.execute(db);
  return rows.length === 1 && rows[0]!.id === data.id;
}
