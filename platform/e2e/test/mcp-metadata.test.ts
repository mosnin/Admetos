import { expect, it, vi } from "vitest";
import { MCP_ORIGIN } from "@admetos/contracts";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { AGENT, world } from "./mcp-products-world.js";

const statics = ["candor", "cards", "collab", "drive", "messaging", "research"];
const all = [...statics, "connections"].sort();
const linked = "connections_linear_list_linear_issues";
const signal = () => AbortSignal.timeout(15_000);
type World = Awaited<ReturnType<typeof world>>;
const auth = (w: World) => ({ token: w.agent, signal: signal() });

function connect(w: World, products: string[], partition: "credential" | "token" = "credential", resolve = false) {
  const server = w.fresh(true, { partition, products, v: 1 }, w.accountsFetch, resolve);
  const api = createGatewayClient({
    url: MCP_ORIGIN + "/" + w.acme.slug + "/all", client: { name: "scope", version: "1" },
    fetch: async (input, init) => server.fetch(new Request(input, init)),
  });
  async function search() {
    const reply = await api.search({ ...auth(w), query: "linear", effect: "read" });
    expect(reply.complete, JSON.stringify({ partition, counts: w.counts, unavailable: reply.unavailable })).toBe(true);
    expect(reply.windows).toBe(1);
    return reply.hits.map(t => t.name);
  }
  async function menu() {
    const names: string[] = [];
    for await (const page of api.pages(w.agent, signal())) {
      for (const tool of page.tools) names.push(String(tool.name));
    }
    return names;
  }
  return { api, search, menu };
}

it("observes a lost and restored product link on broad search, native menu and selection with warm static metadata", async () => {
  const w = await world(false, true);
  try {
    const { api, search, menu } = connect(w, statics, "credential", true);
    expect(await search()).toContain(linked);
    const reads = () => api.prepareReads({ ...auth(w), names: [linked, "drive_list_files"] });
    const start = w.listings.length;
    expect(await menu()).toContain(linked);
    expect((await reads()).complete).toBe(true);
    expect((await w.grant("DELETE")).status).toBe(200);
    expect(await search()).not.toContain(linked);
    const names = await menu();
    expect(names).not.toContain(linked);
    expect(names).toContain("drive_list_files");
    expect((await reads()).reads.map(r => r.state)).toEqual(["unavailable", "listed"]);
    expect((await w.grant("PUT")).status).toBe(200);
    expect(await search()).toContain(linked);
    expect(await menu()).toContain(linked);
    expect((await reads()).complete).toBe(true);
    expect(w.listings.slice(start).map(row => row.app)).toEqual(Array(8).fill("connections"));
    const active = w.listings.length;
    const together = await Promise.all([search(), search(), search(), search()]);
    for (const result of together) expect(result).toContain(linked);
    expect(w.listings.slice(active).map(row => row.app)).toEqual(Array(4).fill("connections"));
    expect(w.policy.requests).toHaveLength(0);
    expect(w.seen.every(row => row.method === "tools/list")).toBe(true);
    if (process.env.MCP_EVIDENCE === "1") console.log("MCP_METADATA_LINK " + JSON.stringify({
      operations: 13, listings: w.listings.map(row => row.app).sort(), authorities: w.counts.directory,
      concurrent: together.length, policyCalls: w.policy.requests.length,
    }));
  } finally { w.close(); }
}, 60_000);

