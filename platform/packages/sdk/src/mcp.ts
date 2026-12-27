/**
 * Opt-in tools profile of MCP 2026-07-28. The old initialize handshake is a
 * separate wire format. A caller's chosen version never grants it anything.
 * Keep this module portable (Workers, stdio and SDK clients).
 */
import { CLIENT_TOOL_NAME, MCP_CATALOG_META, MCP_PROTOCOL_VERSIONS } from "@admetos/contracts/mcp-wire";
import { isObject } from "./json.js";

const version = "2026-07-28";
const revisions = Object.freeze([version, ...MCP_PROTOCOL_VERSIONS]);
const legacy = new Set<string>(MCP_PROTOCOL_VERSIONS);
const protocol = "io.modelcontextprotocol/protocolVersion";
const clientInfo = "io.modelcontextprotocol/clientInfo";
const clientCaps = "io.modelcontextprotocol/clientCapabilities";
const serverInfo = "io.modelcontextprotocol/serverInfo";
const capabilities = Object.freeze({ extensions: Object.freeze({
  [MCP_CATALOG_META]: Object.freeze({ catalogVersion: 1 }),
}) });
type Identity = { name: string; version: string };
export type McpToolsMethod = "server/discover" | "tools/list" | "tools/call";
type Fields = Record<string, unknown>;

interface Rejection {
  readonly kind: "reject";
  readonly status: 400 | 404;
  readonly error: { code: number; message: string; data?: Fields };
}

/** Undefined leaves the existing handshake profile in charge. */
export type McpReview = { readonly kind: "accept"; readonly method: McpToolsMethod } | Rejection | undefined;

function reject(code: number, message: string, data?: Fields): Rejection {
  return { kind: "reject", status: code === -32601 ? 404 : 400, error: { code, message, ...(data && { data }) } };
}
const invalid = () => reject(-32602, "Invalid per-request metadata or arguments");
const mismatch = () => reject(-32020, "Missing or inconsistent MCP headers");

function modernHeaders(headers: Headers): boolean {
  const requested = headers.get("mcp-protocol-version");
  if (requested !== null && !legacy.has(requested)) return true;
  for (const key of headers.keys()) {
    if (key === "mcp-method" || key === "mcp-name" || key.startsWith("mcp-param-")) return true;
  }
  return false;
}

// Compare decoded header values to the exact body. Never choose a target
// from a header. Reject partial, ambiguous or non-canonical encodings.
function sameName(value: string | null, target: unknown): boolean {
  if (!value || typeof target !== "string" || !/^[\x20-\x7e\t]+$/.test(value)) return false;
  if (!value.startsWith("=?base64?") || !value.endsWith("?=")) return value === target;
  const encoded = value.slice(9, -2);
  try {
    const raw = atob(encoded);
    if (btoa(raw) !== encoded) return false;
    const bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) === target;
  } catch { return false; }
}

/**
 * Review a decoded *request*. Notifications have no reply or tool action.
 * Supplying headers selects the HTTP binding and makes its mirrors mandatory.
 * Pass the original body to the ordinary authentication and policy path.
 */
