import { describe, expect, it } from "vitest";
import { agentInstalls, brand, brands, categoryOf, hosts, nav, operatorLine, siblings, tagConfigFromEnv, TAG_ENV_VARS } from "../src/index.js";

describe("ecosystem", () => {
  it("has unique ids and apex domains without schemes", () => {
    expect(new Set(brands.map((b) => b.id)).size).toBe(brands.length);
    for (const b of brands) if (b.domain) expect(b.domain).toMatch(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
  });
  it("puts docs and help on subdomains and the app on the apex", () => {
    expect(hosts(brand("operate"))).toEqual({
      site: "https://operate.to",
      app: "https://operate.to",
      docs: "https://docs.operate.to",
      help: "https://help.operate.to",
    });
    expect(hosts(brand("pipes"))).toBeNull();
  });
  it("never links a brand whose domain is unconfirmed", () => {
    expect(siblings("operate").every((b) => b.domain)).toBe(true);
  });
  it("never invents a legal entity", () => {
    expect(operatorLine(brand("govern"), 2026)).toBe("© 2026 Admetos. Govern is an Admetos product.");
  });
});

describe("navigation", () => {
  it("is Product, Solutions, Company and Docs, signing in through Admetos", () => {
    const n = nav(brand("operate"), [{ label: "Tasks", href: "/product/tasks" }], [{ label: "Agencies", href: "/solutions/agencies" }]);
    expect(n.docs).toBe("https://docs.operate.to");
    expect(n.signIn).toBe("/sign-in");
    expect(n.company.map((l) => l.label)).toContain("Legal");
  });
  it("refuses an empty Product or Solutions menu", () => {
    expect(() => nav(brand("operate"), [], [])).toThrow();
  });
});

describe("get started with your agent", () => {
  it("offers Claude, Codex and Grok in that order, against the brand's MCP endpoint", () => {
    const rows = agentInstalls(brand("operate"))!;
    expect(rows.map((r) => r.id)).toEqual(["claude", "codex", "grok"]);
    expect(rows[0]!.command).toBe("claude mcp add --transport http operate https://operate.to/api/mcp");
    expect(JSON.parse(rows[2]!.command).tools[0].server_url).toBe("https://operate.to/api/mcp");
  });
  it("is absent for a product with no MCP endpoint", () => {
    expect(agentInstalls(brand("pipes"))).toBeNull();
  });
});

describe("tags", () => {
  it("is empty without env, so no vendor is required", () => {
    expect(tagConfigFromEnv({})).toEqual({ pixels: {} });
  });
  it("reads ids, a first-party tag server and pixels", () => {
    const c = tagConfigFromEnv({
      PUBLIC_POSTHOG_KEY: "phc_test",
      PUBLIC_GTM_ID: "GTM-TEST",
      PUBLIC_TAG_SERVER_URL: "https://sst.operate.to/",
      PUBLIC_META_PIXEL_ID: "123",
    });
    expect(c.posthog).toEqual({ key: "phc_test", host: "https://us.i.posthog.com" });
    expect(c.gtm).toEqual({ id: "GTM-TEST", server: "https://sst.operate.to" });
    expect(c.pixels).toEqual({ meta: "123" });
  });
  it("refuses ids that could escape into script and non-https endpoints", () => {
    expect(() => tagConfigFromEnv({ PUBLIC_GTM_ID: "x');alert(1)//" })).toThrow();
    expect(() => tagConfigFromEnv({ PUBLIC_GTM_ID: "G", PUBLIC_TAG_SERVER_URL: "http://sst.example" })).toThrow();
    expect(() => tagConfigFromEnv({ PUBLIC_SENTRY_DSN: "http://k@o.example/1" })).toThrow();
  });
  it("gates ads behind marketing consent and analytics behind analytics consent", () => {
    expect(categoryOf("meta")).toBe("marketing");
    expect(categoryOf("ga4")).toBe("analytics");
    expect(categoryOf("sentry")).toBe("necessary");
    expect(TAG_ENV_VARS).toContain("PUBLIC_TIKTOK_PIXEL_ID");
  });
});
