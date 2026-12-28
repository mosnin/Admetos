/**
 * A minimal MCP client over Streamable HTTP, for the gateway's calls to an
 * app's MCP endpoint: initialize, then requests in that session. It sends
 * only the downstream token it is given, never follows a redirect (which
 * would carry the token elsewhere), and reads either a JSON body or the
 * response from an SSE stream.
 */

import { MCP_PROTOCOL_VERSIONS } from "@admetos/contracts";
import { AdmetosError, PRIVATE_FETCH, assertResponse, parseWireJson, readUtf8 } from "@admetos/sdk/http";

export const DOWNSTREAM_PROTOCOL_VERSION = "2025-06-18";
const MAX_BODY_BYTES = 4 * 1024 * 1024;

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
  /** Endpoint, session id, negotiated revision and bearer header, in UTF-8. */
  readonly retainedBytes: number;
  /**
   * `headers` go on this one request only, after the session's own, which they
   * never replace. `signal` is this request's deadline; without it the one the
   * session was opened with applies. A reused session (ADR 0049) always passes
   * the deadline of the call it serves.
   */
  request(method: string, params: Record<string, unknown>, headers?: Record<string, string>, signal?: AbortSignal): Promise<unknown>;
}

export async function openSession(doFetch: (url: string, init: RequestInit) => Promise<Response>, url: string, token: string, signal: AbortSignal, active: () => boolean = () => true): Promise<DownstreamSession> {
  let id = 0;
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };

  async function post(message: Record<string, unknown>, extra?: Record<string, string>, deadline: AbortSignal = signal): Promise<Response> {
    if (deadline.aborted) throw new DownstreamError("timed out");
    if (!active()) throw new DownstreamError("grant expired");
    let res: Response;
    try {
      res = await doFetch(url, { method: "POST", headers: { ...extra, ...headers }, body: JSON.stringify(message), ...PRIVATE_FETCH, signal: deadline });
    } catch {
      // A fetch diagnostic may include paths, input or opaque credentials.
      throw new DownstreamError(deadline.aborted ? "timed out" : "unreachable", true);
    }
    if (!res.ok) void res.body?.cancel().catch(() => {});
    if (res.status >= 300 && res.status < 400) throw new DownstreamError(`redirected (${res.status}); not followed`);
    try {
      assertResponse(res, url, deadline);
    } catch {
      throw new DownstreamError(deadline.aborted ? "timed out" : "unexpected endpoint response", true);
    }
    return res;
  }

  async function request(method: string, params: Record<string, unknown>, extra?: Record<string, string>, deadline?: AbortSignal): Promise<unknown> {
    const msgId = ++id;
    const res = await post({ jsonrpc: "2.0", id: msgId, method, params }, extra, deadline);
    if (!res.ok) throw new DownstreamError(`${method} answered ${res.status}`, res.status >= 500 || res.status === 408, res.status);
    // A stateful server names the session on the initialize response; every later request carries it.
    const session = method === "initialize" ? res.headers.get("mcp-session-id") : null;
    if (session !== null) {
      // The MCP session header can be retained for reuse across requests.
      // Bound visible ASCII and reject joined responses or empty ids.
      if (!/^[\x21-\x7e]{1,4096}$/.test(session)) {
        void res.body?.cancel().catch(() => {});
        throw new DownstreamError("invalid session");
      }
      headers["mcp-session-id"] = session;
    }
    let reply: Awaited<ReturnType<typeof readReply>>;
    try {
      reply = await readReply(res, msgId, deadline ?? signal);
    } catch (err) {
      // The app accepted the message and answered something unreadable: it may have acted on it.
      if (err instanceof DownstreamError) throw new DownstreamError(err.message, true);
      throw new DownstreamError("unreadable reply", true);
    }
    if (reply.error) throw new RpcError(reply.error.code, reply.error.message, reply.error.data);
    if (method === "tools/call") {
      const result = reply.result as { isError?: unknown; _meta?: unknown };
      if ((result.isError !== undefined && typeof result.isError !== "boolean") ||
          (result._meta !== undefined && (!result._meta || typeof result._meta !== "object" || Array.isArray(result._meta)))) {
        throw new DownstreamError("invalid call result", true);
      }
    }
    return reply.result;
  }

  const init = (await request("initialize", {
    protocolVersion: DOWNSTREAM_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: "admetos-mcp-gateway", version: "0.1.0" },
  })) as { protocolVersion?: unknown } | undefined;
  if (init?.protocolVersion !== undefined) {
    if (typeof init.protocolVersion !== "string" || !MCP_PROTOCOL_VERSIONS.some(v => v === init.protocolVersion)) {
      throw new DownstreamError("invalid protocol version");
    }
    headers["mcp-protocol-version"] = init.protocolVersion;
  }
  await post({ jsonrpc: "2.0", method: "notifications/initialized" }).then(
    (r) => { void r.body?.cancel().catch(() => {}); },
    () => undefined,
  );
  if (!active()) throw new DownstreamError("grant expired");
  const retainedBytes = new TextEncoder().encode(url + JSON.stringify(headers)).length;
  return { request, retainedBytes };
}

