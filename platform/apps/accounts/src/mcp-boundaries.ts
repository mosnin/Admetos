import type { SigningKeyCheck } from "./mcp-public-key.js";
import { sql, type RawBuilder } from "kysely";
import { AGENT_LAYER_APP, MAX_TEAMS_PER_MEMBER, MCP_AUDIENCE, MCP_INHERIT, MCP_SELECTION_FORMAT, McpBoundary, McpClientRules, mcpBoundaryApplies, mcpBoundaryBytes, canonicalJson, mcpAccess, mcpAgentReadIndex, mcpAgentRule, type McpAgentReadGrant, mcpDigest, mcpFixedReadBoundary, type McpAccess, type McpConnection } from "@admetos/contracts";
import { currentTrace } from "@admetos/sdk/trace";
import { AGENT_STATUS } from "./agent-authority.js";
import type { Sql } from "./limits.js";
import { productSlots, type ProductSlot } from "./mcp-product-slots.js";
import { registration, type ClientRecord } from "./mcp-registration.js";
import type { Subject } from "./mcp.js";
import type { McpOAuthTicketApproval } from "@admetos/contracts";
import { consentTicketUsage, ticketReceipt } from "./mcp-ticket-receipt.js";

/** Keep the same live membership predicate for writes and cross-member counts.
 * The caller's id and role come from Accounts, never from an editor field. */
export function canManage(org: string, actor: string, admin: boolean) {
  return sql`exists (
    select 1 from "member" where "organizationId" = ${org} and "userId" = ${actor}
      and (${admin ? 1 : 0} = 0 or instr(',' || replace("role",' ','') || ',', ',admin,') > 0
        or instr(',' || replace("role",' ','') || ',', ',owner,') > 0)
  )`;
}

/** The selector is never accepted from an MCP request. OAuth client ids
 * can be URLs, so a tuple with unambiguous encoding is important. */
export type BoundaryTarget =
  | { kind: "workspace" }
  | { kind: "team"; teamId: string }
  | { kind: "agent"; agentId: string }
  | { kind: "person"; userId: string }
  | { kind: "client"; userId: string; clientId: string }
  | { kind: "key"; userId: string; keyId: string };

function selector(t: BoundaryTarget): string {
  switch (t.kind) {
    case "workspace": return JSON.stringify([t.kind]);
    case "person": return JSON.stringify([t.kind, t.userId]);
    case "team": return JSON.stringify([t.kind, t.teamId]);
    case "agent": return JSON.stringify([t.kind, t.agentId]);
    case "client": return JSON.stringify([t.kind, t.userId, t.clientId]);
    case "key": return JSON.stringify([t.kind, t.userId, t.keyId]);
  }
}

export function teamTargets(teams: readonly string[] = []): BoundaryTarget[] {
  return teams.map(teamId => ({ kind: "team", teamId }));
}

/** Fields needed to locate and intersect settings. An Accounts owner
 * review is never a token, subject for exchange or grant of authority. */
export type LimitIdentity =
  | Pick<Extract<Subject, { kind: "person" }>, "kind" | "userId" | "org" | "clientId" |
    "keyId" | "keyRequiresSelection" | "specialist" | "registration" | "dpop">
  | { kind: "agent"; agentId: string; org: { id: string }; reads?: McpAgentReadGrant };

export function targetsFor(subject: LimitIdentity): BoundaryTarget[] {
  const workspace: BoundaryTarget = { kind: "workspace" };
  if (subject.kind === "agent") return [workspace, { kind: "agent", agentId: subject.agentId }];
  const userId = subject.userId;
  return [workspace, ...teamTargets(subject.org.teams), { kind: "person", userId }, subject.keyId
    ? { kind: "key", userId, keyId: subject.keyId }
    : { kind: "client", userId, clientId: subject.clientId }];
}

type Row = { selector: string; revision: number; boundary: string; digest?: string | null };
export interface SavedBoundary { revision: number; boundary: McpBoundary; digest?: string }

interface SafetyViewer { choice: string; sessionId: string }
interface SafetyChange extends SafetyViewer {
  clientCheck?: RawBuilder<unknown>;
  inputEdit?: { app: string; check?: RawBuilder<unknown> };
  control: "safety" | "changeReview" | "changeApproval" | "inputLimits" | "clients" | "agentReads"; until: number; witness: string; source: string | null;
}

