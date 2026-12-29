import { compileDefinitions, type CheckDefinition, type CheckListing } from "./definitions.js";
import { MCP_REVIEWED_ROUTES, mcpServiceRoute, McpDestination, Slug } from "@admetos/contracts";
import { checkWebhookEndpoint } from "@admetos/sdk/ssrf";
import { record } from "@admetos/sdk/mcp-wire";
import { tracedFetch } from "@admetos/sdk/trace";

/** Only deployment configuration names a service binding. A manifest,
 * catalog entry or RPC can never select an arbitrary Worker binding. */
type Fetcher = { fetch(request: Request): Promise<Response> };
type Send = (url: string, init: RequestInit) => Promise<Response>;
type Route = { url: string; send?: Send };
export interface ProductRoutes {
  accepts(id: string, url: string): boolean;
  /** Configured private service URL, available only under a definition review. */
  readService?: (id: string) => string | undefined;
  checkDefinition?: (id: string, url: string) => CheckDefinition;
  checkListing?: CheckListing;
  /** Provider-shaped catalogs must recheck link visibility on each
   * exact read assessment. This fact comes from operator review only. */
  hasProvider?: (id: string) => boolean;
  /** Eligible for explicit metadata reuse under this deployment. */
  cacheEligible?: (id: string) => boolean;
  connect(id: string, url: string, guardedPublicFetch: Send): Send;
}

function service(value: unknown) {
  if (!value || typeof (value as Fetcher).fetch !== "function") throw new Error("Missing MCP service binding");
  return tracedFetch((input, init) => (value as Fetcher).fetch(new Request(input, { ...init, redirect: "manual" })));
}

/** Avoid public DNS and TLS setup between Workers. Reject any other
 * origin on this port, even in the event of a future redirect bug. */
export function serviceFetch(base: string, binding: unknown): typeof fetch {
  const send = service(binding);
  const origin = new URL(base).origin;
  return (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== origin || url.username || url.password) throw new Error("Unexpected service origin");
    return send(input, init);
  };
}

export function productRoutes(config: string, env: object, policy?: unknown): ProductRoutes & { bindingsCurrent(env: object): boolean } {
  const release = policy === undefined ? undefined : compileDefinitions(policy);
  const checkDefinition = release?.check;
  const targets = release && new Map(release.routes.map(r => [r.app, r]));
  const invalid = () => new Error("Invalid MCP_ROUTES");
  if (typeof config !== "string" || config.length > 256 * 1024) throw invalid();
  let rows: unknown;
  if (config === MCP_REVIEWED_ROUTES) {
    rows = release?.routes;
  } else {
    try { rows = JSON.parse(config); } catch { throw invalid(); }
  }
  if (!Array.isArray(rows) || rows.length > 2048) throw invalid();
  const routes = new Map<string, Route>();
  const urls = new Set<string>();
  const bindings: { key: string; service: unknown }[] = [];
  for (const row of rows) {
    if (!record(row) || Object.keys(row).length !== 3 ||
        typeof row.app !== "string" || !Slug.safeParse(row.app).success || row.app === "admetos" ||
        typeof row.url !== "string" || !McpDestination.safeParse(row.url).success ||
        !checkWebhookEndpoint(row.url).ok || new URL(row.url).href !== row.url ||
        routes.has(row.app) || urls.has(row.url)) throw invalid();
    // Validate all active targets at startup, even rarely used routes.
    checkDefinition?.(row.app, row.url);
    // An inline list may suspend a route, never re-enable a disabled one
    // or promote a private service to a public network destination.
    if (targets) {
      const approved = targets.get(row.app);
      if (!approved || ("public" in approved) !== (row.public === true)) throw invalid();
    }
    urls.add(row.url);
    if (row.public === true) {
      routes.set(row.app, { url: row.url });
    } else {
      if (typeof row.binding !== "string" || row.binding !== mcpServiceRoute(row.app, row.url).binding ||
          !Object.hasOwn(env, row.binding)) throw invalid();
      const target = (env as Record<string, unknown>)[row.binding];
      const send = service(target);
      bindings.push({ key: row.binding, service: target });
      routes.set(row.app, { url: row.url, send });
    }
  }
  return {
    checkDefinition,
    readService: release ? id => {
      const route = routes.get(id);
      return route?.send ? route.url : undefined;
    } : undefined,
    checkListing: release?.checkListing,
    hasProvider: release?.hasProvider,
    cacheEligible: id => !!routes.get(id)?.send && release?.staticReview(id) === true,
    // Check only services actually captured by this deployment. Public and
    // disabled rows have no binding. Unrelated Worker settings stay unread.
    bindingsCurrent(candidate) {
      for (const binding of bindings) {
        if (!Object.hasOwn(candidate, binding.key) ||
            (candidate as Record<string, unknown>)[binding.key] !== binding.service) return false;
      }
      return true;
    },
    accepts: (app, url) => routes.get(app)?.url === url,
    connect(app, url, guardedPublicFetch) {
      const route = routes.get(app);
      if (!route || route.url !== url) throw new Error("Product destination is not enabled");
      return (target, init) => {
        if (target !== url || init.method !== "POST") throw new Error("Unexpected product request");
        return (route.send ?? guardedPublicFetch)(url, { ...init, redirect: "manual" });
      };
    },
  };
}
