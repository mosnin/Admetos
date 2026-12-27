import { once } from "node:events";

const MAX_LINE = 1024 * 1024;
const MAX_REPLY = 5 * MAX_LINE;
const MAX_ACTIVE = 8;
const UNKNOWN = "The response was lost. An action may have run. Verify its state before any retry.";
const object = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const failure = (id, code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
const text = new TextDecoder("utf-8", { fatal: true });

// Backpressure applies even to one long line without a newline. A malformed
// or oversized line is discarded exactly once. Subsequent lines still work.
async function* lines(input) {
  const buffer = Buffer.alloc(MAX_LINE);
  let length = 0;
  let over = false;
  for await (const chunk of input) {
    let offset = 0;
    while (offset < chunk.length) {
      const newline = chunk.indexOf(10, offset);
      const end = newline === -1 ? chunk.length : newline;
      if (length + end - offset > MAX_LINE) over = true;
      if (!over) length += chunk.copy(buffer, length, offset, end);
      if (newline === -1) break;
      if (over) yield null;
      else if (length) yield buffer.subarray(0, length);
      over = false;
      length = 0;
      offset = end + 1;
    }
  }
  if (over) yield null;
  else if (length) yield buffer.subarray(0, length);
}

function header(value) {
  if (typeof value !== "string" || value.length > 512) throw new Error();
  return /^[!-~]+$/.test(value) && !value.startsWith("=?base64?") ? value : "=?base64?" + Buffer.from(value).toString("base64") + "?=";
}

async function readReply(response, id) {
  if (!response.body || Number(response.headers.get("content-length")) > MAX_REPLY ||
      !/^application\/json(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
    void response.body?.cancel().catch(() => {});
    throw new Error();
  }
  const chunks = [];
  let size = 0;
  for await (const b of response.body) {
    size += b.byteLength;
    if (size > MAX_REPLY) throw new Error();
    chunks.push(b);
  }
  const msg = JSON.parse(text.decode(Buffer.concat(chunks)));
  if (!object(msg) || msg.jsonrpc !== "2.0" || msg.id !== id || object(msg.result) === object(msg.error)) throw new Error();
  return { jsonrpc: "2.0", id, ...(object(msg.result) ? { result: msg.result } : { error: msg.error }) };
}

// Shared framing for the optional proof-bound host. It injects a transport,
// never a private key, access token or OAuth callback into an MCP message.
export async function serveTransport(input, output, post, sensitive = [], timeoutMs = 60_000) {
  async function send(message) {
    let body;
    try { body = JSON.stringify(message); } catch { body = ""; }
    if (!body || sensitive.some((v) => body.includes(v))) {
      const id = sensitive.some((v) => String(message.id).includes(v)) ? null : message.id;
      body = JSON.stringify(failure(id, -32603, UNKNOWN));
    }
    if (!output.write(body + "\n")) await once(output, "drain");
  }

  const active = new Map();
  async function forward(msg, controller) {
    const { id, method, params } = msg;
    const notify = id === undefined;
    const headers = {
      "content-type": "application/json", accept: "application/json, text/event-stream",
    };
    const version = params?._meta?.["io.modelcontextprotocol/protocolVersion"];
    if (version !== undefined) {
      headers["mcp-protocol-version"] = header(version);
      headers["mcp-method"] = header(method);
      if (method === "tools/call" || method === "prompts/get") headers["mcp-name"] = header(params?.name);
      if (method === "resources/read") headers["mcp-name"] = header(params?.uri);
    }
    // The bridge has no protected channel for a minted secret. Ignore any
    // attempted opt-in supplied by a model or an upstream wrapper.
    if (method === "tools/call") {
      msg.params = { ...params, _meta: { ...(object(params?._meta) ? params._meta : {}), "com.admetos/accept-credential": false } };
    }
    const response = await post({
      method: "POST", headers, body: JSON.stringify(msg), redirect: "manual", cache: "no-store",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]),
    }, msg);
    if (notify) {
      void response.body?.cancel().catch(() => {});
      return;
    }
    if ([401, 403, 429].includes(response.status)) {
      void response.body?.cancel().catch(() => {});
      if (response.status === 429) return send(failure(id, -32029, "Rate limit reached. Wait before retrying."));
      return send(failure(id, -32001, "Connection refused. Check workspace, credential and permissions."));
    }
    const answer = await readReply(response, id);
    if (!response.ok && !answer.error) throw new Error();
    await send(answer);
  }

  for await (const line of lines(input)) {
    if (!line) { await send(failure(null, -32600, "Request exceeds 1 MiB.")); continue; }
    let msg;
    try { msg = JSON.parse(text.decode(line)); }
    catch { await send(failure(null, -32700, "Invalid UTF-8 or JSON.")); continue; }
    if (!object(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string" || !msg.method ||
        (msg.params !== undefined && !object(msg.params)) ||
        (msg.id !== undefined && !Number.isSafeInteger(msg.id) && !(typeof msg.id === "string" && msg.id.length <= 256))) {
      await send(failure(null, -32600, "Invalid JSON-RPC request."));
      continue;
    }
    if (msg.id === undefined && msg.method === "notifications/cancelled") {
      active.get(msg.params?.requestId)?.controller.abort();
      continue;
    }
    const key = msg.id ?? Symbol();
    if (active.size >= MAX_ACTIVE || active.has(key)) {
      if (msg.id !== undefined) await send(failure(msg.id, -32029, "Bridge busy or duplicate id. This request was not sent."));
      continue;
    }
    const controller = new AbortController();
    const task = forward(msg, controller).catch(async () => {
      if (msg.id !== undefined) await send(failure(msg.id, -32603, UNKNOWN));
    }).finally(() => active.delete(key));
    active.set(key, { controller, task });
  }
  await Promise.all([...active.values()].map((item) => item.task));
}