// Compare the actor's live session, membership epoch and role again in
// the actual write, including after removal and rejoining. For OAuth
// include both the consent and registration instance and revision.
function safetyWitness(org: string, actor: string, target: BoundaryTarget, view: SafetyViewer) {
  const client = target.kind === "client";
  const specialist = client && view.choice === "specialists:" + target.clientId;
  const registration = client ? sql`join "oauthClient" c on c."clientId" = ${target.clientId} and coalesce(c.disabled,0)=0
    ${specialist ? sql`and c."softwareId" = ${AGENT_LAYER_APP}` : sql`
      join "oauthConsent" a on a.id = ${view.choice.slice("client:".length)} and a."userId" = m."userId"
        and a."clientId" = c."clientId" and a."referenceId" = m."organizationId"
      join "oauthClientResource" r on r."clientId" = c."clientId" and r."resourceId" = ${MCP_AUDIENCE}`}` : sql``;
  const agent = target.kind === "agent" ? sql`join "agentPrincipal" p
      on p."organizationId"=m."organizationId" and p."agentId"=${target.agentId} and p.status=${AGENT_STATUS.active}
    left join "mcpBoundary" aw on aw."organizationId"=m."organizationId" and aw.selector=${selector({ kind: "workspace" })}` : sql``;
  // A rename, change of identity or workspace policy invalidates an
  // agent preview. Include these in the witness rechecked by the write.
  const extra = target.kind === "agent" ? sql`,p.id,p.name,p."appId",p."updatedAt",aw.revision`
    : !client ? sql`` : specialist ? sql`,c.id,c."mcpRevision"` :
    sql`,c.id,c."mcpRevision",a.id,a."mcpRevision"`;
  return sql`(select json_array(m.id,m.role,v.version,o.slug ${extra})
    from "mcpApprovalMember" m join "mcpSafetySession" s on s."userId"=m."userId"
    join "organization" o on o.id = m."organizationId"
    left join "membershipVersion" v on v."userId" = m."userId" and v."organizationId" = m."organizationId"
    ${registration} ${agent}
    where s.id = ${view.sessionId} and m.eligible=1 and m."userId" = ${actor} and m."organizationId" = ${org}
    group by m."organizationId" having count(*) = 1)`;
}

/** Keep the private original bytes only for one compare-and-swap write.
 * They never appear in a form, URL, log or agent response. */
export async function safetyBoundary(db: Sql, orgId: string, actor: string, target: BoundaryTarget, view: SafetyViewer) {
  if ("userId" in target && actor !== target.userId) return;
  const id = selector(target);
  type Current = { workspaceClients?: string | null; witness: string | null; digest: string | null; selector: string | null; revision: number | null; boundary: string | null };
  const agent = target.kind === "agent";
  const { rows } = await sql<Current>`select w.witness,b.selector,b.revision,b.boundary,
      ${agent ? sql`(select json_quote(json_extract(aw.boundary,'$.clients')) from "mcpBoundary" aw
        where aw."organizationId"=${orgId} and aw.selector=${selector({ kind: "workspace" })}) as "workspaceClients",` : sql``}
      case when json_extract(b.receipt,'$.revision') = b.revision then json_extract(b.receipt,'$.digest') end as digest
    from (select ${safetyWitness(orgId, actor, target, view)} as witness) w
    left join "mcpBoundary" b on b."organizationId" = ${orgId} and b.selector = ${id}
    where ${canManage(orgId, actor, isShared(target))} and ${liveTarget(orgId, target, "custom", true)}`.execute(db);
  const row = rows[0];
  if (rows.length !== 1 || !row?.witness) return;
  const { witness, revision, boundary: source } = row;
  const policy = row.workspaceClients && row.workspaceClients !== "null"
    ? McpClientRules.safeParse(JSON.parse(row.workspaceClients)) : undefined;
  const workspaceAgents = !agent ? undefined : policy && !policy.success ? "unknown" as const : mcpAgentRule(policy?.data);
  if (source === null && row.selector === null && revision === null) return { revision: 0, boundary: MCP_INHERIT, witness, source, workspaceAgents };
  if (row.selector !== id || !source || !revision || !Number.isSafeInteger(revision) || revision < 1) return;
  const boundary = McpBoundary.parse(JSON.parse(source));
  if (!mcpBoundaryApplies(target.kind, boundary) || mcpFixedReadBoundary(boundary)) return;
  return { revision, boundary, witness, source, workspaceAgents, ...(row.digest && { digest: row.digest }) };
}

/** A failed read, unknown version or malformed entry aborts authorization.
 * Only the absence of a row has the compatibility default. */
