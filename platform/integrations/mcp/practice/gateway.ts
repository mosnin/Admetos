import {
  MCP_REVIEWED_ROUTES, MCP_SCOPES, McpBoundary, federatedToolName, mcpAccess, mcpBinding, mcpServiceRoute,
} from "../../../packages/contracts/src/index.js";
import { createGateway, type CatalogApp } from "../../../apps/mcp/src/gateway.js";
import { productRoutes } from "../../../apps/mcp/src/routes.js";
import type { practiceData } from "../../../e2e/test/mcp-practice-data.js";

export type Snapshot = Awaited<ReturnType<typeof practiceData>>;
export type Role = "member" | "agent" | "admin" | "owner";
type Options = { role: Role; tools: string[]; reads: boolean };

const origin = "https://gateway.practice.invalid";
const principal = "offline-fixture";
const noService = async (): Promise<never> => { throw Error("No live services in practice mode"); };

// The only supported product response is a listing. The actual gateway
// still checks the registration, the visible names and each definition.
function service(url: string, id: string, listing: unknown[]) {
  return {
    async fetch(req: Request) {
      if (req.url !== url || req.method !== "POST" || req.headers.get("authorization") !== "Bearer fixture-list-" + id ||
        req.headers.get("mcp-method") !== "tools/list") return noService();
      const frame = await req.json() as { method: string; id: number | string; params?: { cursor?: string } };
      if (frame.method !== "tools/list") return noService();
      const offset = Number(frame.params?.cursor ?? 0);
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > listing.length) return noService();
      return Response.json({
        jsonrpc: "2.0", id: frame.id, result: {
          resultType: "complete", tools: listing.slice(offset, offset + 100),
          ...(listing.length > offset + 100 ? { nextCursor: String(offset + 100) } : {}),
        },
      });
    },
  };
}

export async function practiceGateway(data: Snapshot, { role, tools, reads }: Options) {
  if (!["member", "agent", "admin", "owner"].includes(role) || new Set(tools).size !== tools.length ||
      data.policy.products.some(row => row.transport !== "service")) throw Error("Invalid practice selection");
  const kind = role === "agent" ? "agent" : "person";
  const selected = new Set(tools);
  const names = new Set<string>();
  const apps: CatalogApp[] = [];
  const bindings: Record<string, unknown> = {};
  for (const { product, name, listing } of data.products) {
    const { id, mcp, protocolVersion } = product;
    const available = kind === "agent" ? product.agentScopes ?? [] : product.scopes;
    const allowed = await mcpAccess([]).apply(product, available, kind, role);
    // Narrow a role using the issuer's normal custom boundary format.
    const chosen = (allowed?.tools ?? []).filter(t =>
      (!reads || t.effect === "read") && (!selected.size || selected.has(federatedToolName(id, t.name))));
    if (allowed && chosen.length) {
      const boundary = McpBoundary.parse({
        version: 1, mode: "custom", graph: false,
        apps: [{ app: id, binding: await mcpBinding(product), tools: chosen.map(t => t.name), scopes: allowed.scopes }],
      });
      const grant = await mcpAccess([], boundary).apply(product, available, kind, role);
      if (!grant || grant.tools.length !== chosen.length) throw Error("Inconsistent practice selection");
      apps.push({ id, name, mcp, protocolVersion, ...grant });
      for (const tool of grant.tools) names.add(federatedToolName(id, tool.name));
    }
    const local = new Set(chosen.map(t => t.name));
    bindings[mcpServiceRoute(id, mcp).binding] = service(mcp, id, listing.filter(t => local.has(t.name)));
  }
  if (!names.size || tools.some(t => !names.has(t))) throw Error("Unavailable practice selection");

  const gateway = createGateway({
    origin, issuer: "https://issuer.practice.invalid", enterprise: true,
    log: () => undefined,
    verify: async token => {
      if (token !== principal) return noService();
      return {
        kind, sub: kind === "person" ? "usr_practice1" : "agt_practice1", scope: MCP_SCOPES.join(" "),
        org: { id: "org_practice1", slug: "practice", name: "Offline practice", role },
      };
    },
    accounts: {
      catalog: async (_, _signal, only) => apps.filter(app => !only || app.id === only),
      catalogSet: async (_, _signal, ids) => ids.flatMap(id => apps.find(app => app.id === id) ?? []),
      exchange: async (_, id, _signal, permit) => {
        const app = apps.find(a => a.id === id);
        if (permit?.purpose !== "list" || !app) return noService();
        return { access_token: "fixture-list-" + id, scope: app.scopes.join(" ") };
      },
      graphToken: noService,
    },
    // Every route is a private binding to a function in this process.
    // There is no HTTP, DNS, graph, policy, storage or product fallback.
    routes: productRoutes(MCP_REVIEWED_ROUTES, bindings, data.policy),
    fetch: noService, resolve: noService, connect: noService,
  });
  return {
    names,
    counts: Object.fromEntries(apps.map(app => [app.id, app.tools!.length])),
    async request(init: RequestInit) {
      const headers = new Headers(init.headers);
      headers.set("authorization", "Bearer " + principal);
      return gateway.fetch(new Request(origin + "/practice", { ...init, headers }));
    },
  };
}
