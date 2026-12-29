import { expect, it } from "vitest";
import { MCP_ORIGIN, UNTRUSTED_OUTPUT_META } from "@admetos/contracts";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { MCP_DIRECTORY_TYPE } from "@admetos/sdk/mcp-wire";
import { dimensions, marker, type Dimensions } from "./mcp-catalog-capacity.js";
import { world } from "./mcp-products-world.js";

const full = process.env.MCP_CAPACITY_CHECK === "1";
const override = full && process.env.MCP_CATALOG_SHAPE;
const repeat = (n: number, size: number, dotted: number): Dimensions =>
  Array.from({ length: n }, () => [size, dotted]);

function shapes(): [string, Dimensions][] {
  if (override) {
    if (override.length > 2048) throw Error("Supply only the fixture dimensions");
    return [["custom", dimensions.parse(JSON.parse(override))]];
  }
  return full ? [
    ["skew", [[500, 240], [2, 1], ...repeat(10, 25, 0)]],
    ["page", repeat(24, 65, 3)],
    ["sparse", repeat(64, 4, 1)],
    ["dense", repeat(20, 500, 125)],
  ] : [["small", [[5, 1], [101, 2]]]];
}

it("bounds generated products before constructing handlers", () => {
  expect(dimensions.parse(repeat(20, 500, 500))).toHaveLength(20);
  for (const bad of [[], [1], [[0, 0]], [[-1, 0]], [[501, 0]], [[5, 6]], [[2, 1.5]], [[true, 0]],
    [[1, 0, "extra"]], [{ name: "existing" }], repeat(65, 1, 1), repeat(21, 500, 0)]) {
    expect(dimensions.safeParse(bad).success).toBe(false);
  }
});

const signal = () => AbortSignal.timeout(90_000);
const headers = (encoding: "json" | "compact") => ({ encoding, directory: 0, bytes: 0, compact: 0, requests: 0 });

