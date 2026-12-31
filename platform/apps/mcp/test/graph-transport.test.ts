import { describe, expect, it } from "vitest";
import { httpGraph } from "../src/graph.js";
import { openSession } from "../src/downstream.js";

const eventsUrl = "https://events.test";
const urn = "urn:admetos:notes:note:t";
const graph = (fetch: typeof globalThis.fetch) => httpGraph({ eventsUrl, fetch });
const controller = () => new AbortController();
const signal = () => controller().signal;
const MIB = 1024 * 1024;

// A short prefix, then byte chunks that would be smaller than the limit
// if counted as characters. The last chunk should never be requested.
function large(n: number) {
  let reads = 0, cancelled = false;
  const part = new TextEncoder().encode("é".repeat(MIB / 2));
  const response = new Response(new ReadableStream<Uint8Array>({
    pull(c) {
      if (reads++ === 0) c.enqueue(new TextEncoder().encode('{"text":"'));
      else if (reads <= n + 1) c.enqueue(part);
      else { c.enqueue(new TextEncoder().encode('"}')); c.close(); }
    },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 }), { headers: { "content-length": "8" } });
  return { response, state: () => ({ reads, cancelled }) };
}

function session(reply: () => Response) {
  return openSession(async (_url, init) => {
    const msg = JSON.parse(init.body as string);
    if (msg.method === "initialize") return Response.json({ id: msg.id, result: {} });
    if (msg.method === "notifications/initialized") return new Response(null, { status: 202 });
    return reply();
  }, "https://example.test/mcp", "fixture", signal());
}