export async function readBoundaries(db: Sql, orgId: string, targets: BoundaryTarget[]): Promise<SavedBoundary[]> {
  if (!targets.length) return [];
  const ids = targets.map(selector);
  const { rows } = await sql<Row>`
    select "selector", "revision", "boundary",
      case when json_extract("receipt",'$.revision') = "revision" then json_extract("receipt",'$.digest') end as digest
    from "mcpBoundary"
    where "organizationId" = ${orgId} and "selector" in (${sql.join(ids)})`.execute(db);
  return decodeSelections(targets, ids, rows);
}

function decodeSelections(targets: BoundaryTarget[], ids: string[], rows: Row[], matched?: SavedBoundary & { selector: string }): SavedBoundary[] {
  // Several teams may have adopted the same selection. Decode identical
  // JSON once per statement. Revisions remain per target and no result
  // survives into another request. All readers treat selections as immutable.
  const parsed = rows.length > 3 ? new Map<string, McpBoundary>() : undefined;
  const found = new Map<string, SavedBoundary>();
  if (matched) found.set(matched.selector, { revision: matched.revision, boundary: matched.boundary });
  for (const row of rows) {
    let boundary = parsed?.get(row.boundary);
    if (!boundary) {
      boundary = McpBoundary.parse(JSON.parse(row.boundary));
      parsed?.set(row.boundary, boundary);
    }
    found.set(row.selector, { revision: row.revision, boundary, ...(row.digest ? { digest: row.digest } : {}) });
  }
  return ids.map((id, index) => {
    const row = found.get(id) ?? { revision: 0, boundary: MCP_INHERIT };
    if (row.boundary.agentReads && targets[index]!.kind !== "agent") throw new Error("Misplaced MCP agent requirement");
    if (row.boundary.clients && targets[index]!.kind !== "workspace") throw new Error("Misplaced MCP client rules");
    if (mcpFixedReadBoundary(row.boundary) && targets[index]!.kind !== "key") {
      throw new Error("Misplaced MCP read limit");
    }
    return row;
  });
}

type Connection = Extract<BoundaryTarget, { kind: "key" | "agent" }> |
  (Extract<BoundaryTarget, { kind: "client" }> & { compareFirst?: boolean });
// The database column holds JSON text. Only the client projection may
// return this integer in place of an exact copy of the original approval.
const SAME_APPROVAL = 1;
type LimitRow = { target: string | null; selector: string | null; ruleRevision: number | null; boundary: string | null | typeof SAME_APPROVAL };
export type LimitSnapshot = {
  org: string; selections: LimitRow[]; products?: ProductSlot[];
  firstReads?: McpBoundary;
  oauthApproval?: McpOAuthTicketApproval;
};

/** Read the current identity and every applicable limit at one SQLite
 * snapshot. The NULL slot carries the identity once. The other slots
 * carry one document each (or an explicit miss). This avoids aggregating
 * up to 3.5 MiB of rules into a single D1 field, and avoids replicating
 * client registration metadata on every row. The supplied identity query
 * must return at most two rows and include live teams for a member. */
