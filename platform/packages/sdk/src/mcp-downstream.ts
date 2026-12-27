/**
 * A minimal MCP client over Streamable HTTP, for the gateway's calls to an
 * app's MCP endpoint: initialize, then requests in that session. It sends
 * only the downstream token it is given, never follows a redirect (which
 * would carry the token elsewhere), and reads either a JSON body or the
 * response from an SSE stream.
 */

import { MCP_STATELESS_VERSION } from "@admetos/contracts";
import { statelessParams, MAX_RESPONSE_BYTES, parseJson, readJson, record, sseData, TooLarge } from "./mcp-wire.js";

export const DOWNSTREAM_PROTOCOL_VERSION = "2025-06-18";

/** The app answered with a JSON-RPC error; the gateway may pass it on. */
export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

/**
 * The app could not be reached or did not speak MCP. `maybeDelivered` says
 * whether the message may still have been handled: true when it was sent and
 * no usable answer came back (a timeout, a dropped connection, a 5xx, an
 * unreadable reply), false when the app provably turned it away first (a
 * redirect, or a 4xx other than 408).
 */
export class DownstreamError extends Error {
  constructor(
    message: string,
    readonly maybeDelivered = false,
    /** The HTTP status the app answered with, when it answered. */
    readonly status?: number,
  ) {
    super(message);
  }
}

export interface DownstreamSession {
  /**
   * `headers` go on this one request only, after the session's own, which they
   * never replace. `signal` is this request's deadline; without it the one the
   * session was opened with applies. A reused session (ADR 0049) always passes
   * the deadline of the call it serves.
   */
  request(method: string, params: Record<string, unknown>, headers?: Record<string, string>, signal?: AbortSignal, onBytes?: (bytes: number) => void): Promise<unknown>;
}

export async function openSession(doFetch: (url: string, init: RequestInit) => Promise<Response>, url: string, token: string, signal: AbortSignal, version?: typeof MCP_STATELESS_VERSION): Promise<DownstreamSession> {
  let id = 0;
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };

  async function post(message: Record<string, unknown>, extra?: Record<string, string>, deadline: AbortSignal = signal): Promise<Response> {
    let res: Response;
    try {
      res = await doFetch(url, { method: "POST", headers: { ...extra, ...headers }, body: JSON.stringify(message), redirect: "manual", signal: deadline });
    } catch (err) {
      throw new DownstreamError(deadline.aborted ? "timed out" : `unreachable: ${err instanceof Error ? err.message : String(err)}`, true);
    }
    if (!res.ok) void res.body?.cancel().catch(() => undefined);
    if (res.status >= 300 && res.status < 400) throw new DownstreamError(`redirected (${res.status}); not followed`);
    return res;
  }

  async function request(method: string, params: Record<string, unknown>, extra?: Record<string, string>, deadline?: AbortSignal, onBytes?: (bytes: number) => void): Promise<unknown> {
    const msgId = ++id;
    if (version === MCP_STATELESS_VERSION) {
      params = statelessParams(params);
      extra = { ...extra, "mcp-protocol-version": version, "mcp-method": method,
        ...(method === "tools/call" && typeof params.name === "string" ? { "mcp-name": params.name } : {}) };
    }
    const res = await post({ jsonrpc: "2.0", id: msgId, method, params }, extra, deadline);
    if (!res.ok) throw new DownstreamError(`${method} answered ${res.status}`, res.status >= 500 || res.status === 408, res.status);
    // A stateful server names the session on the initialize response; every later request carries it.
    const session = method === "initialize" ? res.headers.get("mcp-session-id") : null;
    if (session && !/^[!-~]{1,1024}$/.test(session)) {
      void res.body?.cancel().catch(() => undefined);
      throw new DownstreamError("invalid product session");
    }
    if (session) headers["mcp-session-id"] = session;
    let reply: Awaited<ReturnType<typeof readReply>>;
    try {
      reply = await readReply(res, msgId, deadline ?? signal, onBytes);
    } catch (err) {
      // The app accepted the message and answered something unreadable: it may have acted on it.
      if (err instanceof TooLarge) throw new DownstreamError("response too large", true);
      if (err instanceof DownstreamError) throw new DownstreamError(err.message, true);
      throw new DownstreamError(`unreadable reply: ${err instanceof Error ? err.message : String(err)}`, true);
    }
    if (reply.error) throw new RpcError(reply.error.code, reply.error.message, reply.error.data);
    if (version === MCP_STATELESS_VERSION) {
      if (!record(reply.result) || reply.result.resultType !== "complete") {
        throw new DownstreamError("product did not complete the request", true);
      }
      // Terminate the transport here. The caller's negotiated wire protocol
      // may be different from the product's.
      const { resultType, ttlMs, cacheScope, ...result } = reply.result;
      if (record(result._meta)) {
        const { ["io.modelcontextprotocol/serverInfo"]: unused, ...meta } = result._meta;
        if (Object.keys(meta).length) result._meta = meta;
        else delete result._meta;
      }
      reply.result = result;
    }
    if (method === "tools/call") {
      const result = reply.result;
      if (!record(result) || !Array.isArray(result.content) || !result.content.every((c) => record(c) && typeof c.type === "string") ||
          (result.isError !== undefined && typeof result.isError !== "boolean") ||
          (result.structuredContent !== undefined && !record(result.structuredContent))) {
        throw new DownstreamError("invalid tool result", true);
      }
    }
    return reply.result;
  }

  if (version === MCP_STATELESS_VERSION) return { request };
  const init = (await request("initialize", {
    protocolVersion: DOWNSTREAM_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: "admetos-mcp-gateway", version: "0.2.0" },
  })) as { protocolVersion?: unknown } | undefined;
  if (typeof init?.protocolVersion === "string") {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(init.protocolVersion)) throw new DownstreamError("invalid protocol version");
    headers["mcp-protocol-version"] = init.protocolVersion;
  }
  await post({ jsonrpc: "2.0", method: "notifications/initialized" }).then(
    (r) => r.body?.cancel(),
    () => undefined,
  );
  return { request };
}

