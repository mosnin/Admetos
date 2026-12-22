/** Same origin pilot for the Admetos site, Accounts and the dashboard.
 * The product router for other brands remains independent. */
export interface Apex {
  ACCOUNTS: Fetcher;
  ASSETS: Fetcher;
  WEB?: Fetcher;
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
  if (p === "/sign-in" || p === "/signup") return read ? go("/login?next=%2Faccount") : closed(405);
  if (p === "/.well-known/admetos-app.json" || site.test(p) || /^\/[a-z0-9/-]+\.(?:md|html)$/.test(p)) {
    if (!read) return closed(405);
    // Never forward an Accounts session, query or OAuth response to marketing.
    const asset = new Request(origin + p, { method: request.method });
    return env.ASSETS.fetch(asset);
  }
  if (p === "/admin" || p.startsWith("/admin/")) return closed(404);
  if (web.test(p)) {
    if (env.DASHBOARD_READY !== "true" || !env.WEB) {
      if (read && (p === "/auth/login" || p === "/dashboard" || p.startsWith("/dashboard/"))) return go("/account");
      return closed(503);
    }
    // A Vite build mounted under /dashboard keeps its own /welcome and assets.
    if (p === "/dashboard" || p.startsWith("/dashboard/")) {
      if (!read) return closed(405);
      const suffix = p.slice("/dashboard".length);
      if (suffix.startsWith("//")) return closed(400);
      if (/^\/(assets\/|theme-init\.js$|favicon\.svg$)/.test(suffix)) return env.WEB.fetch(new Request(origin + suffix, { method: request.method }));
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
    result.headers.set("Location", "/account");
    return result;
  }
  if (res.headers.get("content-type")?.startsWith("text/html") && read && res.body) {
    return new HTMLRewriter().on('a[href="/"]', { element(el) { el.setAttribute("href", "/account"); } }).transform(res);
  }
  return res;
}

export default { fetch: dispatch } satisfies ExportedHandler<Apex>;
