import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  contentSecurityPolicy,
  headersFileBlock,
  parsePolicy,
  policyGaps,
  securityHeaders,
  sourceAllows,
  TAG_ENV,
  TAG_SOURCES,
  vercelHeaders,
  type TagName,
} from "../src/headers.js";
import { TAG_ENV_VARS } from "../src/tags.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../../..");
const ALL = Object.keys(TAG_SOURCES) as TagName[];
/**
 * What admetos.org (the site at the repository root, behind the root vercel.json proxy) loads from other origins:
 * the hero's poster and video, and the dither image every page's backdrop draws.
 */
const ADMETOS_ORG = {
  extra: {
    "img-src": ["https://images.pexels.com", "https://www.details.so"],
    "media-src": ["https://videos.pexels.com"],
  },
};

describe("security headers", () => {
  it("allow nothing from another origin when no tag is on", () => {
    const policy = parsePolicy(contentSecurityPolicy());
    for (const [, values] of policy) for (const value of values) expect(value).not.toMatch(/^(https?|wss?):/);
    expect(policy.get("frame-ancestors")).toEqual(["'none'"]);
    expect(policy.get("object-src")).toEqual(["'none'"]);
    expect(policy.get("base-uri")).toEqual(["'self'"]);
    expect(policy.get("form-action")).toEqual(["'self'"]);
  });

  it("send the headers every site needs", () => {
    const names = securityHeaders().map(([name]) => name);
    expect(names).toEqual([
      "Content-Security-Policy",
      "Strict-Transport-Security",
      "X-Content-Type-Options",
      "X-Frame-Options",
      "Referrer-Policy",
      "Permissions-Policy",
    ]);
  });

  it("allow every script and endpoint the tag layer loads once its tag is on", () => {
    const policy = parsePolicy(contentSecurityPolicy({ tags: ALL }));
    const code = ["browser.ts", "tags.ts"].map((f) => readFileSync(join(HERE, "../src", f), "utf8")).join("\n");
    const urls = [...code.matchAll(/["'`](https:\/\/[a-z0-9.-]+)[/"'`$]/gi)].map((m) => m[1]!);
    expect(urls.length).toBeGreaterThan(10);
    for (const url of urls) {
      const allowed = sourceAllows(policy.get("script-src")!, url) || sourceAllows(policy.get("connect-src")!, url);
      expect(allowed, url).toBe(true);
    }
  });

  it("switches each tag on by the env var the tag layer reads", () => {
    for (const key of Object.values(TAG_ENV)) expect(TAG_ENV_VARS).toContain(key);
  });

  it("replace frame-src 'none' when a tag needs frames", () => {
    expect(parsePolicy(contentSecurityPolicy({ tags: ["crisp"] })).get("frame-src")).toEqual(["https://game.crisp.chat"]);
  });

  it("refuse an env that turns on a tag the policy does not allow", () => {
    expect(policyGaps(contentSecurityPolicy(), {})).toEqual([]);
    expect(policyGaps(contentSecurityPolicy(), { PUBLIC_POSTHOG_KEY: "phc_1" }).join("\n")).toMatch(/PUBLIC_POSTHOG_KEY/);
    expect(policyGaps(contentSecurityPolicy({ tags: ["posthog"] }), { PUBLIC_POSTHOG_KEY: "phc_1" })).toEqual([]);
    expect(policyGaps(contentSecurityPolicy({ tags: ["crisp"] }), { PUBLIC_POSTHOG_KEY: "phc_1" })).not.toEqual([]);
  });

  it("refuse an origin the site chose itself until it is passed in extra", () => {
    const env = { PUBLIC_GTM_ID: "GTM-1", PUBLIC_TAG_SERVER_URL: "https://tags.example.com" };
    expect(policyGaps(contentSecurityPolicy({ tags: ["gtm"] }), env).join("\n")).toMatch(/PUBLIC_TAG_SERVER_URL/);
    const extra = { "script-src": ["https://tags.example.com"], "connect-src": ["https://tags.example.com"] };
    expect(policyGaps(contentSecurityPolicy({ tags: ["gtm"], extra }), env)).toEqual([]);
    const sentry = { PUBLIC_SENTRY_DSN: "https://k@o1.ingest.us.sentry.io/2" };
    expect(policyGaps(contentSecurityPolicy({ tags: ["sentry"] }), sentry)).toEqual([]);
  });

  it("match sources the way a browser does", () => {
    expect(sourceAllows(["https://*.posthog.com"], "https://us-assets.i.posthog.com/x.js")).toBe(true);
    expect(sourceAllows(["https://*.posthog.com"], "https://posthog.com.evil.test/x.js")).toBe(false);
    expect(sourceAllows(["https://*.posthog.com"], "http://us.i.posthog.com")).toBe(false);
    expect(sourceAllows(["'self'"], "https://cdn.example.com/a.js")).toBe(false);
    expect(sourceAllows(["'self'", "data:"], "data:image/svg+xml,x")).toBe(true);
    expect(sourceAllows(["'none'"], "https://example.com")).toBe(false);
  });

  it("match ports the way a browser does", () => {
    expect(sourceAllows(["https://a.example"], "https://a.example:8443/x")).toBe(false);
    expect(sourceAllows(["https://a.example"], "https://a.example:443/x")).toBe(true);
    expect(sourceAllows(["https://a.example:443"], "https://a.example/x")).toBe(true);
    expect(sourceAllows(["https://a.example:8443"], "https://a.example:8443/x")).toBe(true);
    expect(sourceAllows(["https://a.example:8443"], "https://a.example/x")).toBe(false);
    expect(sourceAllows(["wss://*.relay.example"], "wss://s.relay.example:444/")).toBe(false);
    expect(sourceAllows(["wss://*.relay.example:443"], "wss://s.relay.example/")).toBe(true);
    // A DSN on a port the policy does not name is a gap, not a pass.
    const dsn = { PUBLIC_SENTRY_DSN: "https://key@o1.ingest.sentry.io:8443/2" };
    expect(policyGaps(contentSecurityPolicy({ tags: ["sentry"] }), dsn).join("\n")).toMatch(/PUBLIC_SENTRY_DSN/);
    expect(policyGaps(contentSecurityPolicy({ tags: ["sentry"], extra: { "connect-src": ["https://o1.ingest.sentry.io:8443"] } }), dsn)).toEqual([]);
  });

  it("render the same headers for each host", () => {
    const headers = securityHeaders();
    expect(headersFileBlock(headers).split("\n")[0]).toBe("/*");
    expect(vercelHeaders(headers)[0]!.headers).toHaveLength(headers.length);
  });

  it("are sent by the admetos.org proxy at the repository root", () => {
    const vercel = JSON.parse(readFileSync(join(ROOT, "vercel.json"), "utf8"));
    expect(vercel.headers).toEqual(vercelHeaders(securityHeaders(ADMETOS_ORG)));
  });
});
