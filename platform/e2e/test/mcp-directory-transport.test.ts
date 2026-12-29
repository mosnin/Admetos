import { expect, it } from "vitest";
import { MCP_ACCESS_VERSION, mcpListRequest, type PolicyEffect } from "@admetos/contracts";
import { MCP_DIRECTORY_ACCEPT, MCP_DIRECTORY_TYPE } from "@admetos/sdk/mcp-wire";
import { ISSUER } from "@admetos/accounts/test/helpers.js";
import { world } from "./mcp-products-world.js";

// Record only costs from the ordinary response, so a second implementation
// can check the choice of transport without using the SDK's dictionary.
type Shape = { first: number; bytes: number; count: number };
function shapes(buffer: ArrayBuffer): Shape[][] {
  const value = JSON.parse(new TextDecoder().decode(buffer)) as {
    apps?: { tools?: Record<string, unknown>[] }[];
    entries?: { tools?: Record<string, unknown>[] }[];
  };
  return (value.apps ?? value.entries ?? []).map(app => {
    const table = new Map<string, Shape>();
    for (const [i, tool] of (app.tools ?? []).entries()) {
      const key = JSON.stringify(Object.fromEntries(Object.entries(tool).filter(([k]) => k !== "name")));
      const entry = table.get(key);
      if (entry) entry.count++;
      else table.set(key, { first: i, bytes: new TextEncoder().encode(key).length, count: 1 });
    }
    return [...table.values()];
  });
}

it("keeps grant bindings and results identical across private directory representations", async () => {
  const w = await world(false, true);
  try {
    const signal = () => AbortSignal.timeout(10_000);
    const org = { id: w.acme.id, slug: w.acme.slug };
    const publicResponse = await w.publicIssuer(ISSUER + "/mcp/apps?access=" + MCP_ACCESS_VERSION + "&app=connections", {
      headers: { authorization: "Bearer " + w.agent, accept: MCP_DIRECTORY_ACCEPT },
    });
    expect(publicResponse.status).toBe(200);
    expect(publicResponse.headers.get("content-type")).toContain("application/json");
    const observed: { compact: boolean; bytes: number; request: number; response: number; costs: Shape[][] }[] = [];
    const monitor: typeof fetch = async (url, init) => {
      const req = new Request(url, init);
      expect(new URL(req.url).pathname).toBe("/mcp/apps");
      const res = await w.accountsFetch(url, init);
      expect(res.ok).toBe(true);
      expect(res.headers.get("cache-control")).toContain("no-store");
      const type = res.headers.get("content-type")!;
      const compact = type === MCP_DIRECTORY_TYPE;
      if (compact) {
        expect(req.headers.get("accept")).toBe(MCP_DIRECTORY_ACCEPT);
        expect(res.headers.get("vary")).toContain("Accept");
      }
      const buffer = await res.clone().arrayBuffer();
      observed.push({ compact, bytes: buffer.byteLength, costs: compact ? [] : shapes(buffer),
        request: req.headers.get("accept")!.length, response: type.length });
      return res;
    };
    const first = w.directory(true, monitor, false, false, "json");
    const second = w.directory(true, monitor, false, false, "compact");
    type Reader = typeof first;
    const results: { scenario: string; compact: boolean; json: number; selected: number;
      acceptDelta: number; typeDelta: number; costs: Shape[][] }[] = [];
    async function pair<T>(scenario: string, request: (api: Reader) => Promise<T>) {
      const count = w.counts.directory;
      const ordinary = await request(first);
      const compact = await request(second);
      expect(compact, scenario).toEqual(ordinary);
      expect(w.counts.directory).toBe(count + 2);
      expect(observed).toHaveLength(2);
      const [a, b] = observed.splice(0);
      expect(a!.compact).toBe(false);
      expect(a!.request).toBe("application/json".length);
      expect(b!.request).toBe(scenario === "browse" ? a!.request : MCP_DIRECTORY_ACCEPT.length);
      if (b!.compact) {
        expect(b!.request).toBe(MCP_DIRECTORY_ACCEPT.length);
        expect(b!.bytes + 128).toBeLessThanOrEqual(a!.bytes);
      } else expect(b!.bytes).toBe(a!.bytes);
      results.push({ scenario, compact: b!.compact, json: a!.bytes, selected: b!.bytes,
        acceptDelta: b!.request - a!.request, typeDelta: b!.response - a!.response, costs: a!.costs });
      return compact;
    }

    const token = w.agent;
    const all = await pair("agent", api => api.catalog(token, signal(), undefined, org));
    for (const app of all) {
      const [live] = await pair(app.id, api => api.catalog(token, signal(), app.id, org));
      expect(live).toEqual(app);
      expect(await mcpListRequest(live!)).toEqual(await mcpListRequest(app));
    }
    const ids = all.slice(0, 6).map(item => item.id);
    await pair("six", api => api.catalogSet!(token, signal(), ids, org));
    await pair("absent", api => api.catalogSet!(token, signal(), ["billing"], org));
    await pair("browse", api => api.browsePage!(token, signal(), undefined, org));
    const views: (PolicyEffect | undefined)[] = [undefined, "read", "write", "external", "destructive"];
    for (const view of views) await pair(view ?? "all", api => api.catalogPage!(token, signal(), undefined, view, org));
    const seven = ["candor_evidence_list", "cards_list_cards", "collab_recent_notifications",
      "connections_linear_list_linear_issues", "drive_list_files", "messaging_peek", "research_get_task"];
    await pair("budget", api => api.catalogBudget!(token, signal(), org, seven.slice(0, 6)));
    await pair("plan", api => api.catalogTicketPlan!(token, signal(), org, seven));

    const key = (await w.directory().accessKeyToken!(w.key, signal())).access_token;
    await pair("key", api => api.catalogPage!(key, signal(), undefined, "read", org));
    const run = await w.mintRead("admetos.read-list/v1 agent\ncandor_evidence_list drive:app\ndrive_list_files drive:read\n",
      JSON.stringify({ candor_evidence_list: {}, drive_list_files: {} }), 120, true);
    const limited = await pair("agent-run", api => api.catalogBudget!(run, signal(), org, ["candor_evidence_list", "drive_list_files"]));
    expect(limited.budget).toMatchObject({ mode: "per_tool", spent: [] });
    expect(w.policy.requests).toHaveLength(0);
    expect(w.seen).toHaveLength(0);
    expect(results.find(r => r.scenario === "connections")?.compact).toBe(true);
    expect(results.find(r => r.scenario === "research")?.compact).toBe(true);
    expect(results.find(r => r.scenario === "browse")?.compact).toBe(false);
    if (process.env.MCP_EVIDENCE === "1") console.log("MCP_DIRECTORY_COST " + JSON.stringify(results));
  } finally { w.close(); }
}, 45_000);