export async function readPrincipalState<T extends object>(
  db: Sql, query: RawBuilder<T>, org: string, connection: Connection, apps?: readonly string[], signingKey?: SigningKeyCheck,
  wide?: true | "ticket-plan",
): Promise<{ identity: T; limits: LimitSnapshot } | undefined> {
  const products = productSlots(org, apps, wide === "ticket-plan" || (connection.kind === "agent" && wide === true));
  const targets: BoundaryTarget[] = [{ kind: "workspace" }, connection];
  if (connection.kind !== "agent") targets.push({ kind: "person", userId: connection.userId });
  const teams = connection.kind === "agent" ? sql`` : sql`
    union all select json_array('team', t.value), null from principal, json_each(principal.teams) t
    where t.key < ${MAX_TEAMS_PER_MEMBER + 1}`;
  // D1 counts individual VALUES rows as compound terms when followed
  // by UNION ALL. Expand the fixed selectors and the null identity slot
  // from one bound array so even a person with teams and a batch uses
  // just three SELECT terms. No identifier is interpolated into the SQL.
  const fixed = JSON.stringify([null, ...targets.map(selector)]);
  // The verification hint can save the issuer's separate JWKS read.
  // Only the identity slot gets the public projection. A rotated key
  // needs the full issuer's publication and retention checks instead.
  const witness = signingKey ? sql`, case when w.target is null and w.app is null then
    (select j."publicKey" from jwks j where j.id = ${signingKey.kid}
      and j."expiresAt" is null and j.alg = 'ES256' and j.crv = 'P-256'
      and length(j."publicKey") <= 512) end as "mcpPublicKey"` : sql``;
  const boundary = connection.kind === "client" && connection.compareFirst ? sql`case
    when b.selector = ${selector(connection)} and typeof(b.boundary) = 'text'
      and b.boundary collate binary = (select principal."initialBoundary" from principal)
    then ${SAME_APPROVAL} else b.boundary end as boundary` : sql`b.boundary`;
  const { rows } = await sql<T & LimitRow & ProductSlot & { mcpPublicKey?: string | null }>`
    with principal as materialized (${query}),
    wanted(target, app) as (
      select value, null from json_each(${fixed})
      ${teams}
      ${products.wanted}
    )
    select p.*, w.target, b.selector, b.revision as "ruleRevision", ${boundary},
      w.app as "requestedApp" ${products.fields} ${witness}
    from wanted w
    left join principal p on w.target is null and w.app is null
    left join "mcpBoundary" b on b."organizationId" = ${org} and b.selector = w.target
    ${products.join}
    where (select count(*) from principal) = 1`.execute(db);
  if (!rows.length) return;
  const who = rows.filter(r => r.target === null && r.requestedApp === null);
  if (who.length !== 1 || rows.some(r => r.target !== null && r.requestedApp !== null)) {
    throw new Error("Inconsistent MCP principal");
  }
  if (signingKey) {
    signingKey.check(who[0]!.mcpPublicKey);
    delete who[0]!.mcpPublicKey;
  }
  return { identity: who[0]!, limits: { org, selections: rows.filter(r => r.target !== null),
    ...(apps ? { products: rows.filter(r => r.requestedApp !== null) } : {}),
  } };
}

/** Independently reconstruct all expected selectors from the verified
 * subject. A missing or repeated result slot, malformed stored rule or
 * inconsistent identity is fatal. Only an explicit miss means inherit. */
function snapshotSelections(subject: LimitIdentity, snapshot: LimitSnapshot) {
  const targets = targetsFor(subject);
  const ids = targets.map(selector);
  const expected = new Set(ids);
  const invalid = () => new Error("Inconsistent MCP permission snapshot");
  if (snapshot.org !== subject.org.id || expected.size !== ids.length || snapshot.selections.length !== ids.length) throw invalid();
  const saved: Row[] = [];
  let matched: (SavedBoundary & { selector: string }) | undefined;
  for (const row of snapshot.selections) {
    if (!row.target || !expected.delete(row.target)) throw invalid();
    if (row.selector === null && row.ruleRevision === null && row.boundary === null) continue;
    if (row.selector !== row.target || typeof row.ruleRevision !== "number" || !Number.isSafeInteger(row.ruleRevision) || row.ruleRevision < 1) throw invalid();
    if (row.boundary === SAME_APPROVAL) {
      // Only consentState sets firstReads, after the receipt has verified.
      // Preserve the live revision even after an edit back to the same bytes.
      if (!snapshot.firstReads || row.selector !== ids.at(-1) || targets.at(-1)?.kind !== "client") throw invalid();
      matched = { selector: row.selector, revision: row.ruleRevision, boundary: snapshot.firstReads };
    } else {
      if (typeof row.boundary !== "string") throw invalid();
      saved.push({ selector: row.selector, revision: row.ruleRevision, boundary: row.boundary });
    }
  }
  return decodeSelections(targets, ids, saved, matched);
}

export function resolveLimits(subject: Subject, snapshot: LimitSnapshot): McpAccess {
  return evaluateSelection(subject, snapshotSelections(subject, snapshot), snapshot);
}

/** Only a client policy can consume the callback fingerprint. Decode
 * every current layer before making that choice. Registration identity,
 * enabled state, revision for a retained review and sender proof remain
 * mandatory in the issuer regardless of whether a pin is needed. */
export async function resolveOAuthLimits(subject: Subject, snapshot: LimitSnapshot, client: ClientRecord) {
  if (subject.kind !== "person" || subject.keyId || subject.specialist || client.clientId !== subject.clientId) {
    throw Error("Inconsistent MCP client");
  }
  const layers = snapshotSelections(subject, snapshot);
  const pin = layers.some(r => r.boundary.clients) ? (await registration(client))?.pin : undefined;
  const live = { ...subject, registration: pin };
  return { subject: live, access: evaluateSelection(live, layers, snapshot) };
}

