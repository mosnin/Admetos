import { constantTimeEqual, makeSignature } from "better-auth/crypto";
import { sql } from "kysely";
import { AGENT_STATUS } from "./agent-authority.js";
import { MCP_AUDIENCE, McpAgentRequirement, McpClientRules, Slug, mcpAgentRule, canonicalJson, type McpBoundary } from "@admetos/contracts";
import { findOrg } from "./installations.js";
import type { Sql } from "./limits.js";
import { findOrgClaim, type Db } from "./org.js";
import { canManage, safetyBoundary, saveBoundary, fitsEditableBoundary } from "./mcp-boundaries.js";
import { ticketImpact } from "./mcp-ticket-impact.js";
import { clientFields, publicRegistration, registration, recordId, type ClientRecord, type ClientPin } from "./mcp-registration.js";

const PAGE = 12;
type Row = ClientRecord & { name: string | null; registrationId: string; clientId: string };
export interface ClientCard {
  id: string;
  name: string;
  current?: Awaited<ReturnType<typeof registration>>;
  approved?: ClientPin;
}

const ALL: McpClientRules = { oauth: "all", approved: [], keys: true, agents: true, specialists: true };
export function agentMode(rules: McpClientRules) {
  const rule = mcpAgentRule(rules);
  return rule === "general" ? "on" : rule;
}

/** Loose index scan over (referenceId, clientId). One seek per distinct
 * registration, even if a whole company consented to the same host.
 * "prior" counts matching rows strictly before id. A cursor from another
 * workspace resolves to NULL and cannot advance or restart the scan. */
function registrationIds(org: string, actor: string, limit: number, active: boolean, after?: string) {
  const start = after ? sql`and a."clientId" > (
    select p."clientId" from "oauthClient" p where p.id = ${after} and exists (
      select 1 from "oauthConsent" t where t."referenceId" = ${org} and t."clientId" = p."clientId")
  )` : sql``;
  const eligible = sql`exists (
    select 1 from "oauthClientResource" r
    ${active ? sql`cross join "oauthClient" c on c."clientId"=r."clientId" and ${publicRegistration}` : sql``}
    where r."clientId" = walk.candidate and r."resourceId" = ${MCP_AUDIENCE}
  )`;
  // Carry the match forward once. Re-checking eligibility in both
  // the recursion and the result would double the joins on sparse pages.
  return sql`with recursive walk(id,candidate,prior) as (
    select null, (select a."clientId" from "oauthConsent" a where a."referenceId" = ${org} ${start}
      order by a."clientId" limit 1), 0 where ${canManage(org, actor, true)}
    union all
    select case when ${eligible} then candidate end,
      (select a."clientId" from "oauthConsent" a
        where a."referenceId" = ${org} and a."clientId" > walk.candidate order by a."clientId" limit 1),
      prior + (id is not null)
    from walk where candidate is not null and prior + (id is not null) < ${limit}
  ), page as (
    select id from walk where id is not null
  )`;
}

export function connectedQuery(org: string, actor: string, after?: string) {
  return sql<Row>`
    ${registrationIds(org, actor, PAGE + 1, false, after)}
    select ${clientFields}, c.name from page join "oauthClient" c on c."clientId" = page.id
    order by page.id`;
}

/** One row per OAuth registration with a consent in this workspace.
 * Only use a cursor id from this workspace. Keep URLs out of page links.
 * The approved view includes retired pins so an admin can remove them. */
