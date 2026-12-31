import { defineApp, z } from "@admetos/sdk/app";
import { connectGateway } from "@admetos/sdk/gateway";
import { describeAppTool, installedApps, requireCatalogMatch, searchAppTools } from "@admetos/sdk/discovery";
import { CORE_TOOLS, TOOLS_PAGE_SIZE, createGateway, type CatalogApp } from "@admetos/mcp/src/gateway.js";
import { memoryPolicy } from "@admetos/mcp/src/policy.js";

export function catalogApp(id: string, scope = "context:read"): CatalogApp {
  return { catalogBinding: "sha256:" + "a".repeat(64), installationBinding: "sha256:" + "b".repeat(64), id, name: "Example " + id, mcp: "https://" + id + ".example.com/mcp", scopes: [scope] };
}

export function product(id: string, count = 8) {
  const url = "https://" + id + ".example.com";
  const reader = {
    description: "Look up a single example.", policy: { effect: "read" }, scopes: ["context:read"],
    input: z.strictObject({}), output: z.strictObject({ value: z.string() }),
  } as const;
  return defineApp({
    manifest: {
      manifestVersion: 1, id, name: "Example " + id, description: "Test application.",
      homepage: url, publisher: { name: "Example", url },
      auth: { redirectUris: [url + "/callback"], scopes: ["openid", "context:read"] },
      mcp: { url: url + "/mcp" }, objects: [], events: { publishes: [], subscribes: [] },
    },
    tools: Object.fromEntries(Array.from({ length: count }, (_, i) => ["read" + i, reader])),
  });
}

function empty() {
  return { requests: 0, catalogs: 0, catalogEntries: 0, exchanges: 0,
    initializations: 0, notifications: 0, lists: 0, calls: 0 };
}

/** Real gateway and client. Local Accounts, tokens, clock and application RPC replies. */
export async function workspace(
  apps: CatalogApp[], descriptors: (id: string, cursor?: string) => readonly unknown[] | null | { tools?: unknown; nextCursor?: unknown },
  mode: "all" | "core" = "core",
) {
  const endpoints = new Map(apps.map((app) => [app.mcp, app]));
  const contacted = new Set<string>();
  let counters = empty();
  let now = Date.UTC(2026, 11, 1);
  const policy = memoryPolicy({ now: () => now, rule: () => ({ decision: "deny", reasons: [{ code: "policy.denied" }] }) });
  const gateway = createGateway({
    origin: "https://mcp.example.com", issuer: "https://accounts.example.com",
    now: () => now, log: () => {}, policy,
    verify: async () => ({
      kind: "person", sub: "usr_ada00001", scope: "org:read context:read",
      org: { id: "org_acme0001", slug: "acme", name: "Acme", role: "owner" },
    }),
    accounts: {
      async catalog(_token, _signal, only) {
        const selected = only === undefined ? apps : apps.filter((app) => app.id === only);
        counters.catalogs++;
        counters.catalogEntries += selected.length;
        return selected;
      },
      async exchange(_token, id) {
        counters.exchanges++;
        return { access_token: "downstream-fixture", scope: apps.find((app) => app.id === id)!.scopes.join(" ") };
      },
      async graphToken() { throw new Error("Discovery must not read the graph"); },
    },
    resolve: async () => ["93.184.216.34"],
    async fetch(url, init) {
      const app = endpoints.get(String(url));
      if (!app) throw new Error("Unexpected endpoint");
      contacted.add(app.id);
      const { method, id, params } = JSON.parse(String(init?.body)) as { method: string; id: number; params?: { cursor?: string } };
      const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
      switch (method) {
        case "initialize":
          counters.initializations++;
          return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} } });
        case "notifications/initialized":
          counters.notifications++;
          return new Response(null, { status: 202 });
        case "tools/list": {
          counters.lists++;
          if (params && "_meta" in params) throw new Error("Client metadata reached a product");
          const page = descriptors(app.id, params?.cursor);
          if (page === null) return new Response(null, { status: 503 });
          return reply(Array.isArray(page) ? { tools: page } : page);
        }
        default:
          counters.calls++;
          throw new Error("No product may run");
      }
    },
  });
  const client = await connectGateway({
    baseUrl: "https://mcp.example.com", slug: "acme", token: "workspace-fixture", mode,
    fetch: (url, init) => { counters.requests++; return gateway.fetch(new Request(url, init)); },
  });
  if (counters.requests !== 2 || counters.catalogs || contacted.size) throw new Error("Unexpected setup work");
  counters = empty();
  return {
    client, policy, advance(ms: number) { now += ms; },
    take() {
      const report = { ...counters, contacted: [...contacted] };
      counters = empty();
      contacted.clear();
      return report;
    },
  };
}

export const routes = ["all", "installed", "search", "describe", "compare", "page"] as const;
export async function trial(size: number, route: typeof routes[number]) {
  const apps = Array.from({ length: size }, (_, i) => catalogApp("sample-" + (i + 1)));
  const appId = apps.at(-1)!.id;
  const app = product(appId);
  const w = await workspace(apps, () => app.catalog, route === "all" ? "all" : "core");
  async function once() {
    switch (route) {
      case "all": {
        const found = new Set<string>();
        for await (const tool of w.client.tools()) found.add(tool.name);
        if (!found.has(appId + "_read7") || found.size !== CORE_TOOLS.length + size * 8) throw new Error("Incomplete catalog");
        break;
      }
      case "installed": {
        const list = await installedApps(w.client);
        if (list.length !== size || list.at(-1)?.id !== appId) throw new Error("Incomplete app list");
        break;
      }
      case "search": {
        const list = await searchAppTools(w.client, { appId, query: "example", limit: 3 });
        if (list.kind !== "ready" || list.matches !== 8 || list.tools.length !== 3 || !list.truncated) throw new Error("Search");
        break;
      }
      case "describe":
        await describeAppTool(w.client, { appId, tool: "read7" });
        break;
      case "compare":
        await requireCatalogMatch(w.client, app, ["read0", "read7"], { mode: "individual" });
        break;
      case "page":
        await requireCatalogMatch(w.client, app, ["read0", "read7"]);
        break;
    }
    const { contacted, ...counts } = w.take();
    if (counts.calls || w.policy.requests.length || (route !== "all" && contacted.some((id) => id !== appId))) {
      throw new Error("Unexpected downstream work");
    }
    return { ...counts, products: contacted.length };
  }
  return { size, route, first: await once(), repeat: await once() };
}

export async function report() {
  const observations = [];
  for (const size of [1, 32, 256]) {
    for (const route of routes) observations.push(await trial(size, route));
  }
  return { experiment: 1, core: CORE_TOOLS.length, page: TOOLS_PAGE_SIZE, toolsPerProduct: 8, observations };
}
