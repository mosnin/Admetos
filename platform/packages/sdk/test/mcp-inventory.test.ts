import { describe, expect, it } from "vitest";
import {
  ACCEPT_CREDENTIAL_META, MCP_INVENTORY_REPLY_BYTES, MCP_TOOL_INVENTORY_META,
  RECEIPT_ID_HEADER, type McpInventoryPage,
} from "@admetos/contracts";
import { createGatewayClient, type GatewayInventory } from "../src/mcp-client.js";

const url = "https://gateway.example/mcp/acme";
const client = { name: "inventory", version: "1" };
const input = (): GatewayInventory => ({ signal: AbortSignal.timeout(8000), token: "credential", effect: "read" });
const pos = (name: string) => "ti1." + "b".repeat(64) + "." + name;
const first = (): McpInventoryPage => ({
  version: 1, count: 2, cursor: null, next: pos("notes"), effect: "read",
  entries: [["notes", [["A.B", "read"], ["hidden_under_native_" + "x".repeat(80), "read"]]]],
});
const empty = (cursor = pos("notes"), next: string | null = pos("ops")): McpInventoryPage =>
  ({ version: 1, count: 0, effect: "read", entries: [], cursor, next });
const last = (): McpInventoryPage => ({
  version: 1, count: 1, cursor: pos("ops"), next: null, effect: "read", entries: [["zoo", [["list", "read"]]]],
});
function envelope(id: number, page: McpInventoryPage) {
  const summary = { inventory: 1, effect: page.effect, count: page.count, more: !!page.next };
  return { jsonrpc: "2.0", id, result: { resultType: "complete", content: [{ type: "text", text: JSON.stringify(summary) }],
    structuredContent: summary, _meta: { [MCP_TOOL_INVENTORY_META]: page } } };
}
function fake(send: (id: number) => Response) {
  const requests: Record<string, unknown>[] = [];
  const api = createGatewayClient({ client, url, acceptCredentials: true, fetch: async (input, init) => {
    const req = new Request(input, init);
    const body = await req.json() as { id: number; params: Record<string, unknown> };
    requests.push(body.params);
    return send(body.id);
  } });
  return { api, requests };
}

describe("inventory", () => {
  it("follows even empty windows without model text, credential opt-in, aliases or mutable output", async () => {
    let bytes = 0;
    const { api, requests } = fake(id => {
      const text = JSON.stringify(envelope(id, [first(), empty(), last()][id - 1]!)) + "\n";
      bytes += text.length;
      return new Response(text);
    });
    const opts = input();
    const pending = api.inventory(opts);
    opts.effect = "external";
    const walked = await pending;
    expect(walked).toEqual({ complete: true, windows: 3, bytes, tools: [
      { name: "notes_A.B", app: "notes", effect: "read" },
      { name: "notes_hidden_under_native_" + "x".repeat(80), app: "notes", effect: "read" },
      { name: "zoo_list", app: "zoo", effect: "read" },
    ] });
    expect([walked, walked.tools, ...walked.tools].every(Object.isFrozen)).toBe(true);
    expect(requests.map(p => p.arguments)).toEqual([{ effect: "read" },
      { effect: "read", cursor: pos("notes") }, { effect: "read", cursor: pos("ops") }]);
    for (const req of requests) expect(req).toMatchObject({
      name: "admetos_search", _meta: { [ACCEPT_CREDENTIAL_META]: false, [MCP_TOOL_INVENTORY_META]: 1 },
    });
  });

  it("rejects unsupported client filters before the first request", async () => {
    const { api, requests } = fake(() => new Response());
    for (const other of [
      { limit: 1 }, { effect: "Read" }, { effect: null }, { app: "only" }, { maxWindows: 0 }, { maxWindows: 65 },
      { maxTools: 32769 }, { maxTools: NaN }, { maxTools: 1.1 }, { token: "with spaces" }, { maxTools: null },
    ]) await expect(api.inventory({ ...input(), ...other } as GatewayInventory)).rejects.toThrow(TypeError);
    await expect(api.inventory({ ...input(), signal: AbortSignal.abort() })).rejects.toMatchObject({ name: "AbortError" });
    expect(requests).toHaveLength(0);
  });

  it("never returns a partial page, follows an inconsistent cursor, or falls back to ordinary search", async () => {
    const two = envelope(2, empty());
    const r = two.result;
    const bad = [{}, { apps: [] }, { tools: [], matches: 0 }, { ...r, _meta: {} },
      { ...r, _meta: { ...r._meta, more: false } }, { ...r, resultType: "task" }, { ...r, isError: true },
      { ...r, content: [{ type: "text", text: "unknown" }] }, { ...r, structuredContent: { ...r.structuredContent, count: 1 } },
      { ...r, structuredContent: { ...r.structuredContent, extra: "label" } }, { ...r, extra: true },
      ...[empty(pos("after")), empty(pos("notes"), pos("notes")), { ...empty(), cursor: null },
        { ...empty(), effect: null }, { ...empty(), next: pos("ops").replace("b", "c") },
        { ...empty(), entries: [["notes", [["again", "read"]]]], count: 1 },
      ].map(page => ({ ...r, _meta: { [MCP_TOOL_INVENTORY_META]: page } }))];
    for (const answer of [
      ...bad.map(result => () => Response.json({ ...two, result })),
      () => Response.json({ ...two, id: 1 }), () => Response.json({ ...two, data: {} }),
      () => Response.json(two, { headers: { [RECEIPT_ID_HEADER]: "unexpected" } }),
      () => new Response(null, { status: 401 }), () => new Response(null, { status: 429 }),
      () => { throw Error("private-service-data"); },
    ]) {
      const { api, requests } = fake(id => id === 1 ? Response.json(envelope(1, first())) : answer());
      await expect(api.inventory(input())).rejects.toMatchObject({ name: "GatewayInventoryError" });
      expect(requests).toHaveLength(2);
    }
  });

  it("honors aggregate, reply, item and window limits including a terminal empty page", async () => {
    const { api } = fake(id => Response.json(envelope(id, id === 1 ? first() : empty(pos("notes"), null))));
    await expect(api.inventory({ ...input(), maxTools: 2, maxWindows: 2 })).resolves.toMatchObject({ windows: 2 });
    for (const limits of [{ maxTools: 1 }, { maxWindows: 1 }]) {
      await expect(api.inventory({ ...input(), ...limits })).rejects.toMatchObject({ code: "budget" });
    }
    for (const bytes of [MCP_INVENTORY_REPLY_BYTES + 1, MCP_INVENTORY_REPLY_BYTES - 1]) {
      const anchor = (n: number) => pos("zz" + n);
      const { api, requests } = fake(id => {
        const page = id === 1 ? first() : empty(id === 2 ? pos("notes") : anchor(id - 1), id === 5 ? null : anchor(id));
        return new Response(JSON.stringify(envelope(id, page)).padEnd(bytes, " "));
      });
      await expect(api.inventory(input())).rejects.toMatchObject({ code: "budget" });
      expect(requests).toHaveLength(bytes > MCP_INVENTORY_REPLY_BYTES ? 1 : 5);
    }
  });

  it("does not keep walking on cancellation even if an adapter returns data", async () => {
    const control = new AbortController();
    const { api, requests } = fake(id => {
      if (id === 2) control.abort();
      return Response.json(envelope(id, id === 1 ? first() : empty()));
    });
    await expect(api.inventory({ ...input(), signal: control.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(requests).toHaveLength(2);
  });
});