async function clients(
  store: Sql, org: string, actor: string, pins: ClientPin[], saved: boolean, after?: string,
) {
  let next: string | undefined;
  let rows: Row[];
  let ids: string[];
  if (saved) {
    const page = pins.filter(p => !after || p.id > after).map(p => p.id).sort();
    ids = page.slice(0, PAGE);
    if (page.length > PAGE) next = ids.at(-1);
    rows = ids.length ? (await sql<Row>`
      select ${clientFields}, c.name from "oauthClient" c
      where c.id in (${sql.join(ids)}) and ${canManage(org, actor, true)}
        and exists (select 1 from "oauthConsent" a where a."referenceId" = ${org} and a."clientId" = c."clientId")
        and exists (select 1 from "oauthClientResource" r where r."clientId" = c."clientId" and r."resourceId" = ${MCP_AUDIENCE})`.execute(store)).rows : [];
  } else {
    const block = await connectedQuery(org, actor, after).execute(store);
    rows = block.rows.slice(0, PAGE);
    ids = rows.map(c => c.registrationId);
    if (block.rows.length > PAGE) next = ids.at(-1);
  }
  const cards = await Promise.all(ids.map(async (id): Promise<ClientCard> => {
    const row = rows.find(r => r.registrationId === id);
    return {
      id, name: row ? row.name?.slice(0, 100) || "OAuth client" : "No current registration in this workspace",
      approved: pins.find(p => p.id === id),
      current: row && await registration(row),
    };
  }));
  return { cards, next };
}

// Count registrations, never members or tokens. Keep this check off
// the grant path. Return only the DPoP bit and cap the visible sample.
const IMPACT_LIMIT = 256;
export function proofImpactQuery(org: string, actor: string) {
  return sql<{ dpop: number }>`
    ${registrationIds(org, actor, IMPACT_LIMIT + 1, true)}
    select coalesce(c."dpopBoundAccessTokens",0) as dpop from page
    join "oauthClient" c on c."clientId" = page.id order by page.id`;
}
async function proofImpact(store: Sql, org: string, actor: string) {
  const { rows } = await proofImpactQuery(org, actor).execute(store);
  const sample = rows.slice(0, IMPACT_LIMIT);
  return { total: sample.length, bearer: sample.filter(r => r.dpop !== 1).length, more: rows.length > IMPACT_LIMIT };
}

/** An indexed bounded count in the administrator's workspace. This is a
 * rollout estimate. Neither an agent list nor activity enters the form. */
function activeAgents(org: string) {
  return sql`(select count(*) from (select 1 from "agentPrincipal"
    where "organizationId" = ${org} and status = ${AGENT_STATUS.active} limit ${IMPACT_LIMIT + 1}))`;
}
async function agentImpact(store: Sql, org: string, actor: string) {
  const { rows } = await sql<{ count: number }>`select ${activeAgents(org)} as count
    where ${canManage(org, actor, true)}`.execute(store);
  const n = rows[0]?.count;
  if (n === undefined || !Number.isSafeInteger(n) || n < 0 || n > IMPACT_LIMIT + 1) return;
  return { total: Math.min(n, IMPACT_LIMIT), more: n > IMPACT_LIMIT };
}

export async function clientEditor(
  db: Db, store: Sql, actor: string, sessionId: string, slug?: string, list = "connected", after?: string,
) {
  if (!slug || !Slug.safeParse(slug).success || !["connected", "approved"].includes(list) ||
      (after !== undefined && !recordId.test(after))) return;
  const workspace = await findOrg(db, slug);
  if (!workspace || workspace.slug !== slug) return;
  const org = await findOrgClaim(db, workspace.id, actor);
  if (!org || (org.role !== "owner" && org.role !== "admin")) return;
  const saved = await safetyBoundary(store, org.id, actor, { kind: "workspace" }, { sessionId, choice: "workspace" });
  if (!saved) return;
  const rules = saved.boundary.clients ?? ALL;
  const directory = await clients(store, org.id, actor, rules.approved, list === "approved", after);
  return { actor, sessionId, org, saved, rules, ...directory, list, after,
    ticketImpact: (oauth: boolean, keys: boolean) => ticketImpact(store, org.id, actor, oauth, keys),
    agentImpact: () => agentImpact(store, org.id, actor),
    proofImpact: () => proofImpact(store, org.id, actor) };
}
export type ClientEditor = NonNullable<Awaited<ReturnType<typeof clientEditor>>>;

