import { sql } from "kysely";
import {
  AGENT_AUTHORITY_APP, AGENT_TOKEN_GRANT, AGENT_TOKEN_TTL_SECONDS, MCP_AGENT_READ_AUDIENCE,
  McpFixedReadInputs, bindMcpAgentReads, mcpAgentReadPlan, unpackMcpAgentReads, type OrgClaim,
} from "@admetos/contracts";
import { INSTALLATION_STATUS, list } from "./installations.js";
import type { Sql } from "./limits.js";
import { readPrincipalState, resolveLimits } from "./mcp-boundaries.js";
import { permitted, productsAtSnapshot } from "./mcp-directory.js";
import { AGENT_AUTHORITY_SCOPE, AGENT_STATUS } from "./agent-authority.js";
import { agentReadClient } from "./mcp-identity.js";

const required = ["grant_type", "org", "agent_id", "agent_name", "resource", "admetos_reads"];
const fields = new Set([...required, "admetos_ttl", "admetos_inputs", "admetos_once_per_tool"]);

/** This profile has exactly one Basic-authenticated client, one audience
 * and no scope parameter. Reject duplicates before any form normalization. */
export function validAgentReadForm(form: URLSearchParams) {
  if (!form.getAll("resource").includes(MCP_AGENT_READ_AUDIENCE) &&
      !["admetos_reads", "admetos_ttl", "admetos_inputs", "admetos_once_per_tool"].some(key => form.has(key))) return true;
  const keys = new Set(form.keys());
  return keys.size === form.size && required.every(key => keys.has(key)) &&
    [...keys].every(key => fields.has(key)) && form.get("grant_type") === AGENT_TOKEN_GRANT &&
    form.get("resource") === MCP_AGENT_READ_AUDIENCE;
}

function parseRequest(body: Record<string, unknown>) {
  if (body.resource !== MCP_AGENT_READ_AUDIENCE || body.grant_type !== AGENT_TOKEN_GRANT ||
      Object.keys(body).some(k => !fields.has(k)) || typeof body.admetos_reads !== "string") return;
  const text = unpackMcpAgentReads(body.admetos_reads);
  if (!text) return;
  const plan = mcpAgentReadPlan(text);
  if (!plan) return;
  const seconds = body.admetos_ttl === undefined ? String(AGENT_TOKEN_TTL_SECONDS) : body.admetos_ttl;
  if (typeof seconds !== "string" || !/^[1-9][0-9]{0,2}$/.test(seconds) || Number(seconds) > AGENT_TOKEN_TTL_SECONDS) return;
  const raw = body.admetos_inputs;
  let inputs: McpFixedReadInputs | undefined;
  if (raw !== undefined) {
    if (typeof raw !== "string" || raw.length > 1024) return;
    try { inputs = McpFixedReadInputs.parse(JSON.parse(raw)); } catch { return; }
    if (inputs.hashes.length !== plan.rows.length || JSON.stringify(inputs) !== raw) return;
  }
  if (inputs?.issueTogether && body.admetos_once_per_tool !== "1") return;
  if (body.admetos_once_per_tool !== undefined && (body.admetos_once_per_tool !== "1" || !inputs)) return;
  return { plan, text, inputs, ttl: Number(seconds), once: body.admetos_once_per_tool === "1" ? true as const : undefined };
}

/** Check the whole request before binding a new agent or renaming an old
 * one. The unique principal key still arbitrates concurrent first use.
 * Every later listing and exchange requires a real, live principal. */
export async function prepareAgentReads(
  db: Sql, body: Record<string, unknown>, org: OrgClaim, clientId: string,
  agent: { id: string; name: string },
) {
  const request = parseRequest(body);
  if (!request) return;
  const { plan, text, inputs } = request;
  const apps = plan.groups.map(g => g.app);
  const query = sql<{ scopes: string }>`
    select inst.scopes from organization org
    ${agentReadClient(clientId)}
    join "appInstallation" inst on inst."organizationId" = org.id and inst."appId" = ${AGENT_AUTHORITY_APP}
      and inst.status = ${INSTALLATION_STATUS.active}
    left join "agentPrincipal" p on p."agentId" = ${agent.id}
    where org.id = ${org.id} and org.slug = ${org.slug} and org.name = ${org.name}
      and (p.id is null or (p."organizationId" = org.id and p."appId" = ${AGENT_AUTHORITY_APP}
        and p.status = ${AGENT_STATUS.active})) limit 2`;
  const state = await readPrincipalState(db, query, org.id, { kind: "agent", agentId: agent.id }, apps, undefined, true);
  if (!state || !list(state.identity.scopes).includes(AGENT_AUTHORITY_SCOPE)) return;
  const products = productsAtSnapshot(org.id, apps, state.limits.products);
  const reads = await bindMcpAgentReads(text, products, inputs, request.once);
  if (!reads) return;
  const now = Math.floor(Date.now() / 1000);
  const actor = { kind: "agent" as const, agentId: agent.id, name: agent.name, org, clientId,
    app: AGENT_AUTHORITY_APP, scopes: plan.scopes, reads, exp: now + request.ttl };
  const access = resolveLimits(actor, state.limits);
  const entries = await permitted(products, actor, access);
  // No partial issuance. Even a single removed read invalidates the request.
  if (access.expired || !plan.groups.every(group => {
    const entry = entries.find(e => e.id === group.app);
    return entry?.restricted && entry.tools.length === group.tools.length &&
      entry.tools.every(t => group.tools.includes(t.name)) && group.scopes.every(s => entry.scopes.includes(s));
  })) return;
  const expires = Math.min(actor.exp, access.expiresAt ?? Infinity);
  return { reads, scopes: plan.scopes, expires, count: plan.rows.length };
}
