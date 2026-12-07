/**
 * One tag layer for every Admetos surface (marketing, docs, help, apps).
 *
 * Shape of the decision:
 * - One config, read from public env vars, so a site never hardcodes an id.
 * - Everything is off unless its id is set. No vendor is required to run a site.
 * - Consent decides what loads. "necessary" is always on; "analytics" and
 *   "marketing" start denied and are granted by the visitor.
 * - Prefer one first-party pipe: the GTM container served through the tag
 *   server (Stape) on a subdomain of the brand. GA4, ad-platform conversion
 *   APIs and Dreamdata attach to that server container, which is where
 *   pixels belong once a brand runs one. The client pixels below are the
 *   fallback for a brand that has no tag server yet.
 */

export type ConsentCategory = "necessary" | "analytics" | "marketing";

export type PixelId = "meta" | "linkedin" | "x" | "reddit" | "tiktok" | "googleAds" | "bing";

export interface TagConfig {
  posthog?: { key: string; host: string };
  sentry?: { dsn: string; environment: string };
  gtm?: { id: string; server?: string };
  ga4?: { id: string };
  /** Client-side pixels, loaded only with marketing consent. */
  pixels: Partial<Record<PixelId, string>>;
  crisp?: { websiteId: string };
  featurebase?: { organization: string };
}

type Env = Record<string, string | undefined>;

const PIXEL_ENV: Record<PixelId, string> = {
  meta: "PUBLIC_META_PIXEL_ID",
  linkedin: "PUBLIC_LINKEDIN_PARTNER_ID",
  x: "PUBLIC_X_PIXEL_ID",
  reddit: "PUBLIC_REDDIT_PIXEL_ID",
  tiktok: "PUBLIC_TIKTOK_PIXEL_ID",
  googleAds: "PUBLIC_GOOGLE_ADS_ID",
  bing: "PUBLIC_BING_UET_ID",
};

/** Ids are identifiers, not code: refuse anything that could break out of a script string. */
const ID = /^[A-Za-z0-9_.:-]{1,128}$/;

function id(env: Env, key: string): string | undefined {
  const value = env[key]?.trim();
  if (!value) return undefined;
  if (!ID.test(value)) throw new Error(`${key} is not a valid id`);
  return value;
}

function httpsOrigin(env: Env, key: string): string | undefined {
  const value = env[key]?.trim();
  if (!value) return undefined;
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
    throw new Error(`${key} must be an https origin`);
  return url.origin;
}

export function tagConfigFromEnv(env: Env): TagConfig {
  const posthogKey = id(env, "PUBLIC_POSTHOG_KEY");
  const sentryDsn = env.PUBLIC_SENTRY_DSN?.trim();
  if (sentryDsn && new URL(sentryDsn).protocol !== "https:") throw new Error("PUBLIC_SENTRY_DSN must be https");
  const gtmId = id(env, "PUBLIC_GTM_ID");
  const ga4Id = id(env, "PUBLIC_GA4_ID");
  const crisp = id(env, "PUBLIC_CRISP_WEBSITE_ID");
  const featurebase = id(env, "PUBLIC_FEATUREBASE_ORG");
  const pixels: TagConfig["pixels"] = {};
  for (const [pixel, key] of Object.entries(PIXEL_ENV) as [PixelId, string][]) {
    const value = id(env, key);
    if (value) pixels[pixel] = value;
  }
  return {
    ...(posthogKey
      ? { posthog: { key: posthogKey, host: httpsOrigin(env, "PUBLIC_POSTHOG_HOST") ?? "https://us.i.posthog.com" } }
      : {}),
    ...(sentryDsn ? { sentry: { dsn: sentryDsn, environment: env.PUBLIC_SENTRY_ENVIRONMENT ?? "production" } } : {}),
    ...(gtmId ? { gtm: { id: gtmId, server: httpsOrigin(env, "PUBLIC_TAG_SERVER_URL") } } : {}),
    ...(ga4Id ? { ga4: { id: ga4Id } } : {}),
    pixels,
    ...(crisp ? { crisp: { websiteId: crisp } } : {}),
    ...(featurebase ? { featurebase: { organization: featurebase } } : {}),
  };
}

/** Which category each integration needs before it may load. */
export function categoryOf(tag: keyof TagConfig | PixelId): ConsentCategory {
  switch (tag) {
    case "sentry":
    case "crisp":
    case "featurebase":
    case "gtm": // GTM itself loads; Consent Mode inside it decides what fires.
      return "necessary";
    case "posthog": // PostHog loads cookieless before consent and persists only after.
    case "ga4":
      return "analytics";
    default:
      return "marketing";
  }
}

/** Every env var a site may set, for .env.example files and docs. */
export const TAG_ENV_VARS = [
  "PUBLIC_POSTHOG_KEY",
  "PUBLIC_POSTHOG_HOST",
  "PUBLIC_SENTRY_DSN",
  "PUBLIC_SENTRY_ENVIRONMENT",
  "PUBLIC_GTM_ID",
  "PUBLIC_TAG_SERVER_URL",
  "PUBLIC_GA4_ID",
  "PUBLIC_CRISP_WEBSITE_ID",
  "PUBLIC_FEATUREBASE_ORG",
  ...Object.values(PIXEL_ENV),
] as const;