it.each(shapes())("checks signed directory and application coverage for %s", async (profile, rows) => {
  // Skip only the supplementary per-tool assertions in the product wrapper.
  // Accounts, the gateway and every SDK handler still verify real credentials.
  const w = await world(true, true, "standard", rows);
  try {
    const { products, expected, traffic } = w.capacity!;
    const approved = ["candor", "cards", "collab", "drive", "messaging", "research",
      ...products.map(p => p.catalog.appId)];
    const token = w.agent;
    const auth = () => ({ token, signal: signal() });
    const target = expected.at(-1)!;
    const first = expected[0]!;
    const wanted = new Set(expected.map(row => row.name));
    expect(wanted.size).toBe(expected.length);
    const direct = new Map(expected.map(row => [row.native, row]));
    expect(direct.size).toBe(expected.length);
    const ordered = products.flatMap(({ catalog }) => expected.filter(t => t.id === catalog.appId).map(t => t.native).sort());
    const dotted = expected.filter(row => row.name !== row.native).length;
    expect(dotted).toBe(rows.reduce((n, [, aliases]) => n + aliases, 0));
    const observations = [];
    const inventories = [];
    let index: string | undefined;
    let baseline: string | undefined;
    for (const encoding of ["json", "compact"] as const) {
      const counts = headers(encoding);
      const send: typeof fetch = async (input, init) => {
        const reply = await w.accountsFetch(input, init);
        if (new URL(String(input)).pathname === "/mcp/apps") {
          counts.directory++;
          counts.bytes += (await reply.clone().arrayBuffer()).byteLength;
          counts.compact += Number(reply.headers.get("content-type")?.split(";")[0] === MCP_DIRECTORY_TYPE);
        }
        return reply;
      };
      const server = w.fresh(true, { partition: "credential", products: approved, v: 1 }, send, false,
        undefined, false, "standard", encoding);
      const api = createGatewayClient({
        url: MCP_ORIGIN + "/acme/all", client: { name: "capacity", version: "1" },
        fetch: async (input, init) => { counts.requests++; return server.fetch(new Request(input, init)); },
      });
      const start = { ...traffic };
      const query = { query: marker, effect: "read" as const, limit: 25 };
      const broad = await api.search({ ...auth(), ...query });
      expect(broad.unavailable).toEqual([]);
      expect(broad.complete).toBe(true);
      expect(broad.matches).toBe(expected.length);
      expect(broad.hits).toHaveLength(Math.min(25, expected.length));
      for (const hit of broad.hits) expect(wanted.has(hit.name)).toBe(true);
      const cold = { ...counts, pages: traffic.listing - start.listing, checked: traffic.checks - start.checks };
      expect(cold.directory).toBe(broad.windows);
      expect(cold.checked).toBeGreaterThanOrEqual(expected.length);
      expect(cold.pages).toBeGreaterThanOrEqual(rows.length);
      if (encoding === "json") expect(cold.compact).toBe(0);
      const repeat = await api.search({ ...auth(), ...query, windowsPerRequest: 3 });
      expect(repeat).toEqual(broad);
      const warm = { requests: counts.requests - cold.requests, directory: counts.directory - cold.directory,
        bytes: counts.bytes - cold.bytes, pages: traffic.listing - start.listing - cold.pages };
      expect(warm.directory).toBe(broad.windows);
      expect(warm.requests).toBeLessThanOrEqual(cold.requests);
      expect(warm.pages).toBe(0);

      const menuStart = { ...counts };
      const listed = new Set<string>();
      const product = (name: string) => direct.has(name);
      let pages = 0;
      const oversized = expected.length > 3000;
      // Test the actual SDK's bounded native walk. A large deployment
      // supports global search even when /all cannot fit a host menu.
      for await (const page of api.pages(token, signal())) {
        pages++;
        expect(page.meta["com.admetos/unavailable"]).toBeUndefined();
        expect(page.tools.length).toBeLessThanOrEqual(100);
        for (const row of page.tools) {
          const name = String(row.name);
          if (listed.has(name)) throw Error("Duplicate menu item");
          const item = direct.get(name);
          if (item && item.native !== item.name) expect(row._meta).toMatchObject({ "com.admetos/canonical-name": item.name });
          listed.add(name);
        }
        if (oversized && pages === 2) break;
      }
      expect(listed.has("drive_list_files")).toBe(true);
      const native = [...listed].filter(product);
      expect(native).toEqual(oversized ? ordered.slice(0, native.length) : ordered);
      const menuBytes = counts.bytes - menuStart.bytes;
      const menuGrants = counts.directory - menuStart.directory;
      expect(menuGrants).toBe(pages);
      expect(counts.requests - menuStart.requests).toBe(pages);
      const complete = await api.prepareReads({ ...auth(), names: [...new Set([first.name, target.name, "drive_list_files"])] });
      expect(complete.complete).toBe(true);
      const content = JSON.stringify({ broad, menu: [...listed], prepared: complete.reads.map(r => [r.name, r.state]) });
      if (baseline) expect(content === baseline).toBe(true);
      baseline = content;
      const view = { ...counts, cold, warm, windows: broad.windows, pages, menu: listed.size, native: native.length, menuBytes,
        fullMenu: !oversized };
      const invoke = () => api.request({ ...auth(), id: 7, method: "tools/call", params: {
        name: target.native, arguments: { index: target.index },
      } });
      const result = await invoke();
      expect(result.status).toBe(200);
      expect(result.receipt).toBeTruthy();
      expect(result.result?.structuredContent).toMatchObject({ app: target.id, index: target.index });
      expect(result.result?._meta).toMatchObject({ [UNTRUSTED_OUTPUT_META]: { app: target.id } });
      expect(traffic.reads - start.reads).toBe(1);
      traffic.unavailable.add(target.name);
      const denied = await invoke();
      expect(denied.result?.isError === true || !!denied.error || denied.status !== 200).toBe(true);
      expect(traffic.reads - start.reads).toBe(1);
      traffic.unavailable.clear();
      observations.push({ ...view, authorizations: traffic.calls - start.calls, reads: traffic.reads - start.reads });
      const before = { ...counts, ...traffic };
      const snapshot = await api.inventory(auth());
      const synthetic = snapshot.tools.filter(item => wanted.has(item.name));
      expect(synthetic.length).toBe(expected.length);
      expect(synthetic.every(item => item.effect === "read")).toBe(true);
      expect(new Set(synthetic.map(t => t.name)).size).toBe(expected.length);
      expect(snapshot.tools.some(t => t.name === "drive_list_files")).toBe(true);
      expect(snapshot.windows).toBe(counts.directory - before.directory);
      expect(snapshot.windows).toBe(counts.requests - before.requests);
      expect(traffic.calls).toBe(before.calls);
      expect(traffic.reads).toBe(before.reads);
      expect(traffic.checks - before.checks).toBe(cold.checked);
      expect(traffic.listing - before.listing).toBe(cold.pages);
      const serialized = JSON.stringify(snapshot.tools);
      if (index) expect(index === serialized).toBe(true);
      index = serialized;
      inventories.push({ encoding, windows: snapshot.windows, tools: snapshot.tools.length, bytes: snapshot.bytes,
        listing: traffic.listing - before.listing, checked: traffic.checks - before.checks,
        directoryBytes: counts.bytes - before.bytes });
    }
    expect(observations[1]!.bytes).toBeLessThanOrEqual(observations[0]!.bytes);
    expect(observations[1]!.directory).toBe(observations[0]!.directory);
    if (full) console.log("MCP_SIGNED_CAPACITY " + JSON.stringify({
      profile, added: rows.length, synthetic: expected.length, installed: 8, dotted, observations, live: false,
    }));
    if (full) console.log("MCP_HOST_INVENTORY " + JSON.stringify({ profile, inventories }));
  } finally { w.close(); }
}, 300_000);
