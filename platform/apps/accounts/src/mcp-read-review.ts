import {
  MCP_READ_LIST, MCP_READ_LIST_APPS, MCP_READ_LIST_LIMIT, MCP_SPEND_SCOPES, McpBoundary, Slug, canonicalJson,
  currentMcpProduct, mcpAccess, mcpBinding, mcpReadGroups, mcpReadRow, parseMcpReadList,
  MCP_INHERIT, McpFixedReadInputs, mcpFixedReadInputs, McpOAuthTicketApproval, type McpOAuthTickets,
  type McpConnection, type McpReadList, type OrgClaim, type Scope,
} from "@admetos/contracts";
import type { Sql } from "./limits.js";
import { catalogWindow, permitted, readChoices, productsById } from "./mcp-directory.js";
import { resolveReadList } from "./mcp-read-list.js";

/** This is a proposal for a new custom connection. Enforce every parent
 * except its requirement for a selection until we have the proposed
 * boundary. Even an owner preview never confers product authority. */
interface Candidate {
  org: OrgClaim;
  parents: McpBoundary[];
  via: McpConnection;
  ticketed?: boolean;
}
export async function readMenu(store: Sql, actor: Candidate, offered: readonly Scope[], after?: string) {
  const { org, parents, via } = actor;
  if (after !== undefined && !Slug.safeParse(after).success) return;
  const mode = via.kind === "key" ? { kind: "key" as const } : via;
  // Directory preview only. A new key or task can supply the missing
  // proof at confirmation. All pins, switches, scopes and parent limits
  // still apply here. reviewReads uses the complete original parents.
  const keyTickets = via.kind === "key" && parents.some(p => p.clients?.requireKeyTickets);
  const access = mcpAccess(parents.map(({ requireSelection: _, ...b }) => {
    if (!b.clients) return b;
    if (keyTickets) return { ...b, clients: { ...b.clients, requireKeyTickets: undefined } };
    if (via.kind === "oauth" && actor.ticketed) return { ...b, clients: { ...b.clients, requireOAuthTickets: undefined } };
    return b;
  }), undefined, mode);
  const scopes = offered.filter(s => !MCP_SPEND_SCOPES.includes(s));
  const result = await catalogWindow(store, org.id, access.candidates, after, MCP_READ_LIST_APPS, async products => {
    const visible = await (via.kind === "key" || actor.ticketed ? readChoices : permitted)(products, { kind: "person", org, scopes }, access);
    return visible.filter(currentMcpProduct).map(app => ({
      id: app.id, name: app.name, tools: app.tools.flatMap(t => {
        const row = mcpReadRow(app.id, t, "person");
        return row ? [{ ...row, ...(t.readTicket && { readTicket: t.readTicket }) }] : [];
      }),
    }));
  }, { maxTools: 1000, reach: { scopes, agent: false } });
  const apps = access.expired ? [] : result.apps.filter(a => a.tools.length);
  return { apps, org, after, next: access.expired ? undefined : result.next, keyTickets };
}
export type ReadMenu = NonNullable<Awaited<ReturnType<typeof readMenu>>>;

export function requestedReads(pasted: string, choices: string[]) {
  if (choices.length > MCP_READ_LIST_LIMIT || (choices.length && (pasted || choices.some(row => /[\r\n]/.test(row))))) return;
  const list = parseMcpReadList(choices.length ? MCP_READ_LIST + " person\n" + choices.join("\n") : pasted);
  return list?.principal === "person" ? list : undefined;
}

export async function reviewInputs(list: McpReadList, binding: string | null, issue: boolean, issueTogether?: true) {
  // Submit literal arguments only for the first local review. Confirmation
  // carries a signed table of fingerprints, never another copy of the inputs.
  let fixedReadInputs: McpFixedReadInputs | undefined;
  let displayedInputs: string | undefined;
  if (binding !== null && issue) {
    if (binding.length > 1536 || !binding) return;
    try { fixedReadInputs = McpFixedReadInputs.parse(JSON.parse(binding)); }
    catch { return; }
    if (canonicalJson(fixedReadInputs) !== binding || fixedReadInputs.hashes.length !== list.rows.length ||
        fixedReadInputs.issueTogether !== issueTogether) return;
  } else if (binding) {
    fixedReadInputs = await mcpFixedReadInputs(binding, list.rows.map(r => r.name), crypto.randomUUID(), issueTogether);
    if (!fixedReadInputs) return;
    displayedInputs = JSON.stringify(JSON.parse(binding), null, 2);
  }
  return { fixedReadInputs, displayedInputs };
}

/** Run on preview and confirmation with the same evaluator as directory
 * and token exchange. Require every row and precisely its declared scopes. */
export async function reviewReads(
  store: Sql, actor: Candidate, offered: readonly Scope[], list: McpReadList, readGrantLimit?: number,
  key?: { fixedReadListDigest: string; expiresAt: number; fixedReadInputs?: McpFixedReadInputs; oncePerTool?: true },
  task?: { expiresAt: number; tickets: McpOAuthTickets },
) {
  const { org, parents, via } = actor;
  if (list.principal !== "person" || (key && via.kind !== "key")) return;
  const products = await productsById(store, org.id, mcpReadGroups(list).map(g => g.app));
  const apps = resolveReadList(list, await Promise.all(products.map(async p => ({
    id: p.id, protocolVersion: p.protocolVersion, tools: p.tools, binding: await mcpBinding(p),
    scopes: offered.filter(s => p.scopes.includes(s)),
  }))));
  if (!apps?.length) return;
  const scopes = [...new Set(apps.flatMap(a => a.scopes))].sort();
  if (!scopes.length || scopes.some(s => MCP_SPEND_SCOPES.includes(s))) return;
  const parsed = McpBoundary.safeParse({ version: 1, mode: "custom", graph: false, apps,
    ...(readGrantLimit !== undefined ? { readGrantLimit } : {}), ...key,
  });
  if (!parsed.success || parsed.data.mode !== "custom") return;
  if (!!task !== !!actor.ticketed || (task && (key || readGrantLimit !== undefined || via.kind !== "oauth"))) return;
  const approval = task && McpOAuthTicketApproval.safeParse({
    boundary: { ...parsed.data, expiresAt: task.expiresAt }, tickets: task.tickets,
  });
  if (approval && !approval.success) return;
  const access = approval && via.kind === "oauth"
    ? mcpAccess(parents, MCP_INHERIT, { ...via, approval: approval.data })
    : mcpAccess(parents, parsed.data, via);
  const current = await permitted(products, { kind: "person", scopes, org }, access);
  if (current.length !== apps.length || access.expired || access.graph) return;
  for (const app of apps) {
    const admitted = current.find(entry => entry.id === app.app);
    if (!admitted || canonicalJson(admitted.tools.map(t => t.name).sort()) !== canonicalJson(app.tools) ||
        canonicalJson(admitted.scopes.slice().sort()) !== canonicalJson(app.scopes)) return;
  }
  return { apps, scopes, access, boundary: parsed.data };
}