function inspect(request: unknown, headers?: Headers): McpReview {
  const msg = isObject(request) ? request : {};
  const params = isObject(msg.params) ? msg.params : {};
  const meta = isObject(params._meta) ? params._meta : {};
  const { id, method } = msg;
  if (method !== "server/discover" && !(protocol in meta) && !(clientCaps in meta) &&
      !(headers && modernHeaders(headers))) return;
  if (msg.jsonrpc !== "2.0" || typeof method !== "string" || "result" in msg || "error" in msg ||
      !(typeof id === "string" && id.length <= 256) && !Number.isSafeInteger(id)) {
    return reject(-32600, "Invalid request");
  }
  const revision = meta[protocol];
  if (typeof revision !== "string" || !revision || revision.length > 64) return invalid();
  if (headers) {
    const name = headers.get("mcp-name");
    if (headers.get("mcp-protocol-version") !== revision || headers.get("mcp-method") !== method ||
        !/^[\x21-\x7e]+$/.test(method)) return mismatch();
    const source = method === "tools/call" || method === "prompts/get" ? params.name
      : method === "resources/read" ? params.uri : undefined;
    if (source !== undefined ? !sameName(name, source) : name !== null) return mismatch();
    // This profile does not advertise parameter headers.
    for (const k of headers.keys()) if (k.startsWith("mcp-param-")) return mismatch();
  }
  if (revision !== version) {
    // Handshake revisions cannot be negotiated by putting them in a modern envelope.
    if (legacy.has(revision)) return invalid();
    return reject(-32022, "Unsupported protocol version", { requested: revision, supported: revisions });
  }
  const info = meta[clientInfo];
  if (!isObject(meta[clientCaps]) || (info !== undefined && (!isObject(info) ||
      typeof info.name !== "string" || typeof info.version !== "string"))) return invalid();
  if (method !== "server/discover" && method !== "tools/list" && method !== "tools/call") {
    return reject(-32601, "Method not found");
  }
  // No multi-round-trip, task or continuation support. An unsolicited retry
  // must never be interpreted as a new command.
  if ("inputResponses" in params || "requestState" in params || "task" in params) return invalid();
  if (method === "tools/list" && "cursor" in params && typeof params.cursor !== "string") return invalid();
  if (method === "tools/call" && (typeof params.name !== "string" || !params.name ||
      ("arguments" in params && !isObject(params.arguments)))) return invalid();
  if (method === "tools/call" && params.name === "admetos_describe" && MCP_CATALOG_META in meta) {
    const extensions = meta[clientCaps].extensions;
    const catalog = isObject(extensions) ? extensions[MCP_CATALOG_META] : undefined;
    if (!isObject(catalog) || catalog.catalogVersion !== 1) {
      return reject(-32021, "Catalog selection requires catalog version 1", { requiredCapabilities: capabilities });
    }
  }
  return { kind: "accept", method };
}

/** No mirrored parameter values in this profile, including nested schemas. */
function supports(inputSchema: unknown): boolean {
  const pending = [inputSchema];
  const seen = new Set<object>();
  while (pending.length) {
    const item = pending.pop();
    if (!item || typeof item !== "object" || seen.has(item)) continue;
    seen.add(item);
    if (Object.hasOwn(item, "x-mcp-header")) return false;
    for (const v of Object.values(item)) if (v && typeof v === "object") pending.push(v);
  }
  return true;
}

function complete(method: McpToolsMethod, info: Identity, body: unknown): Fields {
  if (!isObject(body) || (body.resultType !== undefined && body.resultType !== "complete")) {
    throw new TypeError("Invalid or incomplete MCP tool result");
  }
  const meta = isObject(body._meta) ? body._meta : {};
  return {
    ...body, resultType: "complete", _meta: { ...meta, [serverInfo]: info },
    ...(method === "server/discover" ? { supportedVersions: revisions } : {}),
    ...(method !== "tools/call" ? { ttlMs: 0, cacheScope: "private" } : {}),
  };
}

/** Build the exact per-request fields for Admetos tool names (already restricted to header-safe ASCII). */
function mirrors(method: McpToolsMethod, params: Fields): Record<string, string> {
  const headers: Record<string, string> = { "mcp-protocol-version": version, "mcp-method": method };
  if (method === "tools/call") {
    if (typeof params.name !== "string" || !CLIENT_TOOL_NAME.test(params.name)) {
      throw new TypeError("Expected a portable Admetos tool name");
    }
    headers["mcp-name"] = params.name;
  }
  return headers;
}

function outbound(method: McpToolsMethod, info: Identity, params: Fields) {
  const meta = isObject(params._meta) ? params._meta : {};
  return { headers: mirrors(method, params), params: { ...params, _meta: {
    ...meta, [protocol]: version, [clientInfo]: info, [clientCaps]: capabilities,
  } } };
}

/** Map only gateway decisions. Applications cannot report revision failures for the gateway. */
function policyCode(code: number): number {
  if (code === -32029 || code === -32030 || code === -32031) return -code;
  return code;
}

function applicationError(error: { code: number; message: string; data?: unknown }) {
  const data = isObject(error.data) ? error.data : error.data === undefined ? {} : { value: error.data };
  const meta = "_meta" in data && isObject(data._meta) ? data._meta : {};
  return { code: 32032, message: error.message, data: {
    ...data, _meta: { ...meta, "com.admetos/application-code": error.code },
  } };
}

/** Pass to an app, gateway or local host to accept the per-request revision as well as the handshake revisions. */
export const mcp20260728 = Object.freeze({
  version, headers: Object.freeze(["mcp-method", "mcp-name"]),
  modernHeaders, inspect, supports, complete, mirrors, outbound, policyCode, applicationError,
});