export type ClientAction = "settings" | "approve" | "remove";
export interface ClientChange {
  action: ClientAction;
  rules: McpClientRules;
  card?: ClientCard;
  pin?: ClientPin;
  confirmation: string;
  until: number;
  impact?: Awaited<ReturnType<typeof proofImpact>>;
  agents?: Awaited<ReturnType<typeof agentImpact>>;
  tickets?: Awaited<ReturnType<typeof ticketImpact>>;
}

export function one(form: URLSearchParams, key: string) {
  const values = form.getAll(key);
  return values.length === 1 ? values[0] : undefined;
}

/** Rebuild the proposal at preview and submit time. An approval may
 * name only a current registration returned on the selected page. */
export async function proposeClientChange(editor: ClientEditor, form: URLSearchParams, secret: string): Promise<ClientChange | undefined> {
  const action = one(form, "action");
  let rules: McpClientRules;
  let card: ClientCard | undefined;
  let pin: ClientPin | undefined;
  if (action === "settings") {
    const flag = (key: string) => {
      const value = one(form, key);
      return value === "on" ? true : value === "off" ? false : undefined;
    };
    // Older forms omit dpop. Never accept omission to remove a rule.
    const requireDpop = flag("dpop");
    if (requireDpop === undefined && (form.has("dpop") || editor.rules.requireDpop)) return;
    const requireOAuthTickets = flag("oauthTickets");
    const requireKeyTickets = one(form, "keys") === "once";
    // Accept legacy binary forms only while both rules remain absent.
    if ((requireKeyTickets || editor.rules.requireKeyTickets || editor.rules.requireOAuthTickets ||
        form.has("ticketPolicy") || form.has("oauthTickets")) &&
        (one(form, "ticketPolicy") !== "1" || requireOAuthTickets === undefined)) return;
    const agents = one(form, "agents");
    const agentReads = McpAgentRequirement.safeParse(agents).data;
    // Older binary controls cannot edit or clear a more specific rule.
    if ((editor.rules.agentReads || agentReads || form.has("agentPolicy")) && one(form, "agentPolicy") !== "1") return;
    const parsed = McpClientRules.safeParse({
      ...(requireDpop && { requireDpop: true }),
      ...(agentReads && { agentReads }),
      ...(requireOAuthTickets && { requireOAuthTickets: true }),
      ...(requireKeyTickets && { requireKeyTickets: true }),
      oauth: one(form, "oauth"), keys: requireKeyTickets ? true : flag("keys"), specialists: flag("specialists"), agents: agentReads ? true : flag("agents"),
      approved: editor.rules.approved,
    });
    if (!parsed.success) return;
    rules = parsed.data;
  } else if (action === "approve" || action === "remove") {
    const id = one(form, "id");
    card = editor.cards.find(c => c.id === id);
    pin = action === "approve" ? card?.current?.pin : card?.approved;
    if (!card || !pin || one(form, "binding") !== pin.binding) return;
    const approved = editor.rules.approved.filter(p => p.id !== id);
    if (action === "approve") approved.push(pin);
    approved.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const parsed = McpClientRules.safeParse({ ...editor.rules, approved });
    if (!parsed.success) return;
    rules = parsed.data;
  } else return;
  // This is a change detector, never a credential. The session, exact
  // Origin, current admin role, current registrations and CAS still apply.
  const changeAgents = action === "settings" && agentMode(rules) !== agentMode(editor.rules);
  const oauthChange = rules.requireOAuthTickets !== editor.rules.requireOAuthTickets;
  const keyChange = rules.requireKeyTickets !== editor.rules.requireKeyTickets;
  const [impact, agents, tickets] = await Promise.all([
    action === "settings" && rules.requireDpop !== editor.rules.requireDpop ? editor.proofImpact() : undefined,
    changeAgents ? editor.agentImpact() : undefined,
    oauthChange || keyChange ? editor.ticketImpact(oauthChange, keyChange) : undefined,
  ]);
  if ((changeAgents && !agents) || ((oauthChange || keyChange) && !tickets)) return;
  const now = Math.floor(Date.now() / 1000);
  const value = one(form, "confirmation") ?? "";
  const expires = Number(/^v3\.([1-9][0-9]{0,11})\./.exec(value)?.[1]);
  // An invalid or expired submission gets a fresh, non-matching proof.
  const until = one(form, "intent") === "save" && expires > now && expires <= now + 300 ? expires : now + 300;
  const signature = await makeSignature(canonicalJson([
    "admetos.client-preview/v3", editor.org.id, editor.actor, editor.sessionId,
    editor.saved.witness, editor.saved.source, editor.saved.revision, action, pin ?? null, rules,
    impact ?? null, agents ?? null, tickets?.digest ?? null, until,
  ]), secret);
  return { action, rules, card, pin, confirmation: `v3.${until}.${signature}`, until, impact, agents, tickets };
}

