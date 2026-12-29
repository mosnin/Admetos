import { spentReadTickets } from "./mcp-read-slots.js";
import { sql } from "kysely";
import { AGENT_LAYER_APP, AGENTS_GATEWAY_SCOPE, MCP_AUDIENCE, TeamIds, type McpConnection } from "@admetos/contracts";
import { AGENT_STATUS } from "./agents.js";
import { findApp, list } from "./installations.js";
import type { Sql } from "./limits.js";
import { canManage, type BoundaryTarget } from "./mcp-boundaries.js";
import { consentScopes } from "./mcp.js";
import { clientFields, registration, type ClientRecord } from "./mcp-registration.js";
import type { Db } from "./org.js";

interface Option {
  value: string;
  label: string;
  target: BoundaryTarget;
  scopes?: string[];
  via?: McpConnection;
  fixedRead?: boolean;
  firstReads?: "retained" | "earlier";
  grantUsage?: { used: number; limit: number; spent?: number[] };
}
const PAGE = 12;
const labels = { client: "OAuth clients", key: "access keys", agent: "agents", team: "teams" };
type Kind = keyof typeof labels;
export interface ConnectionFilter { q?: string; more?: string }

/** Only opaque record ids occur in a position. The position does not
 * affect which user, workspace or agent the query may select. */
function position(value: string) {
  const match = /^(client|key|agent|team):([A-Za-z0-9_-]{1,256})$/.exec(value);
  return match ? { kind: match[1] as Kind, id: match[2]! } : undefined;
}

