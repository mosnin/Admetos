import { openDirectory } from "./mcp-directory-wire.js";
export { MCP_DIRECTORY_ACCEPT, MCP_DIRECTORY_TYPE, encodeMcpDirectory } from "./mcp-directory-wire.js";
import { openResolution, openTicketResolution } from "./mcp-resolution-wire.js";
import { openGroupGrants } from "./mcp-group-wire.js";
export { encodeMcpGroupGrants } from "./mcp-group-wire.js";
export { encodeMcpReadResolution, encodeMcpTicketResolution, MAX_RESOLUTION_WIRE } from "./mcp-resolution-wire.js";
import { productAdapter } from "./mcp-context.js";
export { productAdapter };
import { MCP_CATALOG_PAGE_BYTES, MCP_COMMAND_STATUS, MCP_PROTOCOL_VERSIONS, MCP_STATELESS_VERSION } from "@admetos/contracts";

/**
 * Streamable HTTP boundary (ADR 0079). Count wire bytes before decoding,
 * including chunked bodies. Stop an SSE response as soon as its matching
 * final event arrives, even if the server keeps the socket open.
 */
export const MAX_REQUEST_BYTES = 1024 * 1024;
export const MAX_RESPONSE_BYTES = 4 * MAX_REQUEST_BYTES;
export const MAX_PRODUCT_LIST_BYTES = 2 * 1024 * 1024;
export const MAX_PRODUCT_TOOL_BYTES = 64 * 1024;
export const MAX_JSON_DEPTH = 64;

/** Schemas are data. A client must never need to dereference a remote
 * document or copy input arguments into transport headers. This is a
 * bounded structural check, not a JSON Schema interpreter. */
export function portableSchema(input: unknown): boolean {
  const visit = (v: unknown, depth: number): boolean => {
    if (depth > MAX_JSON_DEPTH || ++nodes > 16_384) return false;
    if (Array.isArray(v)) return v.every(item => visit(item, depth + 1));
    if (!record(v)) return true;
    for (const key of Object.keys(v)) {
      if (key === "x-mcp-header") return false;
      const child = v[key];
      if (key === "$ref" || key === "$dynamicRef" || key === "$recursiveRef") {
        if (typeof child !== "string" || !child.startsWith("#")) return false;
      }
      if (!visit(child, depth + 1)) return false;
    }
    return true;
  };
  let nodes = 0;
  return record(input) && visit(input, 0);
}

/** Check only root argument names and required presence. Semantic and
 * nested value validation always belongs to the product. Never evaluate
 * provider-supplied code, regular expressions or schema references. */
export function argumentNamesMatch(schema: unknown, args: unknown): boolean {
  if (!record(schema) || !record(args)) return false;
  const { properties, required } = schema;
  if (required !== undefined && (!Array.isArray(required) ||
    !required.every(key => typeof key === "string" && Object.hasOwn(args, key)))) return false;
  return schema.additionalProperties !== false || Object.keys(args).every(key => record(properties) && Object.hasOwn(properties, key));
}

export class TooLarge extends Error {}
export class TooDeep extends Error {}

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export async function* utf8Chunks(
  message: Pick<Request, "headers" | "body">,
  limit: number,
  signal?: AbortSignal,
  onBytes?: (bytes: number) => void,
): AsyncGenerator<string> {
  if (Number(message.headers.get("content-length")) > limit) {
    void message.body?.cancel().catch(() => undefined);
    throw new TooLarge("body too large");
  }
  if (!message.body) return;
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  const reader = message.body.getReader();
  const cancel = () => void reader.cancel().catch(() => undefined);
  let remaining = limit;
  let ended = false;
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) {
        ended = true;
        const tail = decoder.decode();
        if (tail) yield tail;
        return;
      }
      remaining -= value.byteLength;
      if (remaining < 0) throw new TooLarge("body too large");
      // Charge actual bytes before decoding. A refusal cancels the reader
      // through the same finally path as an abort or a local size limit.
      onBytes?.(value.byteLength);
      yield decoder.decode(value, { stream: true });
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    if (!ended) cancel();
    reader.releaseLock();
  }
}

/** JSON.parse checks the syntax. Bound recursion before any canonicalization,
 * scrubbing, signing or serialization walks the object. JSON numbers must
 * also survive conversion to a finite number. */
