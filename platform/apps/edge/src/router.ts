/**
 * The apex router (ADR 0008). One brand domain serves both its marketing site
 * and its app: marketing is a static Astro build, the app is the product.
 * This decides, per request, which origin answers. It holds no state.
 */

import { SECURITY_HEADERS } from "@admetos/sdk/headers";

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

/** The trace context edge sends upstream: its child span, and whether the client's trace was continued. */
export interface UpstreamTrace {
  traceparent: string;
  /** False when edge started the trace: the client's `tracestate` belongs to no trace that exists, so it is dropped. */
  continued: boolean;
}

/**
 * Every header a framework or library reads a client address from. A client
 * can send any of them; only edge's own value may reach the origin, or a
 * product that reads one edge did not set would rate limit and audit an
 * address the client chose.
 */
export const CLIENT_ADDRESS_HEADERS = [
  "x-forwarded-for",
  "x-real-ip",
  "forwarded",
  "cf-connecting-ip",
  "cf-connecting-ipv6",
  "true-client-ip",
  "x-client-ip",
  "x-cluster-client-ip",
  "client-ip",
  "fastly-client-ip",
  "x-original-forwarded-for",
  "forwarded-for",
  "x-forwarded",
] as const;

/**
 * Headers the origin may trust. Anything the client sent under these names is
 * replaced. The client's address is Cloudflare's `cf-connecting-ip` on the
 * request edge received (Cloudflare sets it; a client cannot), sent on as
 * `x-forwarded-for`, `x-real-ip` and `cf-connecting-ip`, and nothing else.
 */
export function forwardHeaders(incoming: Headers, publicHost: string, clientIp: string | null, trace?: UpstreamTrace): Headers {
  const headers = new Headers(incoming);
  for (const name of ["x-forwarded-host", "x-forwarded-proto", ...CLIENT_ADDRESS_HEADERS]) headers.delete(name);
  headers.delete("host");
  headers.set("x-forwarded-host", publicHost);
  headers.set("x-forwarded-proto", "https");
  if (clientIp) {
    headers.set("x-forwarded-for", clientIp);
    headers.set("x-real-ip", clientIp);
    headers.set("cf-connecting-ip", clientIp);
  }
  if (trace) {
    headers.set("traceparent", trace.traceparent);
    if (!trace.continued) headers.delete("tracestate");
  }
  return headers;
}

/**
 * Referrer policy for a proxied page that sets none (ADR 0021). Not the
 * platform's `no-referrer`: a product may rely on a same-origin Referer or on
 * a checkout seeing its origin. This one never sends a path cross-origin and
 * never sends anything to plain http.
 */
export const PROXY_REFERRER_POLICY = "strict-origin-when-cross-origin";

const FRAME_ANCESTORS = /(^|[;,])\s*frame-ancestors(\s|;|,|$)/i;

/**
 * The baseline edge adds to a proxied response (ADR 0021). A header the
 * product set is never touched; a missing one is filled. Framing is denied
 * only when the product said nothing about it (no `X-Frame-Options` and no
 * CSP `frame-ancestors`). Edge never adds a CSP or a Permissions-Policy to a
 * product's response: those depend on what the page loads and uses.
 */
export function addBaselineHeaders(headers: Headers): void {
  for (const name of ["strict-transport-security", "x-content-type-options"]) {
    if (!headers.has(name)) headers.set(name, SECURITY_HEADERS[name]!);
  }
  if (!headers.has("referrer-policy")) headers.set("referrer-policy", PROXY_REFERRER_POLICY);
  const framing = headers.has("x-frame-options") || FRAME_ANCESTORS.test(headers.get("content-security-policy") ?? "");
  if (!framing) headers.set("x-frame-options", SECURITY_HEADERS["x-frame-options"]!);
}
