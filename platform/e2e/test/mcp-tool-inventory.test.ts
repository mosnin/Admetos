import { expect, it, vi } from "vitest";
import {
  MCP_ORIGIN, MCP_SEARCH_WINDOWS_META, MCP_TOOL_INVENTORY_META, POLICY_EFFECTS, type PolicyEffect,
} from "@admetos/contracts";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import manifest from "../../integrations/mcp/inventory.json";
import { identity } from "./mcp-invocation-identity.js";
import { AGENT, world, type InvocationFixture } from "./mcp-products-world.js";

const auth = (token: string) => ({ token, signal: AbortSignal.timeout(20_000) });
const optIn = { [MCP_TOOL_INVENTORY_META]: 1 };
type World = Awaited<ReturnType<typeof world>>;
const endpoint = (server: World["gateway"], suffix = "") => createGatewayClient({
  url: MCP_ORIGIN + "/acme" + suffix, client: { name: "inventory", version: "1" },
  fetch: async (input, init) => {
    const response = await server.fetch(new Request(input, init));
    if (response.ok) expect(response.headers.get("cache-control")).toContain("no-store");
    return response;
  },
});

it("enumerates the signed live catalog for all role and effect projections", async () => {
  const exercise: InvocationFixture = { compact: true, admin: true, direct: [] };
  const w = await world(false, true, exercise);
  try {
    const api = endpoint(w.gateway);
    const observed = [];
    for (const role of ["member", "admin", "owner", "agent"] as const) {
      const { token } = await identity(w, role);
      for (const effect of [undefined, ...POLICY_EFFECTS]) {
        const before = w.counts.directory;
        const walked = await api.inventory({ ...auth(token), effect });
        const expected = manifest.tools.filter(t => t.audiences.includes(role) && (!effect || t.effect === effect))
          .map(({ id: app, name, effect }) => ({ app, name, effect })).sort((a, b) =>
            a.app === b.app ? (a.name < b.name ? -1 : 1) : a.app < b.app ? -1 : 1);
        expect(walked.tools, role + "/" + effect).toEqual(expected);
        expect(walked.windows).toBe(1);
        expect(w.counts.directory - before).toBe(1);
        observed.push({ role, effect: effect ?? null, names: walked.tools.map(t => t.name), bytes: walked.bytes });
      }
    }
    expect(w.seen.every(r => r.method === "tools/list")).toBe(true);
    expect(w.policy.requests).toHaveLength(0);
    expect(exercise.direct).toEqual([]);
    if (process.env.MCP_EVIDENCE) console.log("MCP_INVENTORY_ROLES " + JSON.stringify(observed));
  } finally { w.close(); }
}, 90_000);

it("keeps inventory independent of warm or simultaneous listings and observes provider changes and outages", async () => {
  const w = await world(false, true);
  const service = vi.spyOn(w.links.app, "request");
  try {
    const approved = ["candor", "cards", "collab", "drive", "messaging", "research"];
    const all = [...approved, "connections"].sort();
    const api = endpoint(w.fresh(true, { partition: "credential", products: approved, v: 1 }), "/all");
    const read = async () => (await api.inventory(auth(w.agent))).tools.map(t => t.name);
    const linked = "connections_linear_list_linear_issues";
    const menu = async () => {
      const start = w.listings.length;
      for await (const _page of api.pages(w.agent, auth(w.agent).signal)) { /* exhaust the native menu */ }
      return w.listings.slice(start).map(r => r.app).sort();
    };
    expect(await menu()).toEqual(all);
    expect(await menu()).toEqual(["connections"]);
    const start = w.listings.length;
    const baseline = await read();
    expect(w.listings.slice(start).map(r => r.app).sort()).toEqual(all);
    expect(baseline).toContain(linked);
    const warm = w.listings.length;
    const together = await Promise.all([read(), read(), read()]);
    for (const names of together) expect(names).toEqual(baseline);
    expect(w.listings.slice(warm).map(r => r.app).sort()).toEqual(all.flatMap(id => [id, id, id]));
    expect((await w.grant("DELETE")).status).toBe(200);
    expect(await read()).not.toContain(linked);
    expect((await w.grant("PUT")).status).toBe(200);
    expect(await read()).toEqual(baseline);
    for (const status of [429, 503]) {
      const before = w.counts.directory;
      service.mockResolvedValueOnce(Response.json({ error: "unavailable" }, { status, headers: { "retry-after": "1" } }));
      await expect(read()).rejects.toMatchObject({ code: "unavailable" });
      expect(w.counts.directory - before).toBe(1);
      expect(await read()).toEqual(baseline);
    }
    expect(w.policy.requests).toHaveLength(0);
    expect(w.seen.every(r => r.method === "tools/list")).toBe(true);
  } finally { service.mockRestore(); w.close(); }
}, 60_000);