export function matchesClientReview(change: ClientChange, proof?: string) {
  return proof !== undefined && proof.length === change.confirmation.length && /^[\x21-\x7e]+$/.test(proof) &&
    change.until > Math.floor(Date.now() / 1000) && constantTimeEqual(change.confirmation, proof);
}

export function clientSelection(editor: ClientEditor, change: ClientChange): McpBoundary {
  const { clients: _previous, ...prior } = editor.saved.boundary;
  const { oauth, approved, keys, specialists, agents } = change.rules;
  const unrestricted = !change.rules.requireDpop && !change.rules.agentReads &&
    !change.rules.requireOAuthTickets && !change.rules.requireKeyTickets &&
    oauth === "all" && !approved.length && keys && specialists && agents;
  return unrestricted ? prior : { ...prior, clients: change.rules };
}

// Close the gap between rebuilding a review and committing it. Removal
// must still work for an inactive or deleted registration. Preserve the
// same bounded counts displayed on the review, never a list of members.
function clientCheck(e: ClientEditor, { action, pin, card, agents, impact, tickets }: ClientChange) {
  const org = e.org.id;
  if (action === "approve") {
    if (!pin || !card?.current) return sql`0`;
    return sql`exists (select 1 from "oauthClient" c where c.id = ${pin.id}
      and c."mcpRevision" = ${card.current.revision} and ${publicRegistration}
      and exists (select 1 from "oauthConsent" a where a."referenceId" = ${org} and a."clientId" = c."clientId")
      and exists (select 1 from "oauthClientResource" r where r."clientId" = c."clientId" and r."resourceId" = ${MCP_AUDIENCE}))`;
  }
  const checks = [];
  if (tickets) checks.push(tickets.check());
  if (agents) checks.push(sql`${activeAgents(org)} = ${agents.total + Number(agents.more)}`);
  if (impact) checks.push(sql`(
    ${registrationIds(org, e.actor, IMPACT_LIMIT + 1, true)}
    select count(*) = ${impact.total + Number(impact.more)}
      and count(*) filter (where n <= ${IMPACT_LIMIT} and dpop <> 1) = ${impact.bearer}
    from (select row_number() over (order by page.id) as n, coalesce(c."dpopBoundAccessTokens", 0) as dpop
      from page join "oauthClient" c on c."clientId" = page.id)
  )`);
  return checks.length ? sql.join(checks, sql` and `) : undefined;
}

export async function commitClientChange(store: Sql, editor: ClientEditor, change: ClientChange) {
  const next = clientSelection(editor, change);
  if (!fitsEditableBoundary({ kind: "workspace" }, next)) return "size";
  const ok = await saveBoundary(store, editor.org.id, editor.actor, { kind: "workspace" }, editor.saved.revision, next, {
    control: "clients", choice: "workspace", sessionId: editor.sessionId, until: change.until,
    source: editor.saved.source, witness: editor.saved.witness, clientCheck: clientCheck(editor, change),
  });
  return ok ? "saved" : "conflict";
}
