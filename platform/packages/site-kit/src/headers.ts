/**
 * Security headers for every Admetos site, served by the host from two files
 * the site commits: `public/_headers` (Netlify and Cloudflare Pages) and the
 * `headers` block of `vercel.json` (Vercel). A site writes both from
 * `securityHeaders()` and its build checks they still match.
 *
 * Shape of the decision:
 * - The policy allows only what a page loads. A site with no tag ids set loads
 *   nothing from another origin, so its policy is `'self'` and nothing else.
 * - Each integration in the tag layer (tags.ts, browser.ts) names the origins
 *   it needs here. A site turns one on by listing it in `tags`, and the build
 *   refuses an env that sets a tag id its policy does not allow, so a tag can
 *   never be switched on in the host and silently blocked in the browser.
 * - Inline scripts, style attributes and data: images and fonts stay allowed:
 *   the themes ship all of them (the build inlines small fonts as data: URLs) and
 *   these sites take no input to reflect. What the policy buys is no framing,
 *   no plugins, no foreign base or form targets, and no request to an origin
 *   the site did not name.
 *
 * Plain TypeScript with no imports, so a site's build script can import this
 * file directly with Node's type stripping.
 */

export type Directive =
  | "script-src"
  | "style-src"
  | "img-src"
  | "font-src"
  | "connect-src"
  | "frame-src"
  | "media-src"
  | "worker-src";

export type Sources = Partial<Record<Directive, string[]>>;

export type TagName =
  | "posthog"
  | "sentry"
  | "gtm"
  | "ga4"
  | "crisp"
  | "featurebase"
  | "meta"
  | "linkedin"
  | "x"
  | "reddit"
  | "tiktok"
  | "googleAds"
  | "bing";

const GOOGLE_ANALYTICS = ["https://*.google-analytics.com", "https://*.analytics.google.com", "https://*.googletagmanager.com"];

/** What each integration in the tag layer loads, by directive. */
export const TAG_SOURCES: Record<TagName, Sources> = {
  posthog: {
    "script-src": ["https://*.posthog.com"],
    "connect-src": ["https://*.posthog.com"],
    "worker-src": ["blob:"],
  },
  sentry: { "connect-src": ["https://*.sentry.io"] },
  gtm: {
    "script-src": ["https://www.googletagmanager.com"],
    "img-src": ["https://www.googletagmanager.com"],
    "connect-src": GOOGLE_ANALYTICS,
  },
  ga4: {
    "script-src": ["https://www.googletagmanager.com"],
    "img-src": GOOGLE_ANALYTICS,
    "connect-src": GOOGLE_ANALYTICS,
  },
  googleAds: {
    "script-src": ["https://www.googletagmanager.com", "https://www.googleadservices.com", "https://googleads.g.doubleclick.net"],
    "img-src": ["https://*.doubleclick.net", "https://www.google.com", "https://www.googleadservices.com"],
    "connect-src": ["https://*.doubleclick.net", "https://www.google.com", "https://www.googleadservices.com"],
    "frame-src": ["https://td.doubleclick.net", "https://www.googletagmanager.com"],
  },
  crisp: {
    "script-src": ["https://client.crisp.chat", "https://settings.crisp.chat"],
    "style-src": ["https://client.crisp.chat"],
    "font-src": ["https://client.crisp.chat"],
    "img-src": ["https://client.crisp.chat", "https://image.crisp.chat", "https://storage.crisp.chat"],
    "connect-src": [
      "https://client.crisp.chat",
      "https://storage.crisp.chat",
      "wss://client.relay.crisp.chat",
      "wss://stream.relay.crisp.chat",
    ],
    "frame-src": ["https://game.crisp.chat"],
    "media-src": ["https://client.crisp.chat"],
  },
  featurebase: {
    "script-src": ["https://do.featurebase.app"],
    "style-src": ["https://do.featurebase.app"],
    "img-src": ["https://*.featurebase.app"],
    "connect-src": ["https://*.featurebase.app"],
    "frame-src": ["https://*.featurebase.app"],
  },
  meta: {
    "script-src": ["https://connect.facebook.net"],
    "img-src": ["https://www.facebook.com"],
    "connect-src": ["https://www.facebook.com", "https://connect.facebook.net"],
  },
  linkedin: {
    "script-src": ["https://snap.licdn.com"],
    "img-src": ["https://px.ads.linkedin.com"],
    "connect-src": ["https://px.ads.linkedin.com"],
  },
  x: {
    "script-src": ["https://static.ads-twitter.com"],
    "img-src": ["https://analytics.twitter.com", "https://t.co"],
    "connect-src": ["https://analytics.twitter.com"],
  },
  reddit: {
    "script-src": ["https://www.redditstatic.com"],
    "img-src": ["https://alb.reddit.com"],
    "connect-src": ["https://alb.reddit.com", "https://pixel-config.reddit.com"],
  },
  tiktok: {
    "script-src": ["https://analytics.tiktok.com"],
    "img-src": ["https://analytics.tiktok.com"],
    "connect-src": ["https://analytics.tiktok.com"],
  },
  bing: {
    "script-src": ["https://bat.bing.com"],
    "img-src": ["https://bat.bing.com"],
    "connect-src": ["https://bat.bing.com"],
  },
};

