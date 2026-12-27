import { describe, expect, it } from "vitest";
import { DRIVE_APP, DRIVE_READ_SCOPE, MCP_TOOL_SCOPES_META } from "@admetos/contracts";
import { describeAppTool, installedApps, requireCatalogMatch, searchAppTools } from "@admetos/sdk/discovery";
import { listTools } from "../../apps/drive/src/mcp.js";
import { catalogApp, product, routes, trial, workspace } from "./discovery.js";

describe("gateway discovery paths", () => {
  it("presents Drive's existing read tools to a read-only caller without requiring SDK output schemas", async () => {
    const tools = listTools().tools;
    const appId = DRIVE_APP;
    const w = await workspace([catalogApp(appId, DRIVE_READ_SCOPE), catalogApp("other")], () => tools);
    const matches = tools.filter((tool) => tool._meta[MCP_TOOL_SCOPES_META].includes(DRIVE_READ_SCOPE));
    expect(matches.length).toBeGreaterThan(0);
    expect(matches.length).toBeLessThan(tools.length);
    const listing = await searchAppTools(w.client, { appId, limit: 25 });
    expect(listing.kind).toBe("ready");
    if (listing.kind !== "ready") throw new Error();
    expect(listing.tools.map((item) => item.tool).sort()).toEqual(matches.map((item) => item.name).sort());
    const result = await describeAppTool(w.client, { appId, tool: "read_file" });
    expect(result.inputSchema).toEqual(tools.find((t) => t.name === "read_file")!.inputSchema);
    expect(result.outputSchema).toBeUndefined();
    await expect(describeAppTool(w.client, { appId, tool: "trash_file" })).rejects.toMatchObject({ code: "unavailable" });
    expect(w.take()).toMatchObject({ catalogs: 3, exchanges: 1, lists: 1, calls: 0, contacted: [appId] });
  });

  it("finds legacy tools omitted by /all, reports outages separately and never tries another product", async () => {
    const apps = [catalogApp("lone"), catalogApp("old"), catalogApp("down")];
    apps[1]!.name = apps[2]!.name;
    const w = await workspace(apps, (id) => id === "down" ? null : [{ name: "read.v1", inputSchema: {} }], "all");
    expect(await installedApps(w.client)).toHaveLength(3);
    expect(w.take()).toMatchObject({ contacted: [], catalogs: 1 });
    expect(await searchAppTools(w.client, { appId: "old" })).toMatchObject({
      kind: "ready", tools: [{ name: "old_read.v1", direct: false }],
    });
    expect(await describeAppTool(w.client, { appId: "old", tool: "read.v1" })).toMatchObject({ name: "old_read.v1" });
    expect(await searchAppTools(w.client, { appId: "old", query: "pineapple" })).toMatchObject({ kind: "ready", matches: 0 });
    expect(w.take()).toMatchObject({ contacted: ["old"], lists: 1, calls: 0 });
    expect(await searchAppTools(w.client, { appId: "missing" })).toMatchObject({ kind: "ready", matches: 0 });
    expect(await searchAppTools(w.client, { appId: "down" })).toEqual({ kind: "unavailable", appId: "down" });
    expect(w.take()).toMatchObject({ contacted: ["down"], lists: 1, calls: 0 });
    expect((await w.client.list()).tools.map((item) => item.name)).not.toContain("old_read.v1");
    expect(w.take().calls).toBe(0);
  });

  it("shows a cached match, a current policy refusal, then visible drift at the cache boundary", async () => {
    const app = product("sample");
    const installation = { ...catalogApp("sample"), tools: [...app.manifest.mcp.tools] };
    let catalog = app.catalog;
    const w = await workspace([installation], () => catalog);
    await requireCatalogMatch(w.client, app, ["read0"]);
    expect(w.take().lists).toBe(1);
    catalog = catalog.map((entry) => ({ ...entry, description: "Different" }));
    w.advance(29_999);
    await requireCatalogMatch(w.client, app, ["read0"]);
    expect(w.take().lists).toBe(0);
    expect(await w.client.invoke("sample_read0", {})).toMatchObject({ kind: "refused", reasons: [{ code: "policy.denied" }] });
    expect(w.policy.requests).toHaveLength(1);
    expect(w.take().calls).toBe(0);
    w.advance(1);
    await expect(requireCatalogMatch(w.client, app, ["read0"])).rejects.toMatchObject({ code: "conflict" });
    expect(w.take()).toMatchObject({ calls: 0, lists: 1 });
  });

  it("can see two individual matches across refresh without a single matching list", async () => {
    const app = product("sample");
    let live = "read0";
    const w = await workspace([catalogApp("sample")], () => app.catalog.filter((entry) => entry.name === live));
    const serial = {
      async invoke(...args: Parameters<typeof w.client.invoke>) {
        const result = await w.client.invoke(...args);
        live = "read7";
        w.advance(30_000);
        return result;
      },
    };
    await requireCatalogMatch(serial, app, ["read0", "read7"]);
    expect(w.take()).toMatchObject({ lists: 2, calls: 0 });
  });

  it("limits first contact and repeats to the required products with a warm cache", async () => {
    for (const route of routes) {
      const { first, repeat } = await trial(32, route);
      const products = route === "all" ? 32 : route === "installed" ? 0 : 1;
      const requests = route === "all" ? 3 : route === "compare" ? 2 : 1;
      expect(first).toEqual({ requests, catalogs: requests, catalogEntries: requests * 32, exchanges: products, products,
        initializations: products, notifications: products, lists: products, calls: 0 });
      expect(repeat).toEqual({ requests, catalogs: requests, catalogEntries: requests * 32, exchanges: 0, products: 0,
        initializations: 0, notifications: 0, lists: 0, calls: 0 });
    }
  });
});
