import { sql } from "kysely";
import { MCP_AUDIENCE, McpClientRules, Slug, mcpDigest, type McpBoundary } from "@admetos/contracts";
import { findOrg } from "./installations.js";
import type { Sql } from "./limits.js";
import { findOrgClaim, type Db } from "./org.js";
import { canManage, readBoundaries, saveBoundary, fitsBoundary } from "./mcp-boundaries.js";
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

export async function clientEditor(
  db: Db, store: Sql, actor: string, slug?: string, list = "connected", after?: string,
) {
  if (!slug || !Slug.safeParse(slug).success || !["connected", "approved"].includes(list) ||
      (after !== undefined && !recordId.test(after))) return;
  const workspace = await findOrg(db, slug);
  if (!workspace || workspace.slug !== slug) return;
  const org = await findOrgClaim(db, workspace.id, actor);
  if (!org || (org.role !== "owner" && org.role !== "admin")) return;
  const [saved] = await readBoundaries(store, org.id, [{ kind: "workspace" }]);
  const rules = saved!.boundary.clients ?? ALL;
  const directory = await clients(store, org.id, actor, rules.approved, list === "approved", after);
  return { actor, org, saved: saved!, rules, ...directory, list, after,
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
  impact?: Awaited<ReturnType<typeof proofImpact>>;
}

export function one(form: URLSearchParams, key: string) {
  const values = form.getAll(key);
  return values.length === 1 ? values[0] : undefined;
}

/** Rebuild the proposal at preview and submit time. An approval may
 * name only a current registration returned on the selected page. */
export async function proposeClientChange(editor: ClientEditor, form: URLSearchParams): Promise<ClientChange | undefined> {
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
    const parsed = McpClientRules.safeParse({
      ...(requireDpop && { requireDpop: true }),
      oauth: one(form, "oauth"), keys: flag("keys"), specialists: flag("specialists"), agents: flag("agents"),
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
  const impact = action === "settings" && rules.requireDpop !== editor.rules.requireDpop
    ? await editor.proofImpact() : undefined;
  const confirmation = await mcpDigest(["admetos.client-preview/v2", editor.org.id, editor.actor, editor.saved.revision,
    action, pin ?? null, rules, impact ?? null]);
  return { action, rules, card, pin, confirmation, impact };
}

export function clientSelection(editor: ClientEditor, change: ClientChange): McpBoundary {
  const { clients: _previous, ...prior } = editor.saved.boundary;
  const { oauth, approved, keys, specialists, agents } = change.rules;
  const unrestricted = !change.rules.requireDpop && oauth === "all" && !approved.length && keys && specialists && agents;
  return unrestricted ? prior : { ...prior, clients: change.rules };
}

export async function commitClientChange(store: Sql, editor: ClientEditor, change: ClientChange) {
  const next = clientSelection(editor, change);
  if (!fitsBoundary({ kind: "workspace" }, JSON.stringify(next))) return "size";
  const ok = await saveBoundary(store, editor.org.id, editor.actor, { kind: "workspace" }, editor.saved.revision, next);
  return ok ? "saved" : "conflict";
}
