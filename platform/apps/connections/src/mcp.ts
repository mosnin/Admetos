import {
  ETAG_META,
  IF_MATCH_META,
  strongEtag,
  CONNECTIONS_CATALOG,
  MCP_TOOL_SCOPES_META,
  providerToolSlug,
  SLACK_HISTORY_TOOL,
  slackHistoryInputSchema,
  type CatalogTool,
  type ConnectionPrincipal,
  isDirectToolkit,
  providerRunnable,
  type CatalogToolkit,
} from "@admetos/contracts";
import { providerShapes, SCHEMA_DEADLINE_MS } from "./mcp-schemas.js";
import { executeTool, type Core } from "./service.js";
import { connectorFor } from "./direct.js";
import { availableToolkits } from "./store.js";
export { forgetSchemas } from "./mcp-schemas.js";


/**
 * The service's MCP endpoint (Streamable HTTP, JSON answers), which the org's
 * gateway federates as `connections_<tool>` (ADR 0012, 0035). It answers a
 * person's exchanged token or an agent token for this app, and lists only the
 * declared catalog tools of toolkits that principal may use now. Policy is
 * the gateway's (ADR 0025): every call that reaches here was allowed there.
 */
export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
const SERVER_INFO = { name: "admetos-connections", version: "0.1.0" };

type Json = Record<string, unknown>;

export interface McpCaller {
  orgId: string;
  principal: ConnectionPrincipal;
  scopes: string[];
}

function annotations(t: CatalogTool) {
  return {
    readOnlyHint: t.effect === "read",
    destructiveHint: t.effect === "destructive" || t.effect === "external",
    openWorldHint: true,
  };
}

/** Render reviewed definitions only. The product owns descriptions and
 * effects. A provider can supply the input schema of a known tool. */
export function listedToolkit(k: CatalogToolkit, direct: boolean, shapes: ReadonlyMap<string, Json>, selection?: ReadonlySet<string>): Json[] {
  const out: Json[] = [];
  for (const t of k.tools) {
    if (selection && !selection.has(t.name)) continue;
    if (!direct && isDirectToolkit(k.slug) && !providerRunnable(k.slug, t.name)) continue;
    const slug = providerToolSlug(t.name);
    const schema = slug === SLACK_HISTORY_TOOL ? slackHistoryInputSchema() : direct ? t.inputSchema : shapes.get(slug);
    if (!schema) continue;
    out.push({
      name: t.name,
      title: `${k.name}: ${t.description.replace(/\.$/, "")}`,
      description: t.maxCredits ? `${t.description} Paid from the workspace wallet, at most ${t.maxCredits} credits a call.` : t.description,
      inputSchema: schema,
      annotations: annotations(t),
      _meta: { [MCP_TOOL_SCOPES_META]: ["connections:use"] },
    });
  }
  return out;
}

/** Evaluate current product grants on every list. Load provider schemas
 * four at a time under one deadline, preserving the catalog order. */
export async function listTools(core: Core, caller: McpCaller, selection?: ReadonlySet<string>): Promise<Json[]> {
  if (selection?.size === 0) return [];
  const { links, instant } = await availableToolkits(core.db, caller.orgId, caller.principal);
  const deadline = AbortSignal.timeout(SCHEMA_DEADLINE_MS);
  const tools: Json[][] = [];
  let index = 0;
  async function load() {
    for (;;) {
      const i = index++;
      const k = CONNECTIONS_CATALOG[i];
      if (!k) return;
      // Do not contact a provider or populate its metadata cache when
      // no eligible, issuer-selected tool could use this toolkit.
      if (selection && !k.tools.some(t => selection.has(t.name))) continue;
      const direct = links.get(k.slug);
      if (k.kind === "instant" ? !instant || !core.wallet : direct === undefined) continue;
      if (direct ? !connectorFor(core.direct, k.slug) : !core.provider) continue;
      tools[i] = listedToolkit(k, !!direct, direct ? new Map() : await providerShapes(core, k, deadline), selection);
    }
  }
  await Promise.all(Array.from({ length: 4 }, load));
  return tools.flat();
}

/** One JSON-RPC message in, one answer out (null for a notification). */
export async function handleRpc(core: Core, caller: McpCaller, msg: unknown, selection?: ReadonlySet<string>): Promise<Json | null> {
  if (!msg || typeof msg !== "object" || (msg as Json).jsonrpc !== "2.0" || typeof (msg as Json).method !== "string") {
    return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "invalid request" } };
  }
  const { id, method } = msg as { id?: unknown; method: string };
  const params = ((msg as Json).params ?? {}) as Json;
  if (id === undefined) return null;
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const error = (code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });

  switch (method) {
    case "initialize": {
      const asked = params.protocolVersion;
      const protocolVersion = (PROTOCOL_VERSIONS as readonly unknown[]).includes(asked) ? asked : PROTOCOL_VERSIONS[0];
      return reply({ protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO });
    }
    case "ping":
      return reply({});
    case "tools/list":
      if (!caller.scopes.includes("connections:read") && !caller.scopes.includes("connections:use")) return reply({ tools: [] });
      return reply({ tools: await listTools(core, caller, selection) });
    case "tools/call": {
      if (!caller.scopes.includes("connections:use")) return error(-32001, "missing scope connections:use");
      const name = params.name;
      const args = params.arguments ?? {};
      if (typeof name !== "string" || !args || typeof args !== "object" || Array.isArray(args)) return error(-32602, "name and an arguments object are required");
      // The gateway's conditional write (ADR 0032): a strong tag only, and only the gateway's key.
      const callMeta = params._meta && typeof params._meta === "object" ? (params._meta as Json) : {};
      const tag = strongEtag(callMeta[IF_MATCH_META]);
      const r = await executeTool(core, { orgId: caller.orgId, app: "mcp", principal: caller.principal, catalogOnly: true }, { tool: name, arguments: args as Json, ...(tag ? { ifMatch: tag } : {}) });
      const body = r.ok ? { data: r.data, receipt: r.receipt } : { error: r.error, receipt: r.receipt };
      return reply({
        content: [{ type: "text", text: JSON.stringify(body) }],
        structuredContent: body,
        isError: !r.ok,
        _meta: { "com.admetos/receipt": r.receipt, ...(r.credits !== undefined ? { "com.admetos/credits": r.credits } : {}), ...(r.etag ? { [ETAG_META]: r.etag } : {}) },
      });
    }
    default:
      return error(-32601, `method ${method} not found`);
  }
}