export function parseJson(text: string): unknown {
  const value: unknown = JSON.parse(text);
  function check(v: unknown, depth: number): void {
    if (v !== null && typeof v === "object") {
      if (depth >= MAX_JSON_DEPTH) throw new TooDeep("JSON too deep");
      if (Array.isArray(v)) {
        for (const e of v) check(e, depth + 1);
      } else {
        for (const k in v) if (Object.hasOwn(v, k)) check((v as Record<string, unknown>)[k], depth + 1);
      }
    } else if (typeof v === "number" && !Number.isFinite(v)) throw new SyntaxError("invalid number");
  }
  check(value, 0);
  return value;
}

/** Decode a negotiated private directory with independent wire and
 * expanded byte limits. The caller must apply the issuer schema. */
export async function readMcpDirectory(message: Pick<Response, "headers" | "body">, signal?: AbortSignal) {
  let text = "", length = 0;
  for await (const chunk of utf8Chunks(message, MCP_CATALOG_PAGE_BYTES, signal, n => length += n)) text += chunk;
  signal?.throwIfAborted();
  const { body, expanded } = openDirectory(text, length, parseJson);
  return { body, bytes: length, expanded };
}

export function decodeMcpReadResolution(value: string) {
  return openResolution(value, parseJson);
}

export function decodeMcpTicketResolution(value: string) {
  return openTicketResolution(value, parseJson);
}

export function decodeMcpGroupGrants(value: string) {
  return openGroupGrants(value, parseJson);
}

export async function readJson(message: Pick<Request, "headers" | "body">, limit = MAX_RESPONSE_BYTES, signal?: AbortSignal, onBytes?: (bytes: number) => void): Promise<unknown> {
  let text = "";
  for await (const part of utf8Chunks(message, limit, signal, onBytes)) text += part;
  return parseJson(text);
}

