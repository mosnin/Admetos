import { describe, expect, it } from "vitest";
import { MCP_SEARCH_WINDOWS_META } from "@admetos/contracts";
import { createGatewayClient } from "../src/mcp-client.js";

const url = "https://mcp.example.org/demo";
const client = { name: "test", version: "1" };
const input = () => ({ token: "local", signal: AbortSignal.timeout(30_000), query: "reports" });
const tool = (i: number) => ({ name: "sales_report" + i, app: "sales", effect: "read" as const, arguments: ["since?"] });
const example = () => ({
  structuredContent: { tools: [tool(1)], matches: 1 },
  _meta: { [MCP_SEARCH_WINDOWS_META]: { version: 1, scores: [3], next: null } },
});
const reply = (result: unknown, id = 1) => Response.json({
  jsonrpc: "2.0", id, result: { resultType: "complete", ...(result as object) },
});

describe("ranked search across an authorized directory", () => {
  it("equals a stable exhaustive sort, requesting only each window's first slice", async () => {
    let state = 0x1f420669;
    const index = (n: number) => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) % n;
    for (let trial = 0; trial < 200; trial++) {
      const limit = 1 + index(25);
      let count = 0;
      const groups = Array.from({ length: 1 + index(12) }, () =>
        Array.from({ length: index(85) }, () => ({ ...tool(++count), score: (1 + index(23)) / 4 }))
          .sort((a, b) => b.score - a.score));
      const expected = groups.flat().sort((a, b) => b.score - a.score).slice(0, limit);
      let visits = 0;
      const api = createGatewayClient({ url, client, fetch: async (_, init) => {
        const { id, method, params } = JSON.parse(String(init?.body));
        expect(method).toBe("tools/call");
        expect(params.name).toBe("admetos_search");
        expect(params._meta[MCP_SEARCH_WINDOWS_META]).toBe(1);
        expect(params.arguments).toEqual({ query: "reports", limit, ...(visits ? { cursor: "next-" + visits } : {}) });
        const group = groups[visits++]!;
        const slice = group.slice(0, limit);
        const next = visits < groups.length ? "next-" + visits : null;
        const nextCursor = group.length > limit ? "ordinary-local-tail" : next ?? undefined;
        return reply({
          structuredContent: {
            tools: slice.map(({ score, ...t }) => t), matches: group.length, nextCursor,
            ...(groups.length > 1 ? { ranking: "per_window" } : {}),
          },
          _meta: { [MCP_SEARCH_WINDOWS_META]: { version: 1, scores: slice.map(t => t.score), next } },
        }, id);
      } });
      expect(await api.search({ ...input(), limit })).toEqual({
        windows: groups.length, hits: expected, complete: true, matches: count, unavailable: [],
      });
      expect(visits).toBe(groups.length);
    }
  }, 30_000);

  it("checks ranked coverage and scores, bounds grouped reads and never downgrades", async () => {
    const coverage = { fromStart: true, more: false, complete: true, windows: 3 };
    const base = { tools: [{ ...tool(1), score: 9 }], matches: 1, ranking: "across_windows", coverage };
    const query = { ...input(), windowsPerRequest: 3 };
    for (const change of [
      { coverage: null }, { ranking: "per_window" }, { tools: [tool(1)] }, { tools: [{ ...tool(1), score: -1 }] },
      { nextCursor: null }, { nextCursor: "unexpected" }, { unavailable: ["Sales"] },
      ...[{ windows: 0 }, { windows: 1.2 }, { windows: 4 }, { complete: false }, { more: true }, { fromStart: false }]
        .map(delta => ({ coverage: { ...coverage, ...delta } })),
    ]) {
      const api = createGatewayClient({ url, client, fetch: async () => reply({ structuredContent: { ...base, ...change } }) });
      await expect(api.search(query)).rejects.toThrow("Unconfirmed");
    }
    let calls = 0;
    const old = createGatewayClient({ url, client, fetch: async () => { calls++; return reply(example()); } });
    for (const change of [{ app: "sales" }, { windowsPerRequest: 0 }, { windowsPerRequest: 4 }, { windowsPerRequest: 1.2 }]) {
      await expect(old.search({ ...query, ...change })).rejects.toThrow("Invalid search options");
    }
    expect(calls).toBe(0);
    await expect(old.search(query)).rejects.toThrow("Unconfirmed");
    expect(calls).toBe(1);

    const widths: number[] = [];
    const api = createGatewayClient({ url, client, fetch: async (_, init) => {
      const { id, params } = JSON.parse(String(init?.body));
      expect(params._meta?.[MCP_SEARCH_WINDOWS_META]).toBeUndefined();
      widths.push(params.arguments.rankWindows);
      return reply({ structuredContent: { ...base, tools: [{ ...tool(id), score: 2 }],
        nextCursor: "group-" + id, coverage: { fromStart: id === 1, more: true, windows: id === 1 ? 2 : 1, complete: false } } }, id);
    } });
    await expect(api.search({ ...query, maxWindows: 4 })).rejects.toThrow("Too many search windows");
    expect(widths).toEqual([3, 2, 1]);
  });

  it("refuses partial, inconsistent, unranked or repeated replies", async () => {
    const content = example().structuredContent;
    const meta = example()._meta[MCP_SEARCH_WINDOWS_META];
    const patch = (delta: Record<string, unknown>) => ({ ...example(), _meta: { [MCP_SEARCH_WINDOWS_META]: { ...meta, ...delta } } });
    for (const invalid of [
      {}, { ...example(), isError: true }, { ...example(), _meta: {} }, { ...example(), structuredContent: {} },
      patch({ version: 2 }), patch({ scores: [] }), patch({ scores: [0] }), patch({ next: 1 }),
      patch({ next: undefined }), patch({ scores: ["5"] }), patch({ next: "inconsistent" }),
      { ...example(), structuredContent: { ...content, matches: 2 } },
      { ...example(), structuredContent: { ...content, unavailable: [{}] } },
      { ...example(), structuredContent: { ...content, nextCursor: "unexplained" } },
      { ...example(), structuredContent: { ...content, tools: [{ ...tool(1), app: "notes" }] } },
      { ...example(), structuredContent: { ...content, tools: [{ ...tool(1), nativeName: "another_tool" }] } },
      { ...example(), structuredContent: { ...content, tools: [{ ...tool(1), arguments: [null] }] } },
      { ...example(), structuredContent: { ...content, tools: [{ ...tool(1), effect: "unknown" }] } },
      { ...patch({ scores: [1, 2] }), structuredContent: { tools: [tool(1), tool(2)], matches: 2 } },
      { ...patch({ scores: [2, 2] }), structuredContent: { tools: [tool(1), tool(1)], matches: 2 } },
    ]) {
      const api = createGatewayClient({ url, client, fetch: async () => reply(invalid) });
      await expect(api.search(input())).rejects.toThrow(/Discovery failed|Unconfirmed/);
    }
    for (const repeatName of [false, true]) {
      let id = 0;
      const api = createGatewayClient({ url, client, fetch: async () => {
        id++;
        const next = repeatName ? "next-" + id : "repeat";
        return reply({
          ...patch({ next }), structuredContent: {
            matches: 1, tools: [tool(repeatName ? 1 : id)], ranking: "per_window", nextCursor: next,
          },
        }, id);
      } });
      await expect(api.search(input())).rejects.toThrow("Unconfirmed");
      expect(id).toBe(2);
    }
  });

  it("validates inputs, honors cancellation, scope filters and transport refusal without fallback", async () => {
    let calls = 0;
    const api = createGatewayClient({ url, client, fetch: async () => {
      calls++;
      return reply(example());
    } });
    for (const value of [{ query: " " }, { query: "a".repeat(501) }, { app: "../" }, { maxWindows: 0 },
      { limit: 1.5 }, { limit: 26 }, { maxWindows: 65 }, { signal: AbortSignal.abort() }]) {
      await expect(api.search({ ...input(), ...value })).rejects.toThrow();
    }
    expect(calls).toBe(0);
    await expect(api.search({ ...input(), effect: "write" })).rejects.toThrow("Unconfirmed");
    await expect(api.search({ ...input(), app: "drive" })).rejects.toThrow("Unconfirmed");
    const limited = createGatewayClient({ url, client, fetch: async () => {
      calls++;
      return new Response(null, { status: 429 });
    } });
    await expect(limited.search(input())).rejects.toThrow("HTTP 429");
    expect(calls).toBe(3);
  });
});
it("validates bounded opt-in details, an oversized omission and flags inconsistent replies", async () => {
  const details = {
    inputSchema: { type: "object", properties: { since: { type: "string" } }, additionalProperties: false },
    areas: [], output: "untrusted", returnsCredential: false,
    requiredScopes: ["context:read"], principals: ["person"],
  };
  let row: Record<string, unknown> = { details };
  let count = 0;
  const api = createGatewayClient({ url, client, fetch: async (_, init) => {
    count++;
    const { params, id } = JSON.parse(String(init?.body));
    expect(params.arguments).toEqual({ query: "reports", limit: 3, includeSchemas: true });
    return reply({ ...example(), structuredContent: { tools: [{ ...tool(1), ...row }], matches: 1 } }, id);
  } });
  const search = () => api.search({ ...input(), includeSchemas: true });
  await expect(api.search({ ...input(), includeSchemas: true, limit: 4 })).rejects.toThrow("Invalid");
  await expect(api.search({ ...input(), includeSchemas: "yes" as never })).rejects.toThrow("Invalid");
  expect(count).toBe(0);
  expect((await search()).hits[0]!.details).toEqual(details);
  row = { schemaOmitted: "size" };
  expect((await search()).hits[0]!.schemaOmitted).toEqual("size");
  for (row of [
    {}, { schemaOmitted: "other" }, { schemaOmitted: "size", details }, { details: { ...details, requiresIdempotencyKey: true } },
    { details: { ...details, returnsCredential: true } }, { details: { ...details, output: "maybe" } },
    { details: { ...details, principals: undefined } }, { details: { ...details, inputSchema: {} } },
    { details: { ...details, outputSchema: { "$ref": "https://example.org/schema" } } },
    { details: { ...details, inputSchema: { type: "object", "x-mcp-header": "secret" } } },
    { details: { ...details, inputSchema: { type: "object", description: "界".repeat(3000) } } },
  ]) await expect(search()).rejects.toThrow("Unconfirmed");
});
