/**
 * The apex router (ADR 0008). One brand domain serves both its marketing site
 * and its app: marketing is a static Astro build, the app is the product.
 * This decides, per request, which origin answers. It holds no state.
 */

export interface HostRoute {
  /** Static site origin, e.g. the brand's Pages project. */
  site: string;
  /** Product origin. Absent for a host that is only a site (docs., help.). */
  app?: string;
  /** Path prefixes that always belong to the app. */
  appPaths?: string[];
}

export interface RouterConfig {
  hosts: Record<string, HostRoute>;
}

/** Paths every Admetos product owns: sign-in, its API, OAuth, the manifest, and the app shell. */
export const DEFAULT_APP_PATHS = [
  "/app",
  "/dashboard",
  "/api",
  "/sign-in",
  "/signin",
  "/login",
  "/sign-up",
  "/sign-out",
  "/oauth",
  "/onboarding",
  "/.well-known",
  "/_next",
];

export type Decision =
  | { kind: "redirect"; location: string }
  | { kind: "proxy"; target: "site" | "app"; url: string; fallbackToApp: boolean }
  | { kind: "unknown-host" };

const matches = (path: string, prefix: string) => path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`);

function origin(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash)
    throw new Error(`Origin must be a bare https origin: ${value}`);
  return url;
}

/** Validate the config once at startup, so a typo fails loudly rather than misrouting. */
export function parseConfig(raw: string): RouterConfig {
  const parsed = JSON.parse(raw) as RouterConfig;
  if (!parsed || typeof parsed.hosts !== "object") throw new Error("ROUTES must be {\"hosts\":{...}}");
  for (const [host, route] of Object.entries(parsed.hosts)) {
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) throw new Error(`Bad host ${host}`);
    origin(route.site);
    if (route.app) origin(route.app);
    for (const p of route.appPaths ?? []) if (!p.startsWith("/")) throw new Error(`App path must start with /: ${p}`);
  }
  return parsed;
}

export function decide(requestUrl: string, config: RouterConfig): Decision {
  const url = new URL(requestUrl);
  const host = url.hostname.toLowerCase();

  // One canonical address per brand: www goes to the apex.
  if (host.startsWith("www.") && config.hosts[host.slice(4)]) {
    const apex = new URL(url);
    apex.hostname = host.slice(4);
    return { kind: "redirect", location: apex.toString() };
  }

  const route = config.hosts[host];
  if (!route) return { kind: "unknown-host" };

  const appPaths = route.appPaths ?? DEFAULT_APP_PATHS;
  const toApp = Boolean(route.app) && appPaths.some((p) => matches(url.pathname, p));
  const base = origin(toApp ? route.app! : route.site);
  const target = new URL(url.pathname + url.search, base);
  return {
    kind: "proxy",
    target: toApp ? "app" : "site",
    url: target.toString(),
    // A path the site does not have may still be an app route nobody listed.
    fallbackToApp: !toApp && Boolean(route.app),
  };
}

/** Headers the origin may trust. Anything the client sent under these names is replaced. */
export function forwardHeaders(incoming: Headers, publicHost: string, clientIp: string | null): Headers {
  const headers = new Headers(incoming);
  for (const name of ["x-forwarded-host", "x-forwarded-proto", "x-forwarded-for", "forwarded", "x-real-ip"]) headers.delete(name);
  headers.delete("host");
  headers.set("x-forwarded-host", publicHost);
  headers.set("x-forwarded-proto", "https");
  if (clientIp) headers.set("x-forwarded-for", clientIp);
  return headers;
}