export async function permissionConnections(
  db: Db, store: Sql, org: string, userId: string, admin: boolean, choice: string, filter: ConnectionFilter,
) {
  const q = filter.q?.trim() ?? "";
  const more = filter.more ? position(filter.more) : undefined;
  if (q.length > 80 || /[\x00-\x1f\x7f]/.test(q) || (filter.more && !more) || (!admin && (more?.kind === "agent" || more?.kind === "team"))) return null;
  const dock = await findApp(db, AGENT_LAYER_APP);
  const options: Option[] = [{ value: "me", label: "All my AI connections", target: { kind: "person", userId } }];
  const next: { value: string; label: string }[] = [];
  // A specialist uses a live dock session with no ordinary consent row.
  // Resolve only the reserved first-party web client, with its sole scope.
  if (dock?.firstParty && dock.scopes.includes(AGENTS_GATEWAY_SCOPE)) options.push({
    via: { kind: "specialist" }, value: "specialists:" + dock.clientId, label: "Admetos specialists · " + dock.clientId.slice(-6),
    target: { kind: "client", userId, clientId: dock.clientId }, scopes: [AGENTS_GATEWAY_SCOPE],
  });
  if (admin) options.push({ value: "workspace", label: "Everyone in this workspace", target: { kind: "workspace" } });

  // An exact read always repeats the ownership and liveness predicates.
  // It lets a reviewed selection survive pagination without trusting a
  // hidden user, an OAuth id, a supplied scope or an earlier GET.
  async function read(kind: Kind, exact?: string): Promise<Option[]> {
    const after = more?.kind === kind ? more.id : "";
    const term = exact ? "" : q;
    const limit = exact ? 1 : PAGE + 1;
    if (kind === "team") {
      if (!admin) return [];
      const { rows } = await sql<{ id: string; name: string }>`
        select id, name from "orgTeam" where "organizationId" = ${org}
          and ${exact ? sql`id = ${exact}` : sql`id > ${after}`}
          ${term ? sql`and (instr(lower(name),lower(${term})) > 0 or instr(id,${term}) > 0)` : sql``}
        order by id limit ${limit}`.execute(store);
      return rows.map(t => ({
        value: "team:" + t.id, label: "Team · " + t.name + " · " + t.id.slice(-6),
        target: { kind: "team", teamId: t.id },
      }));
    }
    if (kind === "agent") {
      if (!admin) return [];
      const { rows } = await sql<{ id: string; name: string }>`
        select "agentId" as id, name from "agentPrincipal"
        where "organizationId" = ${org} and status = ${AGENT_STATUS.active}
          and ${exact ? sql`"agentId" = ${exact}` : sql`"agentId" > ${after}`}
          ${term ? sql`and (instr(lower(name),lower(${term})) > 0 or instr("agentId",${term}) > 0)` : sql``}
        order by "agentId" limit ${limit}`.execute(store);
      return rows.map(a => ({
        via: { kind: "agent" }, value: "agent:" + a.id, label: "Agent · " + a.name + " · " + a.id.slice(-6),
        target: { kind: "agent", agentId: a.id },
      }));
    }
    if (kind === "key") {
      const { rows } = await sql<{ id: string; name: string; hint: string; scopes: string; requiresSelection: number; fixed: number;
        readGrantLimit: number | null; readGrantsUsed: number; readGrantMask: number | null }>`
        select k.id, k.name, k.hint, k.scopes, k."readGrantLimit", k."readGrantsUsed", k."readGrantMask", k."requiresSelection", k."fixedReadDigest" is not null as fixed from "mcpAccessKey" k
        left join "membershipVersion" v on v."organizationId" = k."organizationId" and v."userId" = k."userId"
        where k."userId" = ${userId} and k."organizationId" = ${org} and k."revokedAt" is null
          and k."expiresAt" > ${Date.now()} and k."membershipVersion" is v.version
          and ${exact ? sql`k.id = ${exact}` : sql`k.id > ${after}`}
          ${term ? sql`and (instr(lower(k.name),lower(${term})) > 0 or k.hint = ${term})` : sql``}
        order by k.id limit ${limit}`.execute(store);
      return rows.map(k => ({
        via: { kind: "key", requiresSelection: k.requiresSelection !== 0 }, value: "key:" + k.id, label: "Key · " + k.name + " · …" + k.hint,
        target: { kind: "key", userId, keyId: k.id }, scopes: list(k.scopes), fixedRead: k.fixed === 1,
        ...(k.readGrantLimit !== null ? { grantUsage: { used: k.readGrantsUsed, limit: k.readGrantLimit,
          ...(k.readGrantMask !== null && { spent: spentReadTickets(k.readGrantMask, k.readGrantLimit, k.readGrantsUsed) }) } } : {}),
      }));
    }
    const { rows } = await sql<ClientRecord & { id: string; clientId: string; name: string | null; scopes: string; mode: number }>`
      select a.id, ${clientFields}, c.name, a.scopes, a."mcpReadMode" as mode from "oauthConsent" a
      join "oauthClient" c on c."clientId" = a."clientId"
      join "oauthClientResource" r on r."clientId" = c."clientId" and r."resourceId" = ${MCP_AUDIENCE}
      where a."userId" = ${userId} and a."referenceId" = ${org} and coalesce(c.disabled,0) = 0
        and ${exact ? sql`a.id = ${exact}` : sql`a.id > ${after}`}
        ${dock?.clientId ? sql`and a."clientId" <> ${dock.clientId}` : sql``}
        ${term ? sql`and (instr(lower(c.name),lower(${term})) > 0 or instr(a.id,${term}) > 0)` : sql``}
      order by a.id limit ${limit}`.execute(store);
    return Promise.all(rows.map(async (c): Promise<Option> => ({
      via: { kind: "oauth", dpop: c.dpop === 1, registration: choice === "client:" + c.id ? (await registration(c))?.pin : undefined },
      firstReads: c.mode === 1 ? "retained" : c.mode === 2 ? "earlier" : undefined,
      value: "client:" + c.id, label: "OAuth · " + (c.name || "Client") + " · " + c.id.slice(-6),
      target: { kind: "client", userId, clientId: c.clientId }, scopes: consentScopes(c.scopes),
    })));
  }

  const kinds: Kind[] = ["client", "key", "agent", "team"];
  const pages = await Promise.all(kinds.map(kind => read(kind)));
  pages.forEach((rows, i) => {
    const shown = rows.slice(0, PAGE);
    options.push(...shown);
    if (rows.length > PAGE) next.push({ value: shown.at(-1)!.value, label: "More " + labels[kinds[i]!] });
  });
  const selected = position(choice);
  if (selected && !options.some(o => o.value === choice)) options.push(...await read(selected.kind, selected.id));
  const option = options.find(o => o.value === choice);
  if (!option) return null;
  const coverage = async () => {
    const target = option.target;
    if (target.kind !== "person" && !(admin && (target.kind === "workspace" || target.kind === "team"))) return [];
    return enrollmentCoverage(store, org, userId, target, dock?.clientId);
  };
  return { options, option, coverage, connections: { next, q, paged: !!more } };
}

/** Only show this signed-in member's own team limits. A hidden field or
 * alternate team selection cannot supply an editor's parent restrictions. */