it("matches private listing traffic to every approved product and partition", async () => {
  const records = [];
  const exhaustive = process.env.MCP_METADATA_MATRIX === "1";
  const masks = exhaustive ? Array.from({ length: 64 }, (_, i) => i) : [0, 21, 42, 63];
  // Each disposable tenant stays within real product limits. A single
  // principal would issue 256 live listings at Connections (120/min).
  const cases = (["credential", "token"] as const).flatMap(partition => masks.map(mask => ({ partition, mask })));
  for (let start = 0; start < cases.length; start += 32) {
    const w = await world(false, true);
    try {
      for (const { partition, mask } of cases.slice(start, start + 32)) {
        const products = statics.filter((_, i) => mask & (1 << i));
        const { search } = connect(w, products, partition);
        // A later edit to the caller's array cannot alter the gateway policy.
        const expectFresh = all.filter(id => !products.includes(id));
        products.splice(0, products.length, "connections");
        const before = w.counts.directory;
        const hits = async () => {
          const index = w.listings.length;
          const names = await search();
          expect(names).toContain(linked);
          return { names, opened: w.listings.slice(index).map(r => r.app).sort() };
        };
        const first = await hits();
        const second = await hits();
        expect(second.names).toEqual(first.names);
        expect(first.opened).toEqual(all);
        expect(second.opened).toEqual(expectFresh);
        const directory = w.counts.directory - before;
        expect(directory).toBe(2);
        records.push({ partition, mask, cold: first.opened.length, fresh: second.opened, directory });
      }
      expect(w.policy.requests).toHaveLength(0);
      expect(w.seen.every(row => row.method === "tools/list")).toBe(true);
    } finally { w.close(); }
  }
  if (exhaustive && process.env.MCP_EVIDENCE === "1") console.log("MCP_METADATA_MATRIX " + JSON.stringify(records));
}, 240_000);

it("rekeys descriptions on a same-token grant edit with the same scopes", async () => {
  const w = await world(false, true);
  try {
    const path = "/mcp-permissions", target = "agent:" + AGENT.id;
    const page = await (await w.acme.owner.browser.fetch(path + "?org=acme&target=" + target)).text();
    const pin = /name="seen\.drive" value="([^"]+)"/.exec(page)?.[1];
    expect(pin).toBeTruthy();
    const plans = [["drive_list_files"], ["drive_search_files"], ["drive_list_files", "drive_search_files"], []];
    const connections = [connect(w, ["drive"], "token"), connect(w, ["drive"], "credential")];
    for (const [revision, names] of plans.entries()) {
      const input = new URLSearchParams({ org: "acme", target, revision: String(revision), preset: names.length ? "custom" : "off" });
      if (names.length) {
        input.set("scope", "drive/drive:read");
        input.set("binding.drive", pin!);
        for (const name of names) input.append("tool", name);
      }
      expect((await w.submit(path, input)).status).toBe(200);
      for (const { menu } of connections) {
        const initial = w.listings.length;
        for (let i = 0; i < 2; i++) {
          const opened = await menu();
          expect(opened.filter(name => !name.startsWith("admetos_")).sort()).toEqual(names);
          expect(w.listings.length - initial).toBe(Number(names.length > 0));
        }
      }
    }
    expect(w.policy.requests).toHaveLength(0);
    expect(w.counts.directory).toBe(16);
    expect(w.listings.every(row => row.app === "drive")).toBe(true);
    if (process.env.MCP_EVIDENCE === "1") console.log("MCP_METADATA_EDITS " + JSON.stringify({
      authorities: w.counts.directory, listings: w.listings.map(row => row.names.length), revisions: plans.length,
    }));
  } finally { w.close(); }
}, 45_000);

it("shows an unavailable provider on a rate limit or service outage and recovers on a fresh observation", async () => {
  const w = await world(false, true);
  const service = vi.spyOn(w.links.app, "request");
  try {
    for (const partition of ["credential", "token"] as const) {
      const { api, search } = connect(w, statics, partition);
      expect(await search()).toContain(linked);
      for (const status of [429, 503]) {
        const opened = w.seen.length;
        const before = w.counts.directory;
        service.mockResolvedValueOnce(Response.json({ error: "unavailable" }, { status, headers: { "retry-after": "5" } }));
        const reply = await api.search({ ...auth(w), query: "linear", effect: "read" });
        expect(reply.unavailable).toEqual(["Connections"]);
        expect(reply.complete).toBe(false);
        expect(reply.hits.map(tool => tool.name)).not.toContain(linked);
        expect(w.seen.slice(opened).map(row => row.app)).toEqual(["connections"]);
        expect(w.counts.directory - before).toBe(1);
        expect(await search()).toContain(linked);
        expect(w.seen.slice(opened).map(row => row.app)).toEqual(["connections", "connections"]);
        expect(w.counts.directory - before).toBe(2);
      }
    }
    expect(w.policy.requests).toHaveLength(0);
    expect(w.seen.every(row => row.method === "tools/list")).toBe(true);
  } finally {
    service.mockRestore();
    w.close();
  }
}, 45_000);