async function readReply(res: Response, msgId: number, signal: AbortSignal): Promise<{ result?: unknown; error?: { code: number; message: string; data?: unknown } }> {
  let text: string;
  try {
    text = (await readUtf8(res, MAX_BODY_BYTES, signal)).replace(/^\uFEFF/, "");
  } catch (err) {
    if (err instanceof AdmetosError && err.code === "payload_too_large") throw new DownstreamError("response too large");
    throw new DownstreamError(signal.aborted ? "timed out" : "unreadable response");
  }
  const type = res.headers.get("content-type") ?? "";
  const messages = type.split(";", 1)[0]!.trim().toLowerCase() === "text/event-stream" ? sseMessages(text) : [parse(text)];
  const matching = messages.filter(m => m !== null && typeof m === "object" && (m as { id?: unknown }).id === msgId);
  if (matching.length !== 1) throw new DownstreamError("expected one response to the request");
  const reply = matching[0] as Record<string, unknown>;
  if ("method" in reply || (reply.jsonrpc !== undefined && reply.jsonrpc !== "2.0") || ("error" in reply) === ("result" in reply)) {
    throw new DownstreamError("invalid response");
  }
  if ("error" in reply) {
    const e = reply.error as { code?: unknown; message?: unknown; data?: unknown } | null;
    if (!e || typeof e.code !== "number" || !Number.isSafeInteger(e.code) || typeof e.message !== "string") {
      throw new DownstreamError("invalid error response");
    }
    return { error: { code: e.code, message: e.message, data: e.data } };
  }
  if (!reply.result || typeof reply.result !== "object" || Array.isArray(reply.result)) throw new DownstreamError("invalid result");
  return { result: reply.result };
}

function parse(text: string): unknown {
  try {
    return parseWireJson(text);
  } catch {
    throw new DownstreamError("not JSON");
  }
}

/** The JSON messages of an SSE body: each event's `data:` lines joined. */
export function sseMessages(text: string): unknown[] {
  const out: unknown[] = [];
  const blocks = text.split(/\r?\n\r?\n/, 4097);
  if (blocks.length > 4096) throw new DownstreamError("too many events");
  let linesLeft = 16_384;
  for (const block of blocks) {
    const lines = block.split(/\r?\n/, linesLeft + 1);
    linesLeft -= lines.length;
    if (linesLeft < 0) throw new DownstreamError("too many event lines");
    const data = lines
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).replace(/^ /, ""))
      .join("\n");
    if (!data.trim() || data.trim() === "[DONE]") continue;
    // Keep-alive comments have no data. A malformed data event can hide
    // another reply to this id, even when a valid reply follows it.
    out.push(parse(data));
  }
  return out;
}