export async function permissionTeams(store: Sql, org: string, actor: string) {
  const { rows } = await sql<{ id: string; name: string }>`
    select t.id, t.name from "orgTeamMember" m join "orgTeam" t on t.id = m."teamId" and t."organizationId" = m."organizationId"
    where m."organizationId" = ${org} and m."userId" = ${actor} order by t.id`.execute(store);
  TeamIds.parse(rows.map(r => r.id));
  return rows;
}

/** Advisory counts of connection settings only. Never an authorization
 * decision. One preview-only statement, one snapshot and at most three
 * numeric rows. The overflow probe never counts as a reviewed connection. */
const SAMPLE = 1000;
type Individual = Exclude<Kind, "team">;
type Counts = { kind: Individual; total: number; inheriting: number; custom: number; more: number };
type Parent = Extract<BoundaryTarget, { kind: "person" | "team" | "workspace" }>;
async function enrollmentCoverage(store: Sql, org: string, actor: string, parent: Parent, dock?: string) {
  function owners(column: "a.userId" | "k.userId") {
    if (parent.kind === "workspace") return sql``;
    if (parent.kind === "person") return sql`and ${sql.ref(column)} = ${actor}`;
    return sql`and ${sql.ref(column)} in (
      select m."userId" from "orgTeamMember" m join "orgTeam" t on t.id = m."teamId" and t."organizationId" = m."organizationId"
      where m."teamId" = ${parent.teamId} and m."organizationId" = ${org})`;
  }
  const now = Date.now();
  const sources = {
    client: sql`select distinct json_array('client',a."userId",a."clientId"),
        case when a."mcpReadMode"=1 then (select json_extract(f.boundary,'$.expiresAt')
          from "mcpReadApproval" f where f."consentId"=a.id and f.tickets is not null) end
      from "oauthConsent" a
      join "oauthClient" c on c."clientId" = a."clientId"
      join "oauthClientResource" r on r."clientId" = a."clientId" and r."resourceId" = ${MCP_AUDIENCE}
      where a."referenceId" = ${org} and coalesce(c.disabled,0) = 0
        ${owners("a.userId")}
        ${dock ? sql`and a."clientId" <> ${dock}` : sql``}
        and exists (select 1 from member m where m."userId" = a."userId" and m."organizationId" = a."referenceId")
      order by a."userId",a.id`,
    key: sql`select json_array('key',k."userId",k.id),null
      from "mcpAccessKey" k
      left join "membershipVersion" v on v."organizationId" = k."organizationId" and v."userId" = k."userId"
      where k."organizationId" = ${org} and k."revokedAt" is null and k."expiresAt" > ${now}
        and k."membershipVersion" is v.version
        ${owners("k.userId")}
        and exists (select 1 from member m where m."userId" = k."userId" and m."organizationId" = k."organizationId")
      order by k."userId",k.id`,
    agent: sql`select json_array('agent',"agentId"),null from "agentPrincipal"
      where "organizationId" = ${org} and status = ${AGENT_STATUS.active} order by "agentId"`,
  };
  const kinds: Individual[] = parent.kind === "workspace" ? ["client", "key", "agent"] : ["client", "key"];
  const groups = kinds.map(kind => sql`select * from (
    with seen(selector,taskEnd) as materialized (${sources[kind]} limit ${SAMPLE + 1}),
      sample as (select selector,taskEnd from seen limit ${SAMPLE}),
      modes as (
        select case
          when json_extract(b.boundary,'$.safety') = 'paused' then 'off'
          when json_extract(b.boundary,'$.expiresAt') <= ${Math.floor(now / 1000)} then 'off'
          when json_extract(b.boundary,'$.mode') = 'off' or s.taskEnd <= ${Math.floor(now / 1000)} then 'off'
          when s.taskEnd is not null then 'custom'
          when b.selector is null then 'inherit'
          else json_extract(b.boundary,'$.mode') end as mode
        from sample s left join "mcpBoundary" b indexed by "mcpBoundary_mcp_coverage"
          on b."organizationId" = ${org} and b.selector = s.selector
      )
    select ${kind} as kind, count(*) as total,
      count(*) filter (where mode = 'inherit') as inheriting,
      count(*) filter (where mode = 'custom') as custom,
      (select count(*) from seen) > ${SAMPLE} as more from modes
  )`);
  const { rows } = await sql<Counts>`select * from (${sql.join(groups, sql` union all `)})
    where ${canManage(org, actor, parent.kind !== "person")}`.execute(store);
  return rows.map(({ kind, total, inheriting, custom, more }) => ({
    label: labels[kind], total, inheriting, custom, blocked: total - inheriting - custom, more: !!more,
  }));
}
