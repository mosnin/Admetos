/**
 * Development only. Adapt an in-process SDK app to one local MCP stdio client.
 * The host supplies test policy and handlers. No request can configure the host.
 */
import { MCP_PROTOCOL_VERSIONS, type Scope } from "@admetos/contracts";
import type { mcp20260728 } from "@admetos/sdk/mcp";
import type { Application } from "@admetos/sdk/app";
import { appAudience } from "@admetos/sdk/auth";
import { memoryStore, type AtomicStore } from "@admetos/sdk/storage";
import { mockIssuer, TEST_AGENT, TEST_ORG, type MockIssuer } from "./issuer.js";

export interface StdioChannel {
  /** One client per channel. Supply bytes, with no stream decoder. */
  input: AsyncIterable<Uint8Array>;
  /** Write the complete UTF-8 line, including its LF. Reject on a closed pipe. */
  write(line: string): void | Promise<void>;
}

export interface LocalAgentHost extends Pick<MockIssuer, "issuer" | "jwks"> {
  /** Pass this option through to serveApp on a dual-revision channel. */
  readonly mcp?: typeof mcp20260728;
  readonly store: AtomicStore;
  readonly orgId: string;
  readonly agentId: string;
}

export interface StdioAgentOptions {
  app: Application;
  /** Enable per-request discovery, calls and cancellation in addition to legacy initialization. */
  mcp?: typeof mcp20260728;
  /** An explicit subset of manifest.auth.agents.scopes, fixed before reading stdin. */
  scopes: readonly Scope[];
  /** Optional non-sensitive orientation shown during initialization. */
  instructions?: string;
  /** Mount a local SDK service with synthetic enrollment and no real external effects. */
  open(host: LocalAgentHost): { fetch(request: Request): Promise<Response> };
}

const REQUEST_LIMIT = 256 * 1024;
const REPLY_LIMIT = 1024 * 1024;
const MAX_REQUESTS = 4096;
const versions = new Set<string>(MCP_PROTOCOL_VERSIONS);
const bytes = new TextEncoder();
type Id = string | number;
type ObjectValue = Record<string, unknown>;
function record(value: unknown): value is ObjectValue {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function error(id: Id | null | undefined, code: number, message: string) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}
const uncertain = (id: Id) => error(id, -32603, "Local reply unavailable. A write may have committed. Check its receipt.");

// Delimit bytes before decoding. A missing LF never releases a call. On overflow
// discard through the delimiter, even when the rest of the line resembles a call.
async function* lines(input: StdioChannel["input"]) {
  const buffer = new Uint8Array(REQUEST_LIMIT + 1); // allow an optional CR
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let used = 0;
  for await (const chunk of input) {
    if (!(chunk instanceof Uint8Array)) throw new TypeError("Expected bytes from the local client");
    let offset = 0;
    while (offset < chunk.length) {
      const at = chunk.indexOf(10, offset);
      const next = at < 0 ? chunk.length : at;
      const count = next - offset;
      if (used + count <= buffer.length) buffer.set(chunk.subarray(offset, next), used);
      used = Math.min(buffer.length + 1, used + count);
      if (at < 0) break;
      const end = used - Number(used > 0 && buffer[used - 1] === 13);
      let frame: string | undefined;
      if (end <= REQUEST_LIMIT) {
        try { frame = decoder.decode(buffer.subarray(0, end)); }
        catch { /* invalid UTF-8, recover at next line */ }
      }
      used = 0;
      offset = at + 1;
      yield frame;
    }
  }
}