/** The env var that switches each integration on (tags.ts reads the same names). */
export const TAG_ENV: Record<TagName, string> = {
  posthog: "PUBLIC_POSTHOG_KEY",
  sentry: "PUBLIC_SENTRY_DSN",
  gtm: "PUBLIC_GTM_ID",
  ga4: "PUBLIC_GA4_ID",
  crisp: "PUBLIC_CRISP_WEBSITE_ID",
  featurebase: "PUBLIC_FEATUREBASE_ORG",
  meta: "PUBLIC_META_PIXEL_ID",
  linkedin: "PUBLIC_LINKEDIN_PARTNER_ID",
  x: "PUBLIC_X_PIXEL_ID",
  reddit: "PUBLIC_REDDIT_PIXEL_ID",
  tiktok: "PUBLIC_TIKTOK_PIXEL_ID",
  googleAds: "PUBLIC_GOOGLE_ADS_ID",
  bing: "PUBLIC_BING_UET_ID",
};

export interface HeaderOptions {
  /** Integrations this site turns on. Each adds the origins in TAG_SOURCES. */
  tags?: TagName[];
  /** Further origins the site loads, by directive. */
  extra?: Sources;
}

const BASE: [string, string[]][] = [
  ["default-src", ["'self'"]],
  ["script-src", ["'self'", "'unsafe-inline'"]],
  ["style-src", ["'self'", "'unsafe-inline'"]],
  ["img-src", ["'self'", "data:"]],
  ["font-src", ["'self'", "data:"]],
  ["connect-src", ["'self'"]],
  ["media-src", ["'self'"]],
  ["worker-src", ["'self'"]],
  ["frame-src", ["'none'"]],
  ["object-src", ["'none'"]],
  ["base-uri", ["'self'"]],
  ["form-action", ["'self'"]],
  ["frame-ancestors", ["'none'"]],
];

/** The Content-Security-Policy value for a site. */
export function contentSecurityPolicy(options: HeaderOptions = {}): string {
  const policy = new Map(BASE.map(([name, values]) => [name, [...values]]));
  const add = (sources: Sources) => {
    for (const [name, values] of Object.entries(sources) as [Directive, string[]][]) {
      const list = policy.get(name)!;
      if (values.length && list[0] === "'none'") list.length = 0;
      for (const value of values) if (!list.includes(value)) list.push(value);
    }
  };
  for (const tag of options.tags ?? []) add(TAG_SOURCES[tag]);
  if (options.extra) add(options.extra);
  return [...[...policy].map(([name, values]) => `${name} ${values.join(" ")}`), "upgrade-insecure-requests"].join("; ");
}

/** Every header a site sends on every path, in order. */
export function securityHeaders(options: HeaderOptions = {}): [string, string][] {
  return [
    ["Content-Security-Policy", contentSecurityPolicy(options)],
    ["Strict-Transport-Security", "max-age=63072000; includeSubDomains"],
    ["X-Content-Type-Options", "nosniff"],
    ["X-Frame-Options", "DENY"],
    ["Referrer-Policy", "strict-origin-when-cross-origin"],
    ["Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()"],
  ];
}