async function readReply(res: Response, msgId: number, signal: AbortSignal, onBytes?: (bytes: number) => void): Promise<{ result?: unknown; error?: { code: number; message: string; data?: unknown } }> {
  let reply: unknown;
  if ((res.headers.get("content-type") ?? "").toLowerCase().includes("text/event-stream")) {
    for await (const data of sseData(res, MAX_RESPONSE_BYTES, signal, onBytes)) {
      try {
        const event = parseJson(data);
        if (record(event) && event.id === msgId) {
          reply = event;
          break;
        }
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error; // ignore non-JSON keep-alives only
      }
    }
  } else {
    try {
      reply = await readJson(res, MAX_RESPONSE_BYTES, signal, onBytes);
    } catch (error) {
      if (error instanceof SyntaxError) throw new DownstreamError("not JSON");
      throw error;
    }
  }
  if (!record(reply) || reply.id !== msgId || reply.jsonrpc !== "2.0") throw new DownstreamError("no response to the request");
  if (reply.error !== undefined) {
    if (!record(reply.error) || reply.result !== undefined) throw new DownstreamError("invalid JSON-RPC response");
    const { code, message, data } = reply.error;
    return { error: { code: typeof code === "number" ? code : -32603, message: typeof message === "string" ? message : "error", data } };
  }
  if (!record(reply.result)) throw new DownstreamError("missing result");
  return { result: reply.result };
}

const MAX_TOOLS = 2000;
const MAX_PAGES = 10;

/** One bounded, non-retrying tools/list traversal for both the gateway
 * and the local product test fixture. Accumulate privately. Only publish
 * results after the final page succeeds. Each caller owns projection,
 * schema and byte checks on its representation of an entry. */
export async function walkProductListing(
  session: DownstreamSession, signal: AbortSignal, visit: (item: unknown) => void | Promise<void>, onBytes?: (bytes: number) => void,
) {
  let remaining = MAX_RESPONSE_BYTES;
  const charge = (bytes: number) => {
    if (bytes > remaining) throw new TooLarge("listing response budget");
    onBytes?.(bytes);
    remaining -= bytes;
  };
  const cursors = new Set<string>();
  const seen = new Set<string>();
  let cursor: string | undefined;
  let count = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await session.request("tools/list", cursor ? { cursor } : {}, undefined, signal, charge);
    if (!record(result) || !Array.isArray(result.tools)) throw new DownstreamError("invalid tool listing");
    count += result.tools.length;
    if (count > MAX_TOOLS) throw new DownstreamError("too many tools");
    for (const item of result.tools) {
      if (record(item) && typeof item.name === "string") {
        if (seen.has(item.name)) throw new DownstreamError("duplicate tool");
        seen.add(item.name);
      }
      signal.throwIfAborted();
      // Await admission before consuming more definitions. A failed
      // check rejects this traversal, including any earlier pages.
      const pending = visit(item);
      if (pending) await pending;
    }
    if (result.nextCursor === undefined || result.nextCursor === "") {
      return { pages: page + 1, count };
    }
    if (typeof result.nextCursor !== "string" || result.nextCursor.length > 2048 || cursors.has(result.nextCursor)) {
      throw new DownstreamError("invalid tool cursor");
    }
    cursor = result.nextCursor;
    cursors.add(cursor);
  }
  throw new DownstreamError("too many listing pages");
}