/** An explanation may inspect the layers. Run the exact runtime evaluator
 * on a shallow copy so its last-item extraction leaves all layers visible. */
export function inspectLimits(identity: LimitIdentity, snapshot: LimitSnapshot) {
  const layers = snapshotSelections(identity, snapshot);
  return { layers, via: connectionFor(identity), access: evaluateSelection(identity, layers.slice(), snapshot) };
}

export async function subjectAccess(db: Sql, subject: Subject): Promise<McpAccess> {
  return evaluateSelection(subject, await readBoundaries(db, subject.org.id, targetsFor(subject)));
}

function evaluateSelection(subject: LimitIdentity, rows: SavedBoundary[], snapshot?: LimitSnapshot): McpAccess {
  // targetsFor always ends in exactly one verified client, key or agent.
  const connection = rows.pop()!.boundary;
  const parents = rows.map(r => r.boundary);
  const via = connectionFor(subject);
  const { firstReads, oauthApproval } = snapshot ?? {};
  if (oauthApproval) {
    if (via.kind !== "oauth" || firstReads !== oauthApproval.boundary) throw Error("Invalid consent restriction");
    return mcpAccess(parents, connection, { ...via, approval: oauthApproval });
  }
  if (firstReads) {
    if (via.kind !== "oauth") throw Error("Unexpected OAuth read restriction");
    if (firstReads !== connection) parents.push(firstReads);
  }
  const run = subject.kind === "agent" && subject.reads ? mcpAgentReadIndex(subject.reads) : undefined;
  return mcpAccess(parents, connection, via, run);
}

function connectionFor(subject: LimitIdentity): McpConnection {
  return subject.kind === "agent" ? { kind: "agent" }
    : subject.keyId ? { kind: "key", requiresSelection: subject.keyRequiresSelection }
    : subject.specialist ? { kind: "specialist" }
    : { kind: "oauth", registration: subject.registration, dpop: subject.dpop };
}

/** Up to 32 team limits may apply to a person. Bound their combined
 * wire size to 2 MiB. The database enforces the same per-row limits. */
export function fitsBoundary(target: BoundaryTarget, value: string) {
  return new TextEncoder().encode(value).length <= mcpBoundaryBytes(target.kind);
}

export function fitsEditableBoundary(target: BoundaryTarget, boundary: McpBoundary, reserve: "all" | "review" | "pause" = "all") {
  // Editable documents retain space for even the longest restriction.
  // An off-page app must never be removed silently to make a pause fit.
  const largest = { people: 5, admins: 5 };
  const withRoom = JSON.stringify({ ...boundary, safety: "paused", ...(reserve !== "pause" && { requireChangeReview: true }),
    ...(target.kind === "agent" && reserve === "all" && { agentReads: "selected" }),
    ...(reserve === "all" && { changeApproval: { changes: largest, irreversible: largest } }) });
  return fitsBoundary(target, withRoom);
}

/** Recheck the workspace, owner and immutable key rule at the instant
 * of the edit. A new restriction or expired key cannot race a stale form. */
function liveTarget(org: string, target: BoundaryTarget, mode: McpBoundary["mode"], editing = false) {
  if (target.kind === "key") return sql`exists (select 1 from "mcpAccessKey" k
    left join "membershipVersion" v on v."organizationId" = k."organizationId" and v."userId" = k."userId"
    where k.id = ${target.keyId} and k."organizationId" = ${org} and k."userId" = ${target.userId}
      and k."revokedAt" is null and k."expiresAt" > ${Date.now()} and k."membershipVersion" is v.version
      ${editing ? sql`and k."fixedReadDigest" is null` : sql``}
      and (k."requiresSelection" = 0 or ${mode} <> 'inherit'))`;
  if (target.kind === "team") return sql`exists (select 1 from "orgTeam"
    where "organizationId" = ${org} and id = ${target.teamId})`;
  if (target.kind === "agent") return sql`exists (select 1 from "agentPrincipal"
    where "organizationId" = ${org} and "agentId" = ${target.agentId} and status = ${AGENT_STATUS.active})`;
  return sql`1`;
}

/** Only the owner of a personal selection or a current manager of a
 * shared selection can retrieve its exact contents across all pages. */
function isShared(target: BoundaryTarget) {
  return target.kind === "workspace" || target.kind === "agent" || target.kind === "team";
}

