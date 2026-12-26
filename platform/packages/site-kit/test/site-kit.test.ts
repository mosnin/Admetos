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
    expect(hosts(brand("overkill"))).toBeNull();
  });
  it("keeps the pipes identity and uses Fabric1's published guides and MCP endpoint", async () => {
    const { quickstart } = await import("../src/ecosystem.js");
    const app = brand("pipes");
    expect(app.name).toBe("Fabric1");
    expect(hosts(app)?.site).toBe("https://fabric1.si");
    expect(quickstart(app)).toBe("https://docs.admetos.si/pipes/first-project");
    const one = [{ label: "x", href: "/x" }];
    const menu = nav(app, one, one);
    expect(menu.signIn).toBe("/login");
    expect(menu.docs).toBe("https://docs.admetos.si/pipes");
    expect(menu.company.find((link) => link.label === "Help center")?.href).toBe(menu.docs);
    expect(agentInstalls(app)![0]!.command).toBe("claude mcp add --transport http pipes https://fabric1.si/api/mcp");
    expect(siblings("admetos")).toContain(app);
    expect(quickstart({ ...app, domain: null })).toBeNull();
  });
  it("keeps the Admetos website, Help and Docs on the public .si domain", async () => {
    const { company, quickstart } = await import("../src/ecosystem.js");
    const admetos = brand("admetos");
    expect(company.domain).toBe("admetos.si");
    expect(hosts(admetos)).toMatchObject({
      site: "https://admetos.si",
      help: "https://help.admetos.si",
      docs: "https://docs.admetos.si",
    });
    expect(quickstart(admetos)).toBe("https://docs.admetos.si/docs/getting-started/quickstart");
  });
  it("points every quickstart at the docs engine's path", async () => {
    const { quickstart } = await import("../src/ecosystem.js");
    expect(quickstart(brand("govern"))).toBe("https://docs.govern.sh/docs/getting-started/quickstart");
    expect(quickstart(brand("overkill"))).toBeNull();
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
  it("uses each product's own sign-in route", () => {
    const one = [{ label: "x", href: "/x" }];
    expect(nav(brand("govern"), one, one).signIn).toBe("/login");
    expect(nav(brand("companyos"), one, one).signIn).toBe("/signin");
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
    expect(agentInstalls(brand("overkill"))).toBeNull();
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

describe("seo", async () => {
  const seo = await import("../src/seo.js");
  const op = brand("operate");
  it("titles pages without truncating the page name", () => {
    expect(seo.pageTitle(op)).toBe("Operate: A place for agents to finish their work.");
    expect(seo.pageTitle(op, "Pricing")).toBe("Pricing | Operate");
    expect(seo.pageTitle(op, "x".repeat(70))).toBe("x".repeat(70));
  });
  it("trims descriptions at a word boundary and refuses thin ones", () => {
    const d = seo.metaDescription("word ".repeat(60));
    expect(d.length).toBeLessThanOrEqual(155);
    expect(d.endsWith("…")).toBe(true);
    expect(() => seo.metaDescription("Too thin")).toThrow();
  });
  it("puts canonicals on the apex and none for an unconfirmed domain", () => {
    expect(seo.canonical(op, "/product/tasks/")).toBe("https://operate.to/product/tasks");
    expect(seo.canonical(op, "/")).toBe("https://operate.to/");
    expect(seo.canonical(brand("overkill"), "/")).toBeNull();
  });
  it("cannot be broken out of its script tag", () => {
    const out = seo.jsonLd(seo.faqLd([{ q: "</script><script>alert(1)</script>", a: "no" }]));
    expect(out).not.toContain("</script>");
    expect(JSON.parse(out)["@graph"][0]["@type"]).toBe("FAQPage");
  });
  it("links every brand to one organization and invents no offers", () => {
    expect(seo.organizationLd().sameAs).toContain("https://operate.to");
    expect(seo.softwareLd(op)).not.toHaveProperty("offers");
  });
  it("keeps the app out of search but discovery readable", () => {
    const r = seo.robotsTxt(op);
    expect(r).toContain("Disallow: /dashboard");
    expect(r).not.toContain("/.well-known");
    expect(r).toContain("Sitemap: https://operate.to/sitemap-index.xml");
  });
  it("writes llms.txt with the MCP endpoint and absolute links", () => {
    const t = seo.llmsTxt(op, "Tasks, docs and chat that people and agents share.", [{ title: "Product", links: [{ title: "Tasks", href: "/product/tasks" }] }]);
    expect(t.startsWith("# Operate")).toBe(true);
    expect(t).toContain("https://operate.to/api/mcp");
    expect(t).toContain("- [Tasks](https://operate.to/product/tasks)");
  });
});
