import { z } from "zod";
import { AgentTokenClaims, AGENT_AUTHORITY_APP, AGENT_TOKEN_TTL_SECONDS } from "./tokens.js";
import { MCP_STATELESS_VERSION, federatedToolName } from "./mcp.js";
import { Slug } from "./ids.js";
import { admitsReadTicket, Sha256Ref, ToolName, type ToolPolicyDeclaration } from "./policy.js";
import { mcpBinding, type McpProduct } from "./mcp-access.js";
import { mcpDigest } from "./mcp-digest.js";
import {
  type McpReadRow, MCP_READ_LIST_APPS, MCP_READ_LIST_LIMIT, formatMcpReadList, isMcpReadScope, mcpReadGroups, mcpReadRow, parseMcpReadList,
} from "./mcp-read-list.js";
import { McpFixedReadInputs } from "./mcp-read-inputs.js";

/** Only the private gateway/issuer pair understands this access token.
 * Older services must reject its audience, even if some scopes match. */
export const MCP_AGENT_READ_AUDIENCE = "urn:admetos:mcp:agent-reads";
export const MCP_AGENT_READ_TOKEN_BYTES = 8192;
const slots = z.array(z.number().int().min(0).max(499)).min(1).max(MCP_READ_LIST_LIMIT)
  .refine(a => a.every((v, i) => i === 0 || v > a[i - 1]!));
const product = z.strictObject({ app: Slug.refine(s => s !== "admetos"), binding: Sha256Ref, slots });
export const McpAgentReadGrant = z.strictObject({
  v: z.literal(1),
  digest: Sha256Ref,
  apps: z.array(product).min(1).max(MCP_READ_LIST_APPS).refine(a =>
    a.every(({ app }, i) => i === 0 || app > a[i - 1]!.app)),
  inputs: McpFixedReadInputs.optional(),
  /** At most one product call ticket per selected input in this run. */
  oncePerTool: z.literal(true).optional(),
}).refine(g => {
  const n = g.apps.reduce((sum, a) => sum + a.slots.length, 0);
  return n <= MCP_READ_LIST_LIMIT && (!g.oncePerTool || !!g.inputs) && (!g.inputs || g.inputs.hashes.length === n) &&
    (!g.inputs?.issueTogether || g.oncePerTool === true);
});
export type McpAgentReadGrant = z.infer<typeof McpAgentReadGrant>;

/** Reject any change in canonical spelling or principal on the wire.
 * The SDK can normalize a reviewed list before it sends the request. */
export function mcpAgentReadPlan(text: string) {
  const list = parseMcpReadList(text);
  if (!list || list.principal !== "agent" || formatMcpReadList(list) !== text) return;
  const groups = mcpReadGroups(list);
  return { groups, rows: list.rows, scopes: [...new Set(groups.flatMap(a => a.scopes))].sort() };
}

// The OAuth form has a 16 KiB budget, including URL escaping and the
// agent identity. Even 64 maximum names with all 13 reviewed scopes
// fit with one sorted scope table. Codes are local to this one form.
const head = "admetos.agent-reads/v1";
const alphabet = "abcdefghijklmnopqrstuvwxyz";
const maxWire = 12 * 1024;
export function packMcpAgentReads(text: string) {
  const plan = mcpAgentReadPlan(text);
  if (!plan || plan.scopes.length > alphabet.length) throw TypeError("Expected a canonical agent read list");
  const rows = plan.rows.map(row => row.name + " " + row.scopes.map(s => alphabet[plan.scopes.indexOf(s)]).join(""));
  const wire = [head + " " + plan.scopes.join(" "), ...rows, ""].join("\n");
  if (wire.length > maxWire) throw TypeError("Agent read selection too large");
  return wire;
}

export function unpackMcpAgentReads(wire: string) {
  if (typeof wire !== "string" || wire.length > maxWire || !wire.endsWith("\n")) return;
  const lines = wire.slice(0, -1).split("\n");
  const [version, ...table] = lines.shift()!.split(" ");
  if (version !== head || table.length > alphabet.length || !table.every(isMcpReadScope) ||
      lines.length < 1 || lines.length > MCP_READ_LIST_LIMIT) return;
  const rows: McpReadRow[] = [];
  for (const line of lines) {
    const [name, codes] = line.split(" ");
    if (!name || !codes || codes.length > table.length) return;
    const scopes: McpReadRow["scopes"] = [];
    for (const key of codes) {
      const scope = table[alphabet.indexOf(key)];
      if (!scope || !isMcpReadScope(scope)) return;
      scopes.push(scope);
    }
    rows.push({ name, scopes });
  }
  try {
    const text = formatMcpReadList({ principal: "agent", rows });
    if (packMcpAgentReads(text) === wire) return text;
  } catch { return; }
}

export function mcpAgentReadDigest(text: string, grant: Pick<McpAgentReadGrant, "apps" | "inputs" | "oncePerTool">) {
  return mcpDigest(["admetos.agent-reads/v1", text, grant.apps, grant.inputs ?? null,
    ...(grant.oncePerTool ? ["once-per-tool"] : [])]);
}

