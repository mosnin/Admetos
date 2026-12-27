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

  it("scrubs a fetch diagnostic at the point holding the opaque downstream credential", async () => {
    const token = "synthetic-opaque-value";
    await expect(openSession(async () => { throw new Error("Rejected " + token); }, eventsUrl, token, signal()))
      .rejects.toMatchObject({ message: "unreachable: Rejected [redacted]", maybeDelivered: true });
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
