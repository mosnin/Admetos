import {
  ETAG_META,
  IF_MATCH_META,
  strongEtag,
  CONNECTIONS_CATALOG,
  MCP_TOOL_SCOPES_META,
  mayUse,
  providerToolSlug,
  SLACK_HISTORY_TOOL,
  slackHistoryInputSchema,
  type CatalogTool,
  type ConnectionPrincipal,
  type ToolSchema,
} from "@admetos/contracts";
import { createLogger, errorFields } from "@admetos/sdk/trace";
import { executeTool, type Core } from "./service.js";
import { connectorFor } from "./direct.js";
import { instantEnabled, listConnections } from "./store.js";

const log = createLogger("connections");

/**
 * The service's MCP endpoint (Streamable HTTP, JSON answers), which the org's
 * gateway federates as `connections_<tool>` (ADR 0012, 0035). It answers a
 * person's exchanged token or an agent token for this app, and lists only the
 * declared catalog tools of toolkits that principal may use now. Policy is
 * the gateway's (ADR 0025): every call that reaches here was allowed there.
 */
export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
const SERVER_INFO = { name: "admetos-connections", version: "0.1.0" };
const SCHEMA_TTL_MS = 10 * 60 * 1000;

type Json = Record<string, unknown>;

export interface McpCaller {
  orgId: string;
  principal: ConnectionPrincipal;
  scopes: string[];
}

// Input schemas per toolkit, per isolate: the provider's answer for a few minutes.
const schemas = new Map<string, { at: number; tools: Map<string, ToolSchema> }>();

async function schemasFor(core: Core, toolkit: string): Promise<Map<string, ToolSchema>> {
  const cached = schemas.get(toolkit);
  if (cached && core.now() - cached.at < SCHEMA_TTL_MS) return cached.tools;
  const tools = new Map<string, ToolSchema>();
  try {
    for (const t of (await core.provider?.listTools(toolkit)) ?? []) tools.set(t.slug, t);
    schemas.set(toolkit, { at: core.now(), tools });
  } catch (err) {
    log.warn("listing provider tools failed", { toolkit, ...errorFields(err) });
  }
  return tools;
}

/** Forget cached schemas (tests). */
export function forgetSchemas(): void {
  schemas.clear();
}

function annotations(t: CatalogTool) {
  return {
    readOnlyHint: t.effect === "read",
    destructiveHint: t.effect === "destructive" || t.effect === "external",
    openWorldHint: true,
  };
}

/** The declared tools this caller may use now. */
export async function listTools(core: Core, caller: McpCaller): Promise<Json[]> {
  const connections = await listConnections(core.db, caller.orgId);
  const instant = await instantEnabled(core.db, caller.orgId);
  const out: Json[] = [];
  for (const k of CONNECTIONS_CATALOG) {
    const usable = k.kind === "instant" ? instant : connections.some((c) => c.toolkit === k.slug && mayUse(c, caller.principal));
    if (!usable) continue;
    const direct = k.via === "direct" && !!connectorFor(core.direct, k.slug);
    const provided = direct ? new Map<string, ToolSchema>() : await schemasFor(core, k.slug);
    for (const t of k.tools) {
      const slug = providerToolSlug(t.name);
      // A tool whose arguments Admetos pins advertises exactly what it accepts (ADR 0069), never the provider's wider schema.
      const schema = (slug === SLACK_HISTORY_TOOL ? slackHistoryInputSchema() : undefined) ?? (direct ? t.inputSchema : undefined) ?? provided.get(slug)?.inputSchema ?? { type: "object" };
      out.push({
        name: t.name,
        title: `${k.name}: ${t.description.replace(/\.$/, "")}`,
        description: t.maxCredits ? `${t.description} Paid from the workspace wallet, at most ${t.maxCredits} credits a call.` : t.description,
        inputSchema: schema,
        annotations: annotations(t),
        _meta: { [MCP_TOOL_SCOPES_META]: ["connections:use"] },
      });
    }
  }
  return out;
}

/** One JSON-RPC message in, one answer out (null for a notification). */
export async function handleRpc(core: Core, caller: McpCaller, msg: unknown): Promise<Json | null> {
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
      return reply({ tools: await listTools(core, caller) });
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