function orderedTools(app: McpProduct) {
  if (app.protocolVersion !== MCP_STATELESS_VERSION || !app.tools.length || app.tools.length > 500 || app.id === "admetos" ||
      new Set(app.tools.map(t => t.name)).size !== app.tools.length ||
      app.tools.some(t => !ToolName.safeParse(t.name).success || !t.access?.principals.length || !t.access.scopes.length)) return;
  return [...app.tools].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

/** Private issuer only. Caller must ALSO check current workspace and agent
 * limits, including any requirement for an individual selection. */
export async function bindMcpAgentReads(text: string, products: readonly McpProduct[], fixed?: McpFixedReadInputs, oncePerTool?: true) {
  const plan = mcpAgentReadPlan(text);
  if (!plan || products.length !== plan.groups.length) return;
  const inputs = fixed === undefined ? undefined : McpFixedReadInputs.safeParse(fixed).data;
  if ((fixed !== undefined && (!inputs || inputs.hashes.length !== plan.rows.length)) ||
      (inputs?.issueTogether && oncePerTool !== true) || (oncePerTool !== undefined && (oncePerTool !== true || !inputs))) return;
  const requested = new Map(plan.rows.map(r => [r.name, r.scopes.join(" ")]));
  const apps: McpAgentReadGrant["apps"] = [];
  for (const group of plan.groups) {
    const app = products.find(p => p.id === group.app);
    if (!app || !group.scopes.every(s => app.scopes.includes(s) && app.agentScopes?.includes(s))) return;
    const ordered = orderedTools(app);
    if (!ordered) return;
    const selected: number[] = [];
    for (const [i, tool] of ordered.entries()) {
      const name = federatedToolName(app.id, tool.name);
      if (!requested.has(name)) continue;
      const row = mcpReadRow(app.id, tool, "agent");
      if (!row || row.scopes.join(" ") !== requested.get(name) ||
          !admitsReadTicket(tool.readTicket, oncePerTool === true, !!inputs)) return;
      selected.push(i);
    }
    if (selected.length !== group.tools.length) return;
    apps.push({ app: app.id, binding: await mcpBinding(app), slots: selected });
  }
  return McpAgentReadGrant.parse({ v: 1, apps, ...(inputs && { inputs }), ...(oncePerTool && { oncePerTool }),
    digest: await mcpAgentReadDigest(text, { apps, inputs, oncePerTool }) });
}

/** Strict inner profile after signature verification. A run must never
 * be read as a generic agent, session, delegated or product ticket. */
const keys = new Set(["iss", "sub", "aud", "iat", "exp", "jti", "client_id", "app", "scope", "org", "agent", "admetos_agent_reads"]);
export function mcpAgentReadClaims(payload: Record<string, unknown>, now = Math.floor(Date.now() / 1000)) {
  if (payload.aud !== MCP_AGENT_READ_AUDIENCE || payload.app !== AGENT_AUTHORITY_APP ||
      Object.keys(payload).some(k => !keys.has(k))) return;
  const agent = AgentTokenClaims.safeParse(payload).data;
  const grant = McpAgentReadGrant.safeParse(payload.admetos_agent_reads).data;
  if (!agent || !grant || (grant.oncePerTool && !/^[A-Za-z0-9]{32}$/.test(agent.jti)) ||
      Object.keys(payload.org as object).some(k => !["id", "slug", "name", "role"].includes(k)) ||
      Object.keys(payload.agent as object).some(k => !["id", "name"].includes(k)) ||
      !Number.isSafeInteger(now) || agent.iat > now || agent.exp <= now ||
      agent.exp - agent.iat > AGENT_TOKEN_TTL_SECONDS) return;
  const scopes = agent.scope.split(" ");
  if (!scopes.every((s, i) => isMcpReadScope(s) && (!i || s > scopes[i - 1]!))) return;
  return { ...agent, aud: MCP_AGENT_READ_AUDIENCE, admetos_agent_reads: grant };
}

/** One immutable issuer snapshot. Offsets follow the *federated* name
 * order, which differs from app order if one slug prefixes another. */
export function mcpAgentReadIndex(input: McpAgentReadGrant) {
  const grant = McpAgentReadGrant.parse(input);
  let offset = 0;
  const index = new Map([...grant.apps].sort((a, b) => a.app + "_" < b.app + "_" ? -1 : 1).map(a => {
    const item = { ...a, offset };
    offset += a.slots.length;
    return [a.app, item] as const;
  }));
  const proofs = grant.inputs && new Map<string, number>();
  return {
    apps: grant.apps.map(a => a.app), inputs: grant.inputs, oncePerTool: grant.oncePerTool,
    binding(app: string) { return index.get(app)?.binding; },
    // Only after matching the full installation binding.
    select(app: McpProduct) {
      const item = index.get(app.id);
      if (!item) return;
      const ordered = orderedTools(app);
      if (!ordered) return;
      const selected = new Set<ToolPolicyDeclaration>();
      for (const [i, slot] of item.slots.entries()) {
        const tool = ordered[slot];
        const row = tool && mcpReadRow(app.id, tool, "agent");
        if (!row || !tool || !row.scopes.every(s => app.scopes.includes(s) && app.agentScopes?.includes(s))) return;
        proofs?.set(row.name, item.offset + i);
        selected.add(tool);
      }
      return selected;
    },
    proofPosition(name: string) { return proofs?.get(name) ?? -1; },
  };
}
export type McpAgentReadIndex = ReturnType<typeof mcpAgentReadIndex>;