// A fresh nonce keeps the audit digest from disclosing a low-entropy
// selection. Hash the same canonical UTF-8 bytes the editor downloads.
function receipt(org: string, id: string, revision: number, at: number, nonce: string, boundary: McpBoundary) {
  return {
    format: MCP_SELECTION_FORMAT, organizationId: org, target: JSON.parse(id) as string[],
    revision, updatedAt: at, nonce, boundary,
  };
}

export async function receiptMarker(org: string, target: BoundaryTarget, revision: number, at: number, boundary: McpBoundary) {
  const nonce = crypto.randomUUID();
  const digest = await mcpDigest(receipt(org, selector(target), revision, at, nonce, boundary));
  return JSON.stringify({ revision, nonce, digest });
}

/** The mutable client row may have moved on. The initial review remains
 * bound to this person, workspace, client and the original exclusive end.
 * A missing or corrupt record cannot reduce the number of restrictions. */
export async function firstReadCeiling(org: string, user: string, client: string, row: {
  initialAt?: number | null; initialBoundary?: string | null; initialReceipt?: string | null;
}) {
  const invalid = () => Error("Invalid first read approval");
  if (!row.initialBoundary || !row.initialAt || !row.initialReceipt) throw invalid();
  const boundary = McpBoundary.parse(JSON.parse(row.initialBoundary));
  const marker = JSON.parse(row.initialReceipt);
  if (marker.revision !== 1 || typeof marker.nonce !== "string" || typeof marker.digest !== "string" ||
      boundary.mode !== "custom" || boundary.graph || !boundary.expiresAt || !boundary.apps.length ||
      boundary.requireSelection || boundary.clients || boundary.agentReads || mcpFixedReadBoundary(boundary)) throw invalid();
  const target = selector({ kind: "client", clientId: client, userId: user });
  if (await mcpDigest(receipt(org, target, 1, row.initialAt, marker.nonce, boundary)) !== marker.digest) throw invalid();
  return boundary;
}

/** Re-resolve the connection in Accounts first. Recheck role, ownership,
 * liveness and revision in the statement returning the private record.
 * Never reconstruct old revisions or return bytes for a mismatched digest. */
export async function selectionReceipt(
  db: Sql, org: string, actor: string, target: BoundaryTarget, revision: number, digest: string, choice: string,
): Promise<string | undefined> {
  const admin = isShared(target);
  if ("userId" in target && actor !== target.userId) return;
  const id = selector(target);
  const specialist = target.kind === "client" && choice === "specialists:" + target.clientId;
  if (target.kind === "client" && !specialist && !choice.startsWith("client:")) return;
  const client = target.kind === "client" && !specialist ? sql`exists (
    select 1 from "oauthConsent" a join "oauthClient" c on c."clientId" = a."clientId"
    join "oauthClientResource" r on r."clientId" = c."clientId" and r."resourceId" = ${MCP_AUDIENCE}
    where a.id = ${choice.slice("client:".length)} and a."clientId" = ${target.clientId} and a."userId" = ${actor}
      and a."referenceId" = ${org} and coalesce(c.disabled,0) = 0
  )` : sql`1`;
  const { rows } = await sql<{ boundary: string; updatedAt: number; nonce: string }>`
    select "boundary", "updatedAt", json_extract("receipt",'$.nonce') as nonce from "mcpBoundary"
    where "organizationId" = ${org} and "selector" = ${id} and "revision" = ${revision}
      and json_extract("receipt",'$.revision') = "revision" and json_extract("receipt",'$.digest') = ${digest}
      and ${canManage(org, actor, admin)} and ${liveTarget(org, target, "custom")} and ${client}`.execute(db);
  if (rows.length !== 1) return;
  const row = rows[0]!;
  const file = receipt(org, id, revision, row.updatedAt, row.nonce, McpBoundary.parse(JSON.parse(row.boundary)));
  if (await mcpDigest(file) === digest) return canonicalJson(file);
}

/** Exactly one editor can save the revision on the page. Recheck membership
 * and role in the same write as the CAS. The audit trigger runs atomically.
 * Writing "inherit" keeps a revision so a stale first edit stays stale. */
