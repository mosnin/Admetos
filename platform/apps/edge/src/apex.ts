/** Same origin pilot for the Admetos site, Accounts and the dashboard.
 * The product router for other brands remains independent. */
export interface Apex {
  ACCOUNTS: Fetcher;
  ASSETS: Fetcher;
  WEB?: Fetcher;
  // Optional until the team gateway has both its Accounts registration
  // and Govern policy binding. The separate Personal reader stays on Accounts.
  MCP?: Fetcher;
  DASHBOARD_READY?: string;
}
const origin = "https://admetos.si";
const closed = (code: number) => new Response(null, { status: code, headers: { "Cache-Control": "no-store" } });
const go = (target: string, status = 302) =>
  new Response(null, { status, headers: { Location: target, "Cache-Control": "no-store" } });

const site = /^\/(?:$|_astro\/|index\.(?:html|md)$|(?:favicon-64|admetos-mark-96|apple-touch-icon)\.png$|(?:about|agents|changelog|contact|learn|legal|product|products|solutions|security)(?:\/|$))/;
const web = /^\/(?:api|auth|dashboard|r)(?:\/|$)/;

export async function dispatch(request: Request, env: Apex): Promise<Response> {
  const url = new URL(request.url);
  const read = request.method === "GET" || request.method === "HEAD";
  if (!["admetos.si", "www.admetos.si"].includes(url.host)) return closed(421);
  if (url.origin !== origin) {
    if (!read) return closed(403);
    url.protocol = "https:";
    url.host = "admetos.si";
    return go(url.href, 308);
  }
  const p = url.pathname;
  if (env.MCP && (p.startsWith("/mcp/") || p.startsWith("/.well-known/oauth-protected-resource/mcp/"))) {
    const teamPath = gatewayPath(p);
    if (teamPath) return forwardGateway(request, env.MCP, teamPath);
  }
  if (p === "/app") return read ? go("/dashboard") : closed(405);
  if (p === "/orgs" && read) return go("/dashboard/workspaces");
  if (p === "/sign-in" || p === "/signup") return read ? go("/dashboard") : closed(405);
  // Even asset-like paths below /admin belong exclusively to Accounts.
  if (p === "/admin" || p.startsWith("/admin/")) return env.ACCOUNTS.fetch(request);
  if (p === "/.well-known/admetos-app.json" || site.test(p) || /^\/[a-z0-9/-]+\.(?:md|html)$/.test(p)) {
    if (!read) return closed(405);
    // Never forward an Accounts session, query or OAuth response to marketing.
    const asset = new Request(origin + p, { method: request.method });
    const res = await env.ASSETS.fetch(asset);
    if (request.method !== "GET" || !res.body || !res.headers.get("content-type")?.startsWith("text/html")) return res;
    // The same visible entry serves signed in users and visitors. No personal cache variation.
    return new HTMLRewriter().on('a[href="/login"]', {
      element(el) { el.setAttribute("href", "/dashboard"); },
      text(chunk) { if (chunk.text.trim() === "Sign in") chunk.replace("Dashboard"); },
    }).transform(res);
  }
  if (web.test(p)) {
    // Preserve the native directory, product detail (including Poggle), agent
    // directory and governance pages on both sides of the rollout.
    if (read && p.startsWith("/dashboard/") && p !== "/dashboard/" && p.endsWith("/")) {
      return go(p.replace(/\/+$/, "") + url.search);
    }
    if (read && /^\/dashboard\/(?:new|workspaces|agents|activity|approvals|products(?:\/[a-z0-9_-]+)?)$/.test(p)) {
      return env.ACCOUNTS.fetch(request);
    }
    if (read && p === "/dashboard/overview") {
      url.pathname = "/dashboard";
      return env.ACCOUNTS.fetch(new Request(url.href, request));
    }
    if (env.DASHBOARD_READY !== "true" || !env.WEB) {
      if (read && (p === "/dashboard" || p === "/dashboard/")) return env.ACCOUNTS.fetch(request);
      if (read && (p === "/auth/login" || p.startsWith("/dashboard/"))) return go("/dashboard");
      return closed(503);
    }
    // A Vite build mounted under /dashboard keeps its own /welcome and assets.
    if (p === "/dashboard" || p.startsWith("/dashboard/")) {
      if (!read) return closed(405);
      const suffix = p.slice("/dashboard".length);
      if (suffix.startsWith("//")) return closed(400);
      if (/^\/(assets\/|theme-init\.js$|brand-mark-96\.png$|favicon\.svg$)/.test(suffix)) return env.WEB.fetch(new Request(origin + suffix, { method: request.method }));
      return env.WEB.fetch(new Request(origin + "/", { method: request.method }));
    }
    return env.WEB.fetch(request);
  }
  if (p === "/account" && !read) return closed(405);
  if (p === "/account" || p === "/account/") url.pathname = "/";
  const res = await env.ACCOUNTS.fetch(new Request(url.href, request));
  const loc = res.headers.get("Location");
  if (loc === "/" || loc === origin + "/") {
    const result = new Response(res.body, res);
    result.headers.set("Location", p.startsWith("/login") || p === "/welcome" || p === "/verify" ? "/dashboard" : "/account");
    return result;
  }
  if (res.headers.get("content-type")?.startsWith("text/html") && read && res.body) {
    return new HTMLRewriter().on('a[href="/"]', { element(el) { el.setAttribute("href", "/account"); } }).transform(res);
  }
  return res;
}

// Match only paths owned by the organization gateway. /mcp/apps is the
// Accounts catalog, /mcp/apps/poggle has its own direct Worker route.
const teamRoute = /^\/(?!apps(?:\/|$))[a-z][a-z0-9-]{0,38}[a-z0-9](?:\/all|\/approvals\/[a-zA-Z0-9_-]{1,180})?\/?$/;
const discovery = "/.well-known/oauth-protected-resource";
export function gatewayPath(path: string): string | undefined {
  const metadata = path.startsWith(discovery + "/mcp/") || path.startsWith("/mcp" + discovery + "/");
  const tail = metadata ? path.slice(discovery.length + 4) : path.slice(4);
  if ((!metadata && !path.startsWith("/mcp/")) || !teamRoute.test(tail) || (metadata && tail.includes("/approvals/"))) return;
  return (metadata ? discovery : "") + "/mcp" + tail.replace(/\/$/, "");
}
const gatewayHeaders = new Set([
  "authorization", "content-type", "accept", "origin", "mcp-protocol-version", "mcp-session-id",
  "cf-connecting-ip", "access-control-request-method", "access-control-request-headers", "traceparent",
]);
async function forwardGateway(request: Request, service: Fetcher, path: string) {
  const next = new Request(origin + path, request);
  for (const key of Array.from(next.headers.keys())) {
    if (!gatewayHeaders.has(key.toLowerCase())) next.headers.delete(key);
  }
  try {
    const res = await service.fetch(next);
    if (res.status >= 300 && res.status < 400) return closed(502);
    if (!res.headers.has("set-cookie")) return res;
    const filtered = new Response(res.body, res);
    filtered.headers.delete("set-cookie");
    return filtered;
  } catch {
    // A product write may already have been attempted. Never resend it.
    return closed(503);
  }
}

export default { fetch: dispatch } satisfies ExportedHandler<Apex>;
