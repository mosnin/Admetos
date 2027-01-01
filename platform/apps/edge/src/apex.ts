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
// Public entry points can share the apex with Agent Cloud. Only the two
// exact /company documents are public. /company/state and actions stay private.
const publicPage = /^\/(?:company|careers|developers|investors|lab|mission|news|portfolio|projects|systems|research(?:\/(?:hades|scorpio))?)\/?$/;
const siteFile = /^\/(?:(?:fonts\/[\w-]+\.woff2|sounds\/[\w.-]+(?:\/[\w.-]+)*\.wav)|(?:sitemap|feed)\.xml|robots\.txt|(?:Bencho-MIT|LobeHub-MIT|Inter-LICENSE|Apollo-Apache-2\.0)\.txt|(?:brand|marks)\/[a-z0-9-]+\.(?:png|svg))$/;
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
  if (p === "/helpcenter" || p === "/helpcenter/") return read ? go("https://help.admetos.si/", 308) : closed(405);
  if (p === "/app") return read ? go("/dashboard") : closed(405);
  if (p === "/orgs" && read) return go("/dashboard/workspaces");
  if (p === "/sign-in" || p === "/signup") return read ? go("/dashboard") : closed(405);
  // Even asset-like paths below /admin belong exclusively to Accounts.
  if (p === "/admin" || p.startsWith("/admin/")) return env.ACCOUNTS.fetch(request);
  if (p === "/.well-known/admetos-app.json" || site.test(p) || publicPage.test(p) || siteFile.test(p) || /^\/[a-z0-9/-]+\.(?:md|html)$/.test(p)) {
    if (!read) return closed(405);
    // Never forward an Accounts session, query or OAuth response to marketing.
    const asset = new Request(origin + p, { method: request.method });
    const res = await env.ASSETS.fetch(asset);
    if (request.method !== "GET" || res.status !== 200 || !res.body) return res;
    const type = res.headers.get("content-type") ?? "";
    const html = type.startsWith("text/html");
    if (!html && !p.endsWith(".md")) return res;
    // Older marketing snapshots include public hosts in links, FAQ text, JSON-LD
    // and Markdown. Leave service hosts, mail addresses and unrelated domains alone.
    const body = (await res.text()).replace(
      /(?<![\w.@-])((?:help|docs)\.admetos|https:\/\/admetos)\.org(?![\w@:-]|\.[\w-])/g, "$1.si",
    );
    const headers = new Headers(res.headers);
    for (const key of ["content-length", "content-encoding", "etag", "last-modified"]) headers.delete(key);
    const page = new Response(body, { headers });
    if (!html) return page;
    // The same visible entry serves signed in users and visitors. No personal cache variation.
    return new HTMLRewriter().on('a[href="/login"]', {
      element(el) { el.setAttribute("href", "/dashboard"); },
      text(chunk) { if (chunk.text.trim() === "Sign in") chunk.replace("Dashboard"); },
    }).transform(page);
  }
  // The web session and Accounts share an origin here. End both sessions
  // when signing out from an Accounts page after visiting the dashboard.
  const hasWebSession = /(?:^|;\s*)__Host-admetos=[^;]+/.test(request.headers.get("cookie") ?? "");
  if (p === "/logout" && request.method === "POST" && env.DASHBOARD_READY === "true" && env.WEB && hasWebSession) {
    return env.WEB.fetch(new Request(origin + "/auth/logout", request));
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
    if (read && (p === "/dashboard/overview" || ((p === "/dashboard" || p === "/dashboard/") &&
        (url.searchParams.has("org") || url.searchParams.get("view") === "directory")))) {
      url.pathname = "/dashboard";
      return env.ACCOUNTS.fetch(new Request(url.href, request));
    }
    if (env.DASHBOARD_READY !== "true" || !env.WEB) {
      if (read && (p === "/dashboard" || p === "/dashboard/")) return env.ACCOUNTS.fetch(request);
      if (read && (p === "/auth/login" || p.startsWith("/dashboard/"))) return go("/dashboard");
      return closed(503);
    }
    // A dashboard mounted under /dashboard keeps its own /welcome and assets.
    if (p === "/dashboard" || p.startsWith("/dashboard/")) {
      if (!read) return closed(405);
      const suffix = p.slice("/dashboard".length);
      if (suffix.startsWith("//")) return closed(400);
      if (/^\/(assets\/|brand-mark-96\.png$)/.test(suffix)) return env.WEB.fetch(new Request(origin + suffix, { method: request.method }));
      // Skip loading the signed-in client for a first visit. The Web worker
      // validates the return path and authenticates every session as usual.
      if (request.method === "GET" && !hasWebSession) {
        return go("/auth/login?return_to=" + encodeURIComponent((suffix || "/") + url.search));
      }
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

export default { fetch: dispatch } satisfies ExportedHandler<Apex>;
