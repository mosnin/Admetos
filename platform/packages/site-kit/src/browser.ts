/**
 * Browser runtime for the tag layer. A site calls `startTags(config)` once from
 * its base layout and renders its own consent banner (in its theme) that calls
 * `consent.set(...)`. Nothing here draws UI.
 *
 * posthog-js and @sentry/browser are optional. A bundler only includes a module
 * it can see imported by a literal name, so the site passes the loaders it
 * installed: `startTags(config, { posthog: () => import("posthog-js") })`.
 * A loader that is not passed is simply not started.
 */
import { categoryOf, type ConsentCategory, type PixelId, type TagConfig } from "./tags.js";

type Choice = { analytics: boolean; marketing: boolean };
const KEY = "admetos_consent";
const listeners = new Set<(c: Choice) => void>();

type W = Window & Record<string, any>;
const w = () => window as unknown as W;

interface Consent {
  get(): Choice | null;
  set(choice: Choice): void;
  onChange(fn: (c: Choice) => void): () => boolean;
  allows(category: ConsentCategory, choice?: Choice | null): boolean;
}

export const consent: Consent = {
  /** Null until the visitor has chosen: show the banner exactly then. */
  get(): Choice | null {
    try {
      const raw = localStorage.getItem(KEY);
      const value = raw ? JSON.parse(raw) : null;
      return value && typeof value.analytics === "boolean" && typeof value.marketing === "boolean" ? value : null;
    } catch {
      return null;
    }
  },
  set(choice: Choice) {
    try {
      localStorage.setItem(KEY, JSON.stringify({ analytics: choice.analytics, marketing: choice.marketing }));
    } catch {
      /* Private mode: the choice holds for this page. */
    }
    for (const fn of listeners) fn(choice);
  },
  onChange(fn: (c: Choice) => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  allows(category: ConsentCategory, choice = consent.get()): boolean {
    if (category === "necessary") return true;
    return Boolean(choice?.[category]);
  },
};

function script(src: string, attrs: Record<string, string> = {}) {
  const el = document.createElement("script");
  el.async = true;
  el.src = src;
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  document.head.appendChild(el);
}

export interface Loaders {
  posthog?: () => Promise<any>;
  sentry?: () => Promise<any>;
}

const load = (loader?: () => Promise<any>) => (loader ? loader().catch(() => null) : Promise.resolve(null));

function gtag(...args: unknown[]) {
  const win = w();
  win.dataLayer = win.dataLayer || [];
  win.dataLayer.push(args);
}

function consentState(choice: Choice | null) {
  const a = choice?.analytics ? "granted" : "denied";
  const m = choice?.marketing ? "granted" : "denied";
  return { analytics_storage: a, ad_storage: m, ad_user_data: m, ad_personalization: m };
}

const pixelLoaders: Record<PixelId, (id: string) => void> = {
  meta(id) {
    const win = w();
    if (win.fbq) return;
    const fbq: any = (...a: unknown[]) => (fbq.callMethod ? fbq.callMethod(...a) : fbq.queue.push(a));
    fbq.queue = [];
    fbq.loaded = true;
    fbq.version = "2.0";
    win.fbq = win._fbq = fbq;
    script("https://connect.facebook.net/en_US/fbevents.js");
    fbq("init", id);
    fbq("track", "PageView");
  },
  linkedin(id) {
    const win = w();
    win._linkedin_partner_id = id;
    win._linkedin_data_partner_ids = [...(win._linkedin_data_partner_ids ?? []), id];
    script("https://snap.licdn.com/li.lms-analytics/insight.min.js");
  },
  x(id) {
    const win = w();
    if (win.twq) return;
    const twq: any = (...a: unknown[]) => (twq.exe ? twq.exe(...a) : twq.queue.push(a));
    twq.version = "1.1";
    twq.queue = [];
    win.twq = twq;
    script("https://static.ads-twitter.com/uwt.js");
    twq("config", id);
  },
  reddit(id) {
    const win = w();
    if (win.rdt) return;
    const rdt: any = (...a: unknown[]) => (rdt.sendEvent ? rdt.sendEvent(...a) : rdt.callQueue.push(a));
    rdt.callQueue = [];
    win.rdt = rdt;
    script("https://www.redditstatic.com/ads/pixel.js");
    rdt("init", id);
    rdt("track", "PageVisit");
  },
  tiktok(id) {
    script(`https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=${encodeURIComponent(id)}&lib=ttq`);
  },
  googleAds(id) {
    gtag("config", id);
  },
  bing(id) {
    const win = w();
    win.uetq = win.uetq || [];
    const el = document.createElement("script");
    el.async = true;
    el.src = "https://bat.bing.com/bat.js";
    el.onload = () => {
      const UET = win.UET;
      if (UET) win.uetq = new UET({ ti: id, q: win.uetq });
    };
    document.head.appendChild(el);
  },
};

/** Start every configured integration the current consent allows, and the rest when it changes. */
export function startTags(config: TagConfig, loaders: Loaders = {}) {
  if (typeof window === "undefined") return;
  const started = new Set<string>();
  const once = (key: string, fn: () => void) => {
    if (started.has(key)) return;
    started.add(key);
    fn();
  };

  // Consent Mode v2 defaults must precede any Google tag.
  gtag("consent", "default", { ...consentState(consent.get()), wait_for_update: 500 });

  let posthog: any = null;
  const apply = (choice: Choice | null) => {
    gtag("consent", "update", consentState(choice));
    if (posthog) posthog.set_config({ persistence: choice?.analytics ? "localStorage+cookie" : "memory" });

    if (config.gtm)
      once("gtm", () => {
        const base = config.gtm!.server ?? "https://www.googletagmanager.com";
        w().dataLayer.push({ "gtm.start": Date.now(), event: "gtm.js" });
        script(`${base}/gtm.js?id=${encodeURIComponent(config.gtm!.id)}`);
      });

    if (config.ga4 && consent.allows("analytics", choice))
      once("ga4", () => {
        script(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(config.ga4!.id)}`);
        gtag("js", new Date());
        gtag("config", config.ga4!.id, config.gtm?.server ? { server_container_url: config.gtm.server } : {});
      });

    for (const [pixel, pixelId] of Object.entries(config.pixels) as [PixelId, string][])
      if (consent.allows(categoryOf(pixel), choice)) once(`pixel:${pixel}`, () => pixelLoaders[pixel](pixelId));
  };

  if (config.posthog)
    once("posthog", async () => {
      const mod = await load(loaders.posthog);
      if (!mod) return;
      posthog = mod.default ?? mod;
      posthog.init(config.posthog!.key, {
        api_host: config.posthog!.host,
        persistence: consent.allows("analytics") ? "localStorage+cookie" : "memory",
        capture_pageview: "history_change",
      });
    });

  if (config.sentry)
    once("sentry", async () => {
      const Sentry = await load(loaders.sentry);
      Sentry?.init({ dsn: config.sentry!.dsn, environment: config.sentry!.environment, tracesSampleRate: 0.1 });
    });

  if (config.crisp)
    once("crisp", () => {
      const win = w();
      win.$crisp = win.$crisp || [];
      win.CRISP_WEBSITE_ID = config.crisp!.websiteId;
      script("https://client.crisp.chat/l.js");
    });

  if (config.featurebase)
    once("featurebase", () => {
      const win = w();
      win.Featurebase =
        win.Featurebase ||
        function (...a: unknown[]) {
          (win.Featurebase.q = win.Featurebase.q || []).push(a);
        };
      script("https://do.featurebase.app/js/sdk.js", { id: "featurebase-sdk" });
      win.Featurebase("initialize_feedback_widget", { organization: config.featurebase!.organization, placement: "right" });
    });

  apply(consent.get());
  consent.onChange(apply);
}