// SSE events terminate on a blank line. A CR split across chunks counts
// once, regardless of whether the next character is LF.
export async function* sseData(message: Response, limit: number, signal?: AbortSignal, onBytes?: (bytes: number) => void): AsyncGenerator<string> {
  let remainder = "";
  let cr = false;
  let data: string[] = [];
  for await (let chunk of utf8Chunks(message, limit, signal, onBytes)) {
    if (!chunk) continue;
    if (cr && chunk.startsWith("\n")) chunk = chunk.slice(1);
    cr = chunk.endsWith("\r");
    const lines = chunk.split(/\r\n?|\n/);
    lines[0] = remainder + lines[0]!;
    remainder = lines.pop()!;
    for (const line of lines) {
      if (!line) {
        if (data.length) yield data.join("\n");
        data = [];
      } else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
  }
  // Some older endpoints close immediately after the last data line.
  if (remainder.startsWith("data:")) data.push(remainder.slice(5).replace(/^ /, ""));
  if (data.length) yield data.join("\n");
}

const SUPPORTED = [MCP_STATELESS_VERSION, ...MCP_PROTOCOL_VERSIONS];
const PREFIX = "io.modelcontextprotocol/";
const VERSION = PREFIX + "protocolVersion";
const CAPABILITIES = PREFIX + "clientCapabilities";

export interface RpcMessage {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

function headerName(raw: string | null): string | null {
  if (raw === null || !raw.startsWith("=?base64?") || !raw.endsWith("?=")) return raw;
  try {
    const binary = atob(raw.slice(9, -2));
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(Uint8Array.from(binary, (ch) => ch.charCodeAt(0)));
  } catch {
    return null;
  }
}

/** Determine the era from the version, never clientInfo. No header is still
 * supported for initialize-era clients. No client metadata grants authority. */
export function protocol(headers: Headers, message: RpcMessage): "legacy" | "modern" | Response {
  const { id, method } = message;
  const params = record(message.params) ? message.params : {};
  const meta = record(params._meta) ? params._meta : {};
  const version = headers.get("mcp-protocol-version");
  const legacy = !version || (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(version);
  const error = (code: number, message: string, data?: unknown) =>
    Response.json({ jsonrpc: "2.0", id: id ?? null, error: { code, message, ...(data ? { data } : {}) } }, { status: 400 });
  const mismatch = () => error(-32020, "MCP headers must match the request body.");
  if (legacy && meta[VERSION] === undefined) {
    if (headers.has("mcp-method") && headers.get("mcp-method") !== method) return mismatch();
    if (headers.has("mcp-name") && headerName(headers.get("mcp-name")) !== (method === "resources/read" ? params.uri : params.name)) return mismatch();
    return "legacy";
  }
  if (version !== MCP_STATELESS_VERSION && !legacy) {
    return error(-32022, "Unsupported protocol version", { requested: version!.slice(0, 32), supported: SUPPORTED });
  }
  if (typeof meta[VERSION] !== "string" || !record(meta[CAPABILITIES])) {
    return error(-32602, "Include protocolVersion and clientCapabilities under io.modelcontextprotocol/ in params._meta.");
  }
  if (meta[VERSION] !== version || version !== MCP_STATELESS_VERSION || headers.get("mcp-method") !== method) return mismatch();
  const name = method === "resources/read" ? params.uri : method === "tools/call" || method === "prompts/get" ? params.name : undefined;
  if (name !== undefined || headers.has("mcp-name")) {
    if (typeof name !== "string" || name !== headerName(headers.get("mcp-name"))) return mismatch();
  }
  return "modern";
}

/** Discovery, lists and resource reads are authenticated. Never share a
 * workspace's catalog through an HTTP proxy or a client-side freshness hint. */
export function modernResult(method: string, result: Record<string, unknown>, serverInfo: { name: string; version: string; title?: string }): Record<string, unknown> {
  const meta = record(result._meta) ? result._meta : {};
  const cacheable = method === "server/discover" || method === "tools/list" || method === "prompts/list" ||
    method === "resources/list" || method === "resources/templates/list" || method === "resources/read" ||
    method === "skills/list" || method === "skills/get";
  return {
    ...result,
    resultType: "complete",
    ...(cacheable ? { ttlMs: 0, cacheScope: "private" } : {}),
    _meta: { ...meta, [PREFIX + "serverInfo"]: serverInfo },
  };
}

export function discover(instructions: string) {
  return { supportedVersions: SUPPORTED, capabilities: { tools: {} }, instructions };
}
/** The gateway owns the protocol fields. Construct these before signing
 * the exact request, including for approvals and conditional inverses. */
export function statelessParams<T extends Record<string, unknown>>(params: T, client = { name: "admetos-mcp-gateway", version: "1.0.0" }) {
  return { ...params, _meta: {
    ...(record(params._meta) ? params._meta : {}),
    [VERSION]: MCP_STATELESS_VERSION, [CAPABILITIES]: {},
    [PREFIX + "clientInfo"]: client,
  } };
}

/** Shared transport for first-party handlers that already have an identity,
 * a size-capped parsed request and product-specific rate limits. The domain
 * implementation remains responsible for ACLs, validation and effects. */
export async function productRpc(
  request: Request, raw: unknown, adapter: ReturnType<typeof productAdapter>,
  db: Parameters<typeof adapter.dispatch>[2], domain: (listing?: ReadonlySet<string>) => Promise<unknown>,
  inspect?: Parameters<typeof adapter.dispatch>[4],
): Promise<Response> {
  const msg = record(raw) ? raw : {};
  const handle = () => adapter.dispatch(request, msg, db, domain, inspect);
  const mode = protocol(request.headers, msg);
  if (mode instanceof Response) return mode;
  const headers = { "cache-control": "private, no-store" };
  if (mode === "legacy") {
    const reply = await handle();
    return reply ? Response.json(reply, { headers }) : new Response(null, { status: 202, headers });
  }
  const { id, method, params } = msg;
  const rpcId = typeof id === "string" || Number.isSafeInteger(id) ? id : null;
  const error = (code: number, message: string, status: number) =>
    Response.json({ jsonrpc: "2.0", id: rpcId, error: { code, message } }, { status, headers });
  if (msg.jsonrpc !== "2.0" || typeof method !== "string" || !record(params) || (id !== undefined && rpcId === null)) {
    return error(-32600, "Invalid request", 400);
  }
  if (id === undefined) return new Response(null, { status: 202, headers });
  if (method === "tools/call" && typeof params.name !== "string") return error(-32602, "Missing tool name", 400);
  if (method !== "tools/call" && method !== "tools/list" && method !== "server/discover" && method !== MCP_COMMAND_STATUS) {
    return error(-32601, "Method not found", 404);
  }
  const reply = method === "server/discover"
    ? { result: discover("Use the workspace gateway to discover and call authorized tools.") }
    : await handle();
  if (!record(reply)) return error(-32603, "Invalid product reply", 500);
  if (record(reply.error)) return Response.json(reply, { headers, status: reply.error.code === -32601 ? 404 : 400 });
  if (!record(reply.result)) return error(-32603, "Invalid product result", 500);
  const result = modernResult(method, reply.result, { name: adapter.name, version: "0.1.0" });
  const json = JSON.stringify({ jsonrpc: "2.0", id, result });
  if (new TextEncoder().encode(json).length > MAX_RESPONSE_BYTES) return error(-32603, "Product result too large", 500);
  return new Response(json, { headers: { ...headers, "content-type": "application/json" } });
}