describe("Graph and application response budgets", () => {
  it("checks a Graph reply before parsing and keeps the previous treatment of a leading BOM", async () => {
    const client = graph(async (url, options) => {
      expect(String(url)).toBe(eventsUrl + "/v1/objects/" + urn);
      expect(options).toMatchObject({ redirect: "manual", credentials: "omit", cache: "no-store" });
      return new Response("\uFEFF" + JSON.stringify({ urn, text: "é" }));
    });
    expect(await client.object("test", urn, signal())).toEqual({ urn, text: "é" });
    const { response, state } = large(1);
    await expect(graph(async () => response).object("test", urn, signal())).rejects.toMatchObject({ code: "payload_too_large", sent: true });
    expect(state()).toEqual({ reads: 2, cancelled: true });
  });

  it("does not return a record from an error, forward a fetch exception or log malformed Graph JSON", async () => {
    for (const body of ["null", "[]", '"x"', '{ "secret": unclosed']) {
      await expect(graph(async () => new Response(body)).object("test", urn, signal()))
        .rejects.toMatchObject({ message: "Admetos: invalid_response (HTTP 200)" });
    }
    await expect(graph(async () => { throw new Error("secret"); }).object("test", urn, signal()))
      .rejects.toMatchObject({ message: "Admetos: unavailable" });
    let cancelled = false;
    const missing = new Response(new ReadableStream({ cancel() { cancelled = true; } }), { status: 404 });
    expect(await graph(async () => missing).object("test", urn, signal())).toBeNull();
    expect(cancelled).toBe(true);
  });

  it("removes the service credential from both object fields and their names", async () => {
    const token = "fixture-graph-bearer-9436";
    const client = graph(async () => Response.json({ urn, title: token, [btoa(token)]: "field" }));
    expect(await client.object(token, urn, signal())).toEqual({ urn, title: "[redacted]" });
  });

  it("supports JSON and SSE through the same bounded reader", async () => {
    const reply = JSON.stringify({ jsonrpc: "2.0", id: 2, result: { answer: "é" } });
    for (const [type, data] of [
      ["application/json", reply],
      ["text/event-stream", ":ping\n\ndata: " + reply + "\n\n"],
    ] as const) {
      const client = await session(() => new Response("\uFEFF" + data, { headers: { "content-type": type } }));
      expect(await client.request("tools/call", {})).toEqual({ answer: "é" });
    }
  });

  it("treats an oversized, unreadable or interrupted application answer as possibly delivered", async () => {
    const { response, state } = large(4);
    const client = await session(() => response);
    await expect(client.request("tools/call", {})).rejects.toMatchObject({ maybeDelivered: true, message: "response too large" });
    expect(state()).toEqual({ reads: 5, cancelled: true });
    const broken = await session(() => new Response(new ReadableStream({ pull(c) { c.error(new Error("secret")); } })));
    await expect(broken.request("tools/call", {})).rejects.toMatchObject({ maybeDelivered: true, message: "unreadable response" });
    const ctrl = controller();
    let stopped = false;
    const slow = await session(() => new Response(new ReadableStream({
      pull() { ctrl.abort("secret"); }, cancel() { stopped = true; },
    }, { highWaterMark: 0 })));
    await expect(slow.request("tools/call", {}, undefined, ctrl.signal)).rejects.toMatchObject({ maybeDelivered: true, message: "timed out" });
    expect(stopped).toBe(true);
  });

  it("bounds retained session credentials and rejects malformed negotiation values before reuse", async () => {
    for (const [id, protocolVersion] of [
      ["", "2025-06-18"], ["a, b", "2025-06-18"], ["a".repeat(4097), "2025-06-18"],
      ["valid", "unknown"], ["valid", null],
    ] as const) {
      let contacts = 0;
      const client = openSession(async () => {
        contacts++;
        return Response.json({ id: 1, result: { protocolVersion } }, { headers: { "mcp-session-id": id } });
      }, "https://example.test/mcp", "fixture", signal());
      await expect(client).rejects.toMatchObject({ maybeDelivered: false });
      expect(contacts).toBe(1);
    }
  });

  it("checks the remaining grant on a cold opening and every request in a warm session", async () => {
    let active = false, count = 0;
    const open = () => openSession(async (_url, init) => {
      count++;
      const msg = JSON.parse(init.body as string);
      if (msg.method === "notifications/initialized") return new Response(null, { status: 202 });
      return Response.json({ id: msg.id, result: { protocolVersion: "2025-06-18" } });
    }, "https://example.test/mcp", "synthetic-fixture", signal(), () => active);
    await expect(open()).rejects.toMatchObject({ message: "grant expired", maybeDelivered: false });
    expect(count).toBe(0);
    active = true;
    const client = await open();
    expect(client.retainedBytes).toBeGreaterThan(50);
    expect(count).toBe(2);
    active = false;
    await expect(client.request("tools/call", {})).rejects.toMatchObject({ message: "grant expired", maybeDelivered: false });
    expect(count).toBe(2);
  });

  it("never interprets a malformed error flag or metadata as a confirmed success", async () => {
    for (const result of [{ isError: 0 }, { isError: "true" }, { _meta: [] }, { _meta: null }]) {
      const client = await session(() => Response.json({ id: 2, result }));
      await expect(client.request("tools/call", {})).rejects.toMatchObject({ maybeDelivered: true, message: "invalid call result" });
    }
  });

  it("discards a fetch diagnostic at the point holding the opaque downstream credential", async () => {
    const token = "synthetic-opaque-value";
    await expect(openSession(async () => { throw new Error("Rejected " + token); }, eventsUrl, token, signal()))
      .rejects.toMatchObject({ message: "unreachable", maybeDelivered: true });
  });

  it("does not dispatch when the call has already expired", async () => {
    const ctrl = controller();
    ctrl.abort("secret");
    let sent = false;
    const reply = () => { sent = true; return new Response(""); };
    const app = await session(reply);
    await expect(app.request("tools/call", {}, undefined, ctrl.signal)).rejects.toMatchObject({ maybeDelivered: false });
    await expect(graph(async () => reply()).object("test", urn, ctrl.signal)).rejects.toMatchObject({ code: "aborted", sent: false });
    expect(sent).toBe(false);
  });
});

describe("Unambiguous product replies", () => {
  it("keeps uncertainty after one dispatch on malformed responses, conflicting frames and event overflows", async () => {
    const valid = '{"jsonrpc":"2.0","id":2,"result":{"content":[]}}';
    const duplicate = valid.replace('"result":', '"result":{},"result":');
    for (const body of [
      duplicate, valid.replace("2.0", "1.0"), valid.replace('"id":', '"method":"unused","id":'),
      valid.replace('"id":', '"error":{"code":1,"message":"no"},"id":'),
      '{"id":2,"error":{"message":"no"}}', '{"id":2,"result":[]}', '{"id":2,"result":null}',
      "data: " + valid + "\n\ndata: " + valid, "data: " + duplicate + "\n\ndata: " + valid,
      ":ping\n\n".repeat(4096) + "data: " + valid, ":ping\n".repeat(16384) + "data: " + valid,
    ]) {
      let calls = 0;
      const client = await session(() => {
        calls++;
        return new Response(body, { headers: { "content-type": body.startsWith("{") ? "application/json" : "text/event-stream" } });
      });
      await expect(client.request("tools/call", {})).rejects.toMatchObject({ maybeDelivered: true });
      expect(calls).toBe(1);
    }
    const client = await session(() => new Response(":ping\r\n\r\ndata: " + valid + "\n\ndata: [DONE]", {
      headers: { "content-type": "Text/Event-Stream; charset=UTF-8" },
    }));
    expect(await client.request("tools/call", {})).toEqual({ content: [] });
  });
});