export async function saveBoundary(
  db: Sql,
  orgId: string,
  actor: string,
  target: BoundaryTarget,
  revision: number,
  boundary: McpBoundary,
  change?: SafetyChange,
): Promise<boolean> {
  const admin = isShared(target);
  const owner = "userId" in target ? target.userId : null;
  if ((!admin && actor !== owner) || !Number.isSafeInteger(revision) || revision < 0) return false;
  // Only fixed issuance may add a list commitment or a lifetime quota.
  if (!mcpBoundaryApplies(target.kind, boundary) || mcpFixedReadBoundary(boundary)) return false;
  const parsed = McpBoundary.parse(boundary);
  const value = JSON.stringify(parsed);
  // Retain the original pause reserve for documents saved before ADR 0183.
  const inputs = change?.control === "inputLimits";
  let agentEdit = false;
  let ticketEdit = false;
  const reserve = !change || inputs || change.control === "agentReads" || change.control === "clients" || change.control === "changeApproval" ? "all" : change.control === "changeReview" ? "review" : "pause";
  if (!fitsEditableBoundary(target, parsed, reserve)) return false;
  // Ordinary editors cannot create, clear or change a restriction.
  // A safety editor cannot change any other field, even off page.
  if (change) {
    if ((change.source === null) !== (revision === 0)) return false;
    const before = change.source === null ? MCP_INHERIT : McpBoundary.parse(JSON.parse(change.source));
    if (change.control === "clients") {
      if (target.kind !== "workspace" || change.choice !== "workspace") return false;
      agentEdit = before.clients?.agentReads !== parsed.clients?.agentReads;
      ticketEdit = before.clients?.requireOAuthTickets !== parsed.clients?.requireOAuthTickets ||
        before.clients?.requireKeyTickets !== parsed.clients?.requireKeyTickets;
      if (ticketEdit && !change.clientCheck) return false;
    } else if (change.clientCheck) return false;
    if (change.control === "agentReads") {
      if (target.kind !== "agent" || change.choice !== "agent:" + target.agentId) return false;
      agentEdit = before.agentReads !== parsed.agentReads;
    }
    if (inputs) {
      if (!change.inputEdit) return false;
      const { app, check } = change.inputEdit;
      const other = (b: McpBoundary) => canonicalJson(b.inputLimits?.filter(row => row.app !== app) ?? []);
      if (other(before) !== other(parsed)) return false;
      if (!check) {
        // A pure removal must work even after an installation disappears.
        const prior = before.inputLimits?.find(row => row.app === app);
        const next = parsed.inputLimits?.find(row => row.app === app);
        if (!prior || (next && (prior.binding !== next.binding ||
            next.rules.some(rule => !prior.rules.some(r => canonicalJson(r) === canonicalJson(rule)))))) return false;
      }
    } else if (change.inputEdit) return false;
    const field = change.control === "changeReview" ? "requireChangeReview" : change.control;
    if (canonicalJson(before) === canonicalJson(parsed) ||
        canonicalJson({ ...before, [field]: parsed[field] }) !== canonicalJson(parsed)) return false;
  } else if (!revision && (parsed.clients?.requireOAuthTickets || parsed.clients?.requireKeyTickets ||
      parsed.agentReads || parsed.clients?.agentReads || parsed.safety || parsed.requireChangeReview || parsed.changeApproval || parsed.inputLimits)) return false;
  const verified = change ? sql`${safetyWitness(orgId, actor, target, change)} = ${change.witness}
    and unixepoch() < ${change.until} ${change.clientCheck ? sql`and (${change.clientCheck})` : sql``}
    ${change.inputEdit?.check ? sql`and ${change.inputEdit.check}` : sql``}` : sql`1`;
  const guard = change ? sql`"mcpBoundary".boundary = ${change.source}` :
    sql`json_extract("mcpBoundary".boundary,'$.safety') is ${parsed.safety ?? null}
      and json_type("mcpBoundary".boundary,'$.requireChangeReview') is ${parsed.requireChangeReview ? "true" : null}
      and json_extract("mcpBoundary".boundary,'$.changeApproval') is ${parsed.changeApproval ? JSON.stringify(parsed.changeApproval) : null}
      and json_extract("mcpBoundary".boundary,'$.agentReads') is ${parsed.agentReads ?? null}
      and json_type("mcpBoundary".boundary,'$.clients.requireOAuthTickets') is ${parsed.clients?.requireOAuthTickets ? "true" : null}
      and json_type("mcpBoundary".boundary,'$.clients.requireKeyTickets') is ${parsed.clients?.requireKeyTickets ? "true" : null}
      and json_extract("mcpBoundary".boundary,'$.clients.agentReads') is ${parsed.clients?.agentReads ?? null}
      and json_extract("mcpBoundary".boundary,'$.inputLimits') is ${parsed.inputLimits ? JSON.stringify(parsed.inputLimits) : null}`;
  const team = target.kind === "team" ? target.teamId : null;
  const key = target.kind === "key" ? target.keyId : null;
  const id = selector(target);
  const at = Date.now();
  const marker = await receiptMarker(orgId, target, revision + 1, at, parsed);
  // Check the complete previous value before attempting the insert.
  // SQLite runs BEFORE INSERT guards even on the update arm of an
  // upsert. A stale editor should see a conflict without invoking them.
  const { rows } = await sql<{ revision: number }>`
    insert into "mcpBoundary" ("organizationId","selector","kind","userId","keyId","teamId","revision","boundary","updatedAt","updatedBy","traceId","receipt"
      ${inputs ? sql`, "inputRevision"` : sql``}${agentEdit ? sql`, "agentReadRevision"` : sql``}
      ${ticketEdit ? sql`, "ticketRevision"` : sql``})
    select ${orgId}, ${id}, ${target.kind}, ${owner}, ${key}, ${team}, ${revision + 1}, ${value}, ${at}, ${actor}, ${currentTrace()?.traceId ?? null}, ${marker}
      ${inputs || agentEdit ? sql`, ${revision + 1}` : sql``}${ticketEdit ? sql`, ${revision + 1}` : sql``}
    where ${canManage(orgId, actor, admin)} and ${liveTarget(orgId, target, change ? "custom" : boundary.mode, true)}
      and ${verified} and coalesce((
        select "revision" = ${revision} and (${guard}) from "mcpBoundary"
        where "organizationId" = ${orgId} and "selector" = ${id}
      ), ${revision} = 0)
    on conflict ("organizationId","selector") do update set
      "revision" = excluded."revision", "boundary" = excluded."boundary", "updatedAt" = excluded."updatedAt",
      "updatedBy" = excluded."updatedBy", "traceId" = excluded."traceId", "receipt" = excluded."receipt"
      ${inputs ? sql`, "inputRevision" = excluded."inputRevision"` : sql``}
      ${agentEdit ? sql`, "agentReadRevision" = excluded."agentReadRevision"` : sql``}
      ${ticketEdit ? sql`, "ticketRevision" = excluded."ticketRevision"` : sql``}
    where "mcpBoundary"."revision" = ${revision}
    returning "revision"`.execute(db);
  return rows.length === 1;
}

