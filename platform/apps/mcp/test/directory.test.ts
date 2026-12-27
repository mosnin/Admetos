import { describe, expect, it } from "vitest";
import { activeRecorder, installRecorder, type FinishedSpan } from "@admetos/sdk/spans";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { inTrace } from "@admetos/sdk/trace";
import { MCP_CATALOG_PAGE_SIZE, MCP_STATELESS_VERSION, type ToolPolicyDeclaration } from "@admetos/contracts";
import { encodePosition } from "../src/native-page.js";
import { createGateway, CORE_TOOLS, type CatalogApp } from "../src/gateway.js";

type Json = Record<string, unknown>;
const origin = "https://mcp.example.org";
const actor = { kind: "person" as const, sub: "usr_paige0001", scope: "context:read", org: { id: "org_test0001", slug: "test", name: "Test", role: "member" as const } };
const ids = Array.from({ length: 55 }, (_, i) => "app" + String(i).padStart(3, "0"));
const names = Array.from({ length: 7 }, (_, i) => "read_" + i);

function workspace(entries = names, options: {
  products?: number; listed?: number; cold?: boolean;
  effects?: Set<string>;
} = {}) {
  const active = ids.slice(0, options.products);
  const listed = entries.slice(0, options.listed);
  const batches: string[][] = [];
  const denied = new Set<string>();
  const down = new Set<string>();
  const requests: string[] = [];
  const declarations: ToolPolicyDeclaration[] = entries.map(name => ({ name, effect: "read" }));
  const mixed: ToolPolicyDeclaration[] = entries.map((name, i) => ({ name, effect: i ? "read" : "external" }));
  const gateway = createGateway({
    origin, issuer: "https://accounts.example.org", verify: async () => actor, enterprise: true,
    metadataCache: options.cold ? "off" : "token",
    accounts: {
      catalog: async (_, _signal, only) => active.filter(id => (!only || id === only) && !denied.has(id)).reverse()
        .map((id): CatalogApp => ({ id, mcp: "https://" + id + ".example.org/mcp", name: id, scopes: ["context:read"],
          tools: options.effects?.has(id) ? mixed : declarations, protocolVersion: MCP_STATELESS_VERSION })),
      exchange: async (_token, appId, _signal, permit) => {
        if (permit?.purpose !== "list" || denied.has(appId)) throw Error("Wrong authority");
        batches.push([appId]);
        return { access_token: "list-permit", scope: "context:read" };
      },
      exchangeDiscovery: async (_token, apps) => {
        batches.push(apps.map(app => app.id));
        return new Map(apps.map(app => [app.id, { access_token: "list-permit", scope: "context:read" }]));
      },
      graphToken: async () => { throw new Error("Unexpected graph read"); },
    },
    resolve: async () => ["93.184.216.34"],
    fetch: async (input, init) => {
      const req = new Request(input, init);
      const app = new URL(req.url).hostname.split(".")[0]!;
      requests.push(app);
      if (down.has(app)) return new Response(null, { status: 503 });
      const rpc = await req.json() as Json;
      if (rpc.method !== "tools/list") throw new Error("Unexpected handshake");
      const tools = listed.map(name => ({ name, inputSchema: { type: "object" }, description: app === "app054" ? "special" : "ordinary" }));
      return Response.json({ jsonrpc: "2.0", id: rpc.id, result: { resultType: "complete", tools } });
    },
    timeouts: { list: 10_000 }, log: () => undefined,
  });
  async function rpc(method: string, params: Json) {
    const response = await gateway.fetch(new Request(origin + "/test/all", {
      method: "POST", headers: { authorization: "Bearer directory", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }));
    expect(response.status).toBe(200);
    const data = await response.json() as { error?: unknown; result: { tools: { name: string }[]; nextCursor?: string; structuredContent: Json; isError?: boolean } };
    expect(data.error).toBeUndefined();
    return data.result;
  }
  const search = (args: Json) => rpc("tools/call", { name: "admetos_search", arguments: args });
  const visits: string[] = [];
  const client = createGatewayClient({
    url: origin + "/test", client: { name: "cross-window-test", version: "1" },
    fetch: async (input, init) => {
      const req = new Request(input, init);
      visits.push(req.headers.get("mcp-name")!);
      return gateway.fetch(req);
    },
  });
  return { denied, down, requests, batches, search, client, visits, list: (cursor?: string) => rpc("tools/list", { cursor }) };
}

describe("bounded directory discovery", () => {
  it("traces admission, cache reuse and result counts without search strings or client parameters", async () => {
    const spans: FinishedSpan[] = [];
    const previous = activeRecorder();
    installRecorder({
      sampleRate: 1, record: span => spans.push(span), flush: async () => undefined,
      stats: () => ({ queued: 0, dropped: 0, exported: 0, failed: 0 }),
    });
    try {
      const { search } = workspace();
      const run = (query: string) => inTrace("mcp", () => search({ query, limit: 4 }), undefined, { name: "test" });
      await run("customer-confidential-phrase");
      await run("ordinary");
      const observed = spans.filter(s => s.name === "test").map(s => s.attributes);
      expect(observed).toHaveLength(2);
      expect(observed[0]).toMatchObject({
        "admetos.mcp.protocol": "legacy", "admetos.mcp.operation": "admetos_search", "admetos.mcp.outcome": "result",
        "admetos.catalog.apps": 24, "admetos.catalog.loads": 24, "admetos.catalog.hits": 0, "admetos.catalog.waves": 4,
        "admetos.catalog.unavailable": 0, "admetos.catalog.more": true, "admetos.search.matches": 0,
      });
      expect(observed[0]!["admetos.catalog.bytes"]).toBeGreaterThan(0);
      expect(observed[1]).toMatchObject({
        "admetos.catalog.bytes": 0, "admetos.catalog.pressure": 0,
        "admetos.catalog.loads": 0, "admetos.catalog.hits": 24, "admetos.catalog.joined": 0, "admetos.catalog.busy": 0,
        "admetos.search.matches": 168, "admetos.search.returned": 4,
      });
      expect(JSON.stringify(observed)).not.toMatch(/customer-confidential|ordinary|list-permit|Bearer|app054/);
    } finally {
      installRecorder(previous);
    }
  });

  it("lists each tool once across product and response windows", async () => {
    const { requests, list } = workspace();
    let cursor: string | undefined;
    const seen: string[] = [];
    for (let i = 0; i < 12; i++) {
      const before = requests.length;
      const page = await list(cursor);
      expect(requests.length - before).toBeLessThanOrEqual(MCP_CATALOG_PAGE_SIZE);
      seen.push(...page.tools.map(t => t.name));
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    expect(cursor).toBeUndefined();
    expect(seen).toEqual([...CORE_TOOLS.map(t => t.name), ...ids.flatMap(id => names.map(name => id + "_" + name))]);
    expect(new Set(requests)).toEqual(new Set(ids));
  });

  it("resumes inside a page of dotted aliases with the correct app and no duplicate or missing rows", async () => {
    const { list } = workspace(["read", ...Array.from({ length: 11 }, (_, i) => "doc." + i)]);
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 15; i++) {
      const page = await list(cursor);
      seen.push(...page.tools.map(t => t.name));
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    expect(cursor).toBeUndefined();
    expect(seen).toEqual([...CORE_TOOLS.map(t => t.name), ...ids.flatMap(id => [
      ...Array.from({ length: 11 }, (_, i) => "D_" + id + "_doc_" + i).sort(), id + "_read",
    ])]);
  });

  it("keeps going through empty ranked windows, and never lists other apps for a targeted query", async () => {
    const { search, requests } = workspace();
    const directory = (await search({})).structuredContent;
    expect(directory.apps).toHaveLength(MCP_CATALOG_PAGE_SIZE);
    expect((await search({ cursor: directory.nextCursor })).structuredContent.apps).toHaveLength(MCP_CATALOG_PAGE_SIZE);
    expect(requests).toEqual([]);
    expect((await search({ app: "app054" })).structuredContent.matches).toBe(names.length);
    expect(requests).toEqual(["app054"]);
    const query = "special";
    const first = (await search({ query })).structuredContent;
    expect(first).toMatchObject({ ranking: "per_window", matches: 0, tools: [] });
    expect(first.nextCursor).toBeTruthy();
    expect((await search({ query: "different", cursor: first.nextCursor })).isError).toBe(true);
    const second = (await search({ query, cursor: first.nextCursor })).structuredContent;
    expect(second.matches).toBe(0);
    expect(second.nextCursor).toBeTruthy();
    const third = (await search({ query, cursor: second.nextCursor })).structuredContent;
    expect(third.matches).toBe(names.length);
    expect(third.nextCursor).toBeUndefined();
  });

  it("finds a stronger final-window match with one SDK search per window, skipping local tails", async () => {
    const { client, visits, requests } = workspace();
    const options = { token: "directory", signal: AbortSignal.timeout(20_000), effect: "read" as const, limit: 8 };
    const reply = await client.search({ ...options, query: "read special" });
    expect(reply).toMatchObject({ windows: 3, matches: names.length * ids.length, unavailable: [], complete: true });
    expect(reply.hits.map(h => h.name)).toEqual([...names.map(n => "app054_" + n), "app000_read_0"]);
    expect(reply.hits[0]!.score).toBeGreaterThan(reply.hits[7]!.score);
    expect(visits).toEqual(Array(3).fill("admetos_search"));
    expect(requests).toHaveLength(ids.length);
    const final = await client.search({ ...options, query: "special" });
    expect(final).toMatchObject({ windows: 3, matches: names.length, complete: true });
    expect(final.hits.every(h => h.app === "app054")).toBe(true);
    expect(visits).toHaveLength(6);
    const single = await client.search({ ...options, query: "read", app: "app001", limit: 1 });
    expect(single).toMatchObject({ windows: 1, matches: names.length, hits: [{ name: "app001_read_0" }] });
    expect(visits).toHaveLength(7);
    await expect(client.search({ ...options, query: "special", maxWindows: 2 })).rejects.toThrow("Too many search windows");
    expect(visits).toHaveLength(9);
  });

  it("lists only relevant products, crosses an entirely skipped window and still reports a relevant outage", async () => {
    const effects = new Set(["app000", "app023", "app054"]);
    const { client, requests, batches, denied, down } = workspace(names, { effects, cold: true });
    down.add("app021"); // No relevant effect, never contacted.
    down.add("app023");
    const find = () => client.search({
      query: "read", token: "directory", signal: AbortSignal.timeout(10_000), effect: "external", includeSchemas: true,
    });
    const result = await find();
    expect(result).toMatchObject({ complete: false, windows: 3, matches: 2, unavailable: ["app023"] });
    expect(result.hits.map(h => h.name)).toEqual(["app000_read_0", "app054_read_0"]);
    expect(result.hits.every(h => h.effect === "external" && !!h.details)).toBe(true);
    expect(requests.sort()).toEqual([...effects]);
    expect(batches).toEqual([["app000", "app023"], ["app054"]]);
    requests.length = 0;
    denied.add("app054");
    effects.clear();
    effects.add("app054");
    expect(await find()).toMatchObject({ complete: true, windows: 3, matches: 0, hits: [], unavailable: [] });
    expect(requests).toEqual([]);
  });

  it("applies the current effect to warm and mixed listings, including a removed result anchor", async () => {
    const effects = new Set(["app001", "app002"]);
    const { search, requests } = workspace(names, { effects, products: 3 });
    const params = { effect: "external", limit: 1 };
    const head = (await search(params)).structuredContent;
    expect(head).toMatchObject({ tools: [{ name: "app001_read_0" }], matches: 2, nextCursor: expect.any(String) });
    effects.delete("app001");
    expect((await search({ ...params, cursor: head.nextCursor })).isError).toBe(true);
    expect((await search(params)).structuredContent).toMatchObject({ tools: [{ name: "app002_read_0" }], matches: 1 });
    expect(requests.sort()).toEqual(["app001", "app002"]);
    expect((await search({ effect: "read", app: "app002" })).structuredContent).toMatchObject({ matches: names.length - 1 });
    expect((await search({ effect: "write", app: "app000" })).structuredContent).toMatchObject({ matches: 0 });
    expect(requests).toHaveLength(2);
    expect((await search({ effect: "read" })).structuredContent).toMatchObject({ matches: names.length * 3 - 1 });
    expect(requests).toHaveLength(3);
  });

  it("reports coverage gaps explicitly and removes revoked apps from subsequent SDK reads", async () => {
    const { client, denied, down } = workspace();
    const options = { token: "directory", signal: AbortSignal.timeout(20_000), query: "read special", limit: 3 };
    down.add("app051");
    const partial = await client.search(options);
    expect(partial).toMatchObject({ windows: 3, matches: names.length * (ids.length - 1), unavailable: ["app051"], complete: false });
    expect(partial.hits[0]!.app).toBe("app054");
    denied.add("app054");
    denied.add("app051");
    const current = await client.search(options);
    expect(current).toMatchObject({ windows: 3, matches: names.length * (ids.length - 2), unavailable: [], complete: true });
    expect(current.hits.every(h => h.app === "app000")).toBe(true);
  });

  it("honors older cursors even when inserted products push the anchor into a later directory window", async () => {
    const { list, requests } = workspace();
    const first = await list(encodePosition({ after: "app000", name: "app051_read_4" }));
    expect(first.tools).toEqual([]);
    expect(first.nextCursor).toBeDefined();
    const second = await list(first.nextCursor);
    expect(second.tools).toEqual([]);
    expect(second.nextCursor).toBeDefined();
    expect(requests).toEqual([]);
    const third = await list(second.nextCursor);
    expect(third.tools[0]!.name).toBe("app051_read_5");
    expect(third.nextCursor).toBeUndefined();
    expect(requests.sort()).toEqual(ids.slice(51));
  });

  it("bounds calls for cold, reusable and sparse native catalogs", async () => {
    const many = Array.from({ length: 120 }, (_, i) => "read_" + String(i).padStart(3, "0"));
    const cold = workspace(many, { products: 24, cold: true });
    const first = await cold.list();
    expect(cold.requests).toEqual(["app000"]);
    const second = await cold.list(first.nextCursor);
    expect(second.tools[0]!.name).toBe("app000_read_090");
    expect(cold.requests.slice(1).sort()).toEqual(["app000", "app001"]);
    const reusable = workspace(many, { products: 24 });
    const full = await reusable.list();
    expect(reusable.requests).toHaveLength(6);
    await reusable.list(full.nextCursor);
    expect(reusable.requests).toHaveLength(6);
    expect(reusable.batches).toHaveLength(1);
    const sparse = workspace(many, { products: 24, cold: true, listed: 3 });
    const all = await sparse.list();
    expect(all.tools).toHaveLength(CORE_TOOLS.length + 3 * 24);
    expect(all.nextCursor).toBeUndefined();
    expect(sparse.batches.map(b => b.length)).toEqual([1, 6, 6, 6, 5]);
  });

  it("drops a revoked product on the next page without skipping the following tool", async () => {
    const { denied, list } = workspace();
    const first = await list();
    const last = first.tools.at(-1)!.name;
    const id = last.split("_")[0]!;
    denied.add(id);
    const second = await list(first.nextCursor);
    expect(second.tools[0]?.name).toBe(ids[ids.indexOf(id) + 1] + "_" + names[0]);
    expect(second.tools.some(tool => tool.name.startsWith(id + "_"))).toBe(false);
  });
});
it("selects at most three schema projections per window and never performs an extra listing", async () => {
  const { client, visits, search, requests } = workspace();
  for (const args of [{ includeSchemas: true }, { query: "read", includeSchemas: 1 },
    { query: "read", includeSchemas: true, limit: 4 }, { app: "app000", includeSchemas: true, limit: -1 }]) {
    expect((await search(args)).isError).toBe(true);
  }
  expect(requests).toEqual([]);
  const top = await client.search({ token: "directory", query: "read special", includeSchemas: true, signal: AbortSignal.timeout(10_000) });
  expect(top.hits).toHaveLength(3);
  expect(top.hits.every(t => t.details?.inputSchema.type === "object" && t.app === "app054")).toBe(true);
  expect(visits).toEqual(["admetos_search", "admetos_search", "admetos_search"]);
  expect(requests).toHaveLength(55);
  const ordinary = (await search({ app: "app000" })).structuredContent;
  expect(ordinary.tools).toHaveLength(7);
  expect(JSON.stringify(ordinary)).not.toMatch(/"details"|"schemaOmitted"|"inputSchema"/);
});
/** Count actual HTTP listings, including work discarded at page boundaries.
 * No provider latency or signing simulation enters the comparison. */
it.skipIf(process.env.MCP_NATIVE_BENCH !== "1")("counts native listing work to exhaustion", async () => {
  for (const [products, declared, listed] of [[55, 7, 7], [24, 40, 40], [8, 125, 125], [24, 120, 3]] as const) {
    const entries = Array.from({ length: declared }, (_, i) => "read_" + String(i).padStart(3, "0"));
    const expected = [...CORE_TOOLS.map(t => t.name), ...ids.slice(0, products).flatMap(id => entries.slice(0, listed).map(name => id + "_" + name))];
    for (const cold of [true, false]) {
      const { list, requests, batches } = workspace(entries, { products, listed, cold });
      const pages: number[] = [];
      const grants: number[] = [];
      const seen: string[] = [];
      let cursor: string | undefined;
      for (let n = 0; n < 32; n++) {
        const before = requests.length;
        const waves = batches.length;
        const page = await list(cursor);
        pages.push(requests.length - before);
        grants.push(batches.length - waves);
        seen.push(...page.tools.map(t => t.name));
        cursor = page.nextCursor;
        if (!cursor) break;
      }
      expect(cursor).toBeUndefined();
      expect(seen).toEqual(expected);
      console.log("MCP_NATIVE", JSON.stringify({
        products, declared, listed, cold, tools: seen.length, pages, grants, listings: requests.length, exchanges: batches.length,
      }));
    }
  }
}, 90_000);
it.skipIf(process.env.MCP_EFFECT_BENCH !== "1")("counts effect-filtered searches across empty, sparse and full windows", async () => {
  for (const stride of [0, 27, 5, 1]) {
    const effects = new Set(stride ? ids.filter((_, i) => i % stride === 0) : []);
    const entries = Array.from({ length: 40 }, (_, i) => "read_" + i);
    const { client, requests, batches, visits } = workspace(entries, { effects, cold: true });
    const started = performance.now();
    const response = await client.search({
      token: "directory", query: "read", effect: "external", limit: 8, signal: AbortSignal.timeout(30_000),
    });
    expect(response).toMatchObject({ windows: 3, matches: effects.size, complete: true });
    expect(response.hits.map(t => t.name)).toEqual([...effects].slice(0, 8).map(id => id + "_read_0"));
    expect(requests.length).toBe(effects.size);
    expect(batches.every(b => b.length > 0 && b.length <= 6)).toBe(true);
    console.log("MCP_EFFECT", JSON.stringify({
      products: ids.length, tools: entries.length, potential: effects.size, windows: visits.length,
      listings: requests.length, exchanges: batches.length, ms: +(performance.now() - started).toFixed(2),
    }));
  }
}, 90_000);