// The SDK normally supplies a bounded JSON response. Check the local binding
// before forwarding anything. Never turn headers or exceptions into messages.
async function responseBody(response: Response) {
  if (response.status !== 200 || !response.body ||
      !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")) {
    void response.body?.cancel().catch(() => {});
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let remaining = REPLY_LIMIT, text = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return JSON.parse(text + decoder.decode()) as unknown;
      remaining -= chunk.value.length;
      if (remaining < 0) return;
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

function validInit(params: unknown): boolean {
  return record(params) && typeof params.protocolVersion === "string" && !!params.protocolVersion &&
    record(params.capabilities) && record(params.clientInfo) &&
    typeof params.clientInfo.name === "string" && typeof params.clientInfo.version === "string";
}

/**
 * Serve a disposable, agent-only MCP session. The application still validates
 * its own tools and authorizes each action. Dispatch is serial and never retried.
 */
export async function serveStdioAgent(options: StdioAgentOptions, channel: StdioChannel): Promise<void> {
  const { manifest } = options.app;
  const scopes = [...options.scopes], offered = manifest.auth.agents?.scopes;
  const { instructions, mcp } = options;
  if (!offered || !scopes.length || scopes.some(s => !offered.includes(s)) || new Set(scopes).size !== scopes.length) {
    throw new TypeError("Select distinct scopes offered to agents by this application");
  }
  if (instructions !== undefined && (typeof instructions !== "string" || bytes.encode(instructions).length > 4096)) {
    throw new TypeError("Local instructions must fit in 4096 bytes");
  }
  const issuer = await mockIssuer("https://local.admetos.invalid");
  const audience = appAudience(manifest.id), url = manifest.mcp.url, scope = scopes.join(" ");
  const service = options.open(Object.freeze({
    issuer: issuer.issuer, jwks: issuer.jwks, mcp, store: memoryStore(), orgId: TEST_ORG.id, agentId: TEST_AGENT.id,
  }));
  const seen = new Set<Id>();
  let version: string | undefined;
  let ready = false, requests = 0;

  async function exchange({ line, message, repeated, cancel }: Frame) {
    const unreadable = mcp ? undefined : null;
    if (line === undefined) return error(unreadable, -32700, "Parse error");
    const invalid = () => error(unreadable, -32600, "Invalid request");
    if (!record(message) || message.jsonrpc !== "2.0") return invalid();
    if (!("method" in message) && ("result" in message || "error" in message)) return; // no server requests
    if (typeof message.method !== "string" || "result" in message || "error" in message) return invalid();
    const { method, id, params } = message;
    if (id === undefined) {
      if (method === "notifications/initialized" && version && (params === undefined || record(params))) ready = true;
      return; // no remote request, tool effect or reply on any notification
    }
    if (!(typeof id === "string" && id.length <= 256) && !(typeof id === "number" && Number.isSafeInteger(id))) {
      return invalid();
    }
    const review = mcp?.inspect(message);
    if (review?.kind === "reject") return { jsonrpc: "2.0", id, error: review.error };
    if (repeated || (!review && seen.has(id))) return error(id, -32600, "Repeated request id");
    if (requests >= MAX_REQUESTS) return error(id, review ? 32033 : -32000, "Local session limit reached");
    requests++;
    if (!review) {
      seen.add(id);
      if (method === "initialize") {
        if (version) return error(id, -32600, "Session already initialized");
        if (!validInit(params)) return error(id, -32602, "Invalid initialization");
      } else if (!ready && method !== "ping") {
        return error(id, -32000, "Initialize the local session first");
      }
    }
    let headers: Record<string, string> = version ? { "mcp-protocol-version": version } : {};
    if (review) {
      // Supply only the HTTP binding's mirrors. The original UTF-8 JSON remains the body.
      try { headers = mcp!.mirrors(review.method, params as ObjectValue); }
      catch { return error(id, -32602, "Invalid tool name"); }
    }
    try {
      // Issue for each dispatch, so a long-running terminal needs no refresh token.
      const token = await issuer.agentToken({ audience, scope });
      cancel.signal.throwIfAborted();
      const request = new Request(url, {
        method: "POST", body: line, redirect: "manual", signal: cancel.signal,
        headers: {
          "content-type": "application/json", accept: "application/json, text/event-stream",
          authorization: "Bearer " + token, ...headers,
        },
      });
      const reply = await responseBody(await service.fetch(request));
      if (!record(reply) || reply.jsonrpc !== "2.0" || reply.id !== id) return uncertain(id);
      if ("error" in reply) {
        const e = reply.error;
        if ("result" in reply || !record(e) || !Number.isSafeInteger(e.code) || typeof e.message !== "string") {
          return uncertain(id);
        }
        if (review && ![-32600, -32601, -32602, -32603, -32700].includes(e.code as number)) return uncertain(id);
        return error(id, e.code as number, e.message);
      }
      const { result } = reply;
      if (!record(result)) return uncertain(id);
      if (review) {
        if (result.resultType !== "complete") return uncertain(id);
        if (method === "server/discover" && instructions !== undefined) result.instructions = instructions;
      } else if (method === "initialize") {
        const chosen = result.protocolVersion;
        if (typeof chosen !== "string" || !versions.has(chosen) || !record(result.capabilities) ||
            !record(result.serverInfo)) return uncertain(id);
        if (instructions !== undefined) result.instructions = instructions;
        version = chosen;
      }
      return { jsonrpc: "2.0", id, result };
    } catch { return uncertain(id); }
  }

  await dispatchLines(channel, exchange, mcp ? 8 : 0);
}

interface Frame {
  line?: string;
  message?: unknown;
  id?: Id;
  cancel: AbortController;
  repeated?: boolean;
}

// Look ahead only on the per-request binding. At most one handler is active.
// An observed cancellation can remove a queued call or signal a running one.
// Never start the next handler until the prior handler AND output have settled.
async function dispatchLines(channel: StdioChannel, exchange: (frame: Frame) => Promise<unknown>, ahead: number) {
  const source = lines(channel.input);
  const queue: Frame[] = [];
  let closed = false;
  let pending: ReturnType<typeof source.next> | undefined;
  const next = () => pending ??= source.next();

  function collect(input: Awaited<ReturnType<typeof next>>) {
    pending = undefined;
    if (input.done) { closed = true; return; }
    const line = input.value;
    const frame: Frame = { cancel: new AbortController() };
    if (line !== undefined && !line.includes("\r")) {
      try { frame.message = JSON.parse(line); frame.line = line; }
      catch { /* malformed, preserve reply order */ }
    }
    const msg = frame.message;
    if (record(msg)) {
      const { id, params } = msg;
      if (ahead && msg.jsonrpc === "2.0" && msg.method === "notifications/cancelled" &&
          id === undefined && !("result" in msg) && !("error" in msg) && record(params)) {
        const target = params.requestId;
        if (typeof target === "string" || typeof target === "number") {
          queue.find(f => f.id === target)?.cancel.abort();
        }
        return;
      }
      if (typeof id === "string" || typeof id === "number") {
        frame.id = id;
        frame.repeated = queue.some(f => f.id === id);
      }
    }
    queue.push(frame);
  }

  try {
    while (!closed || queue.length) {
      if (!queue.length) { collect(await next()); continue; }
      const head = queue[0]!;
      if (head.cancel.signal.aborted) { queue.shift(); continue; }
      const running = exchange(head).then(response => ({ response }));
      for (let i = 0; i < ahead && !closed && queue.length <= ahead; i++) {
        const event = await Promise.race([running, next()]);
        if ("response" in event) break;
        collect(event);
      }
      const { response } = await running;
      if (response && !head.cancel.signal.aborted) await channel.write(JSON.stringify(response) + "\n");
      queue.shift();
    }
  } finally {
    for (const frame of queue) frame.cancel.abort();
    // A supplied iterator may be awaiting bytes indefinitely. Never wait for
    // another message to surface an output error to the host.
    void source.return(undefined).catch(() => {});
  }
}