export async function exportBoundaries(db: Sql, userId: string) {
  const { rows } = await sql<Row & { organizationId: string; updatedAt: number }>`
    select "organizationId", "selector", "revision", "boundary", "updatedAt" from "mcpBoundary"
    where "userId" = ${userId} order by "organizationId", "selector"`.execute(db);
  return rows.map(({ selector: id, boundary, ...r }) => ({ ...r, target: JSON.parse(id) as string[], boundary: McpBoundary.parse(JSON.parse(boundary)) }));
}

/** Include the retained restriction even after the client editor has
 * moved on. Omit authorization ids, code hashes, proofs and nonces. */
export async function exportFirstReads(db: Sql, userId: string) {
  const { rows } = await sql<{
    clientId: string; org: string; mode: number; initialAt: number; initialBoundary: string; initialReceipt: string;
    initialTickets: string | null; usedSlots: string | null;
  }>`select a."clientId", a."referenceId" as org, a."mcpReadMode" as mode, f.at as "initialAt",
      f.boundary as "initialBoundary", f.receipt as "initialReceipt", f.tickets as "initialTickets",
      case when f.tickets is not null then (
        select json_group_array(h.slot) from "mcpOAuthTicketUse" h where h."consentId"=a.id) end as "usedSlots"
    from "oauthConsent" a join "mcpReadApproval" f on f."consentId"=a.id
    where a."userId"=${userId} order by a."referenceId",a."clientId"`.execute(db);
  const result = [];
  for (const row of rows) {
    const task = row.initialTickets != null ? await ticketReceipt(row.org, userId, row.clientId, row) : undefined;
    const boundary = task?.file.approval.boundary ?? await firstReadCeiling(row.org, userId, row.clientId, row);
    const usage = task && consentTicketUsage(task.file.approval.tickets.inputs.hashes.length, row.usedSlots);
    result.push({
      organizationId: row.org, clientId: row.clientId, approvedAt: row.initialAt, boundary,
      ...(task?.file.approval.tickets.inputs.issueTogether && { issueTogether: true }),
      ...(usage && { oncePerTool: true, readGrantLimit: usage.limit, readGrantsUsed: usage.used, spentReadTickets: usage.spent }),
      appliesToNewSignIns: row.mode === 1, digest: JSON.parse(row.initialReceipt).digest as string,
    });
  }
  return result;
}