/** The `/*` block of a `_headers` file (Netlify, Cloudflare Pages). */
export function headersFileBlock(headers: [string, string][]): string {
  return ["/*", ...headers.map(([key, value]) => `  ${key}: ${value}`)].join("\n") + "\n";
}

/** The `headers` entry of `vercel.json`. */
export function vercelHeaders(headers: [string, string][]) {
  return [{ source: "/(.*)", headers: headers.map(([key, value]) => ({ key, value })) }];
}

/** A CSP value as directive -> sources. */
export function parsePolicy(value: string): Map<string, string[]> {
  const policy = new Map<string, string[]>();
  for (const part of value.split(";")) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) policy.set(name.toLowerCase(), values);
  }
  return policy;
}

/** The port a scheme uses when none is written, as CSP matching reads it. */
const DEFAULT_PORTS: Record<string, string> = { "http:": "80", "https:": "443", "ws:": "80", "wss:": "443" };

/**
 * Whether a source list allows a URL (an absolute http(s), ws(s), data: or blob: URL). Ports are matched the way a
 * browser matches them: a source without a port allows only its scheme's default port, and a default port written
 * out (`:443` on https) is the same as none.
 */
export function sourceAllows(list: string[], url: string): boolean {
  if (list.includes("'none'")) return false;
  const parsed = new URL(url);
  if (parsed.protocol === "data:" || parsed.protocol === "blob:") return list.includes(parsed.protocol);
  return list.some((source) => {
    if (source === parsed.protocol) return true;
    const match = /^([a-z][a-z0-9+.-]*):\/\/(\*\.)?([^/:]+)(?::(\d+))?$/i.exec(source);
    if (!match) return false;
    const [, scheme, wildcard, host, port] = match;
    if (`${scheme!.toLowerCase()}:` !== parsed.protocol) return false;
    const fallback = DEFAULT_PORTS[parsed.protocol];
    if ((port === undefined ? fallback : String(Number(port))) !== (parsed.port || fallback)) return false;
    const name = parsed.hostname.toLowerCase();
    return wildcard ? name.endsWith(`.${host!.toLowerCase()}`) : name === host!.toLowerCase();
  });
}

type Env = Record<string, string | undefined>;

/**
 * What a policy fails to allow for the tag ids set in `env`: one line per gap,
 * empty when every configured integration can load. Covers the origins a site
 * chooses itself (a PostHog host, the tag server, the Sentry DSN) as well.
 */
export function policyGaps(csp: string, env: Env): string[] {
  const policy = parsePolicy(csp);
  const list = (name: Directive) => policy.get(name) ?? policy.get("default-src") ?? [];
  const gaps: string[] = [];
  for (const [tag, key] of Object.entries(TAG_ENV) as [TagName, string][]) {
    if (!env[key]?.trim()) continue;
    for (const [name, values] of Object.entries(TAG_SOURCES[tag]) as [Directive, string[]][])
      for (const value of values)
        if (!list(name).includes(value)) gaps.push(`${key} is set, so ${name} needs ${value} (add "${tag}" to the site's tags)`);
  }
  const custom: [string, Directive[], string | undefined][] = [
    ["PUBLIC_POSTHOG_HOST", ["script-src", "connect-src"], env.PUBLIC_POSTHOG_KEY?.trim() ? env.PUBLIC_POSTHOG_HOST : undefined],
    ["PUBLIC_TAG_SERVER_URL", ["script-src", "connect-src"], env.PUBLIC_GTM_ID?.trim() ? env.PUBLIC_TAG_SERVER_URL : undefined],
    ["PUBLIC_SENTRY_DSN", ["connect-src"], env.PUBLIC_SENTRY_DSN],
  ];
  for (const [key, names, value] of custom) {
    if (!value?.trim()) continue;
    const origin = new URL(value.trim()).origin;
    for (const name of names)
      if (!sourceAllows(list(name), origin)) gaps.push(`${key} is ${origin}, which ${name} does not allow (pass it in extra)`);
  }
  return gaps;
}