it("rejects misplaced or mixed inventory controls before a directory read or a call", async () => {
  const w = await world(false, true);
  try {
    const api = createGatewayClient({ url: MCP_ORIGIN + "/acme/all", client: { name: "inventory", version: "1" },
      fetch: async (input, init) => w.gateway.fetch(new Request(input, init)) });
    const ask = { name: "admetos_search", _meta: optIn };
    const invalid = [
      ...[false, 0, 2, "1", null, {}].map(v => ({ ...ask, _meta: { [MCP_TOOL_INVENTORY_META]: v } })),
      { ...ask, name: "drive_list_files" }, { ...ask, name: "admetos_change" }, { ...ask, name: "admetos_read" },
      { ...ask, _meta: { ...optIn, [MCP_SEARCH_WINDOWS_META]: 1 } },
      { ...ask, _meta: { ...optIn, custom: true } }, { ...ask, extra: true },
      { name: "drive_list_files", ...optIn }, { name: "drive_list_files", arguments: optIn },
      ...[{ limit: 2 }, { query: "abc" }, { rankWindows: 1 }, { includeSchemas: false }, { reads: ["drive_list_files"] },
        { ticketReads: ["drive_list_files"] }, { app: "drive" }, { cursor: "invalid" }, { effect: null },
        { cursor: "ti1." + "0".repeat(64) + ".drive" },
      ].map(args => ({ ...ask, arguments: args })),
    ];
    const before = w.counts.directory;
    for (const params of invalid) {
      const res = await api.request({ ...auth(w.agent), id: 1, method: "tools/call", params });
      expect(res.status === 400 || res.result?.isError === true).toBe(true);
    }
    expect((await api.request({ ...auth(w.agent), id: 1, method: "tools/list", params: { _meta: optIn } })).status).toBe(400);
    expect(w.counts.directory).toBe(before);
    expect(w.seen).toEqual([]);
    expect(w.policy.requests).toHaveLength(0);
  } finally { w.close(); }
}, 40_000);

it("lists only the selected tool on a fixed agent ticket without a debit", async () => {
  const w = await world(false, true);
  try {
    const api = endpoint(w.gateway);
    const list = "admetos.read-list/v1 agent\ndrive_list_files drive:read\n";
    const token = await w.mintRead(list, JSON.stringify({ drive_list_files: {} }), undefined, true);
    const names = async (effect?: PolicyEffect) => (await api.inventory({ ...auth(token), effect })).tools;
    const expected = [{ app: "drive", name: "drive_list_files", effect: "read" }];
    expect(await names()).toEqual(expected);
    expect(await names("read")).toEqual(expected);
    await expect(names("write")).rejects.toMatchObject({ code: "unavailable" });
    expect(w.policy.requests).toHaveLength(0);
    expect(w.seen.map(r => [r.app, r.method])).toEqual([["drive", "tools/list"], ["drive", "tools/list"]]);
    const check = createGatewayClient({
      url: MCP_ORIGIN + "/acme", client: { name: "budget", version: "1" },
      fetch: async (input, init) => w.gateway.fetch(new Request(input, init)),
    });
    const budget = await check.checkReadBudget({ ...auth(token), names: ["drive_list_files"] });
    expect(budget).toMatchObject({ complete: true, fits: true, budget: { mode: "per_tool", spent: [] } });
    expect(budget.reads[0]?.state).toBe("listed");
  } finally { w.close(); }
}, 40_000);

it("binds the cursor to the caller and filter, then applies a permission edit between pages", async () => {
  const w = await world(true, true, "standard", Array.from({ length: 25 }, () => [1, 0]));
  try {
    const api = createGatewayClient({ url: MCP_ORIGIN + "/acme", client: { name: "inventory", version: "1" },
      fetch: async (input, init) => w.gateway.fetch(new Request(input, init)) });
    const page = (token: string, cursor?: string, effect?: PolicyEffect) => api.request({
      ...auth(token), id: 1, method: "tools/call",
      params: { name: "admetos_search", _meta: optIn, arguments: { cursor, effect } },
    });
    const first = await page(w.agent, undefined, "read");
    const next = ((first.result?._meta as Record<string, { next: string }>)[MCP_TOOL_INVENTORY_META]!).next;
    expect(next).toBeTruthy();
    const initial = w.counts.directory;
    expect((await page(w.agent, next, "write")).result?.isError).toBe(true);
    expect((await page(w.agent, next)).result?.isError).toBe(true);
    expect((await page(w.key, next, "read")).result?.isError).toBe(true);
    expect(w.counts.directory).toBe(initial);
    const before = await page(w.agent, next, "read");
    expect(before.result?.structuredContent).toEqual({ inventory: 1, effect: "read", count: 8, more: false });
    expect((await w.submit("/mcp-permissions", new URLSearchParams({
      org: "acme", target: "agent:" + AGENT.id, revision: "0", preset: "off",
    }))).status).toBe(200);
    const sent = w.counts.product;
    const after = await page(w.agent, next, "read");
    expect(after.result?.structuredContent).toEqual({ inventory: 1, effect: "read", count: 0, more: false });
    expect(w.counts.product).toBe(sent);
    expect(w.capacity!.traffic.reads).toBe(0);
    expect(w.policy.requests).toHaveLength(0);
  } finally { w.close(); }
}, 45_000);
