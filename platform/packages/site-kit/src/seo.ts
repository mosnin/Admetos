import { type Brand, company, brands, hosts } from "./ecosystem.js";

/**
 * Search and agent discoverability, shared by every brand site.
 *
 * Two readers matter: search engines and agents. Search gets titles,
 * descriptions, canonicals and JSON-LD. Agents get llms.txt and a markdown
 * twin of every page, because a site for the agent economy should be the
 * easiest site on the web for an agent to read.
 */

/** App paths a crawler must not index. Mirrors the edge router's app paths, minus /.well-known (discovery must stay readable). */
export const DEFAULT_SITE_DISALLOW = ["/app", "/dashboard", "/api", "/sign-in", "/signin", "/login", "/sign-up", "/sign-out", "/oauth", "/onboarding"];

const TITLE_MAX = 60;
const DESCRIPTION_MAX = 155;

/** "Page | Brand", or "Brand: tagline" for the home page. Drops the suffix rather than truncating the page name. */
export function pageTitle(b: Brand, page?: string): string {
  if (!page) return b.tagline ? `${b.name}: ${b.tagline}` : b.name;
  const full = `${page} | ${b.name}`;
  return full.length <= TITLE_MAX ? full : page;
}

/** Trim to a search snippet at a word boundary. Refuses an empty or one-word description. */
export function metaDescription(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.split(" ").length < 4) throw new Error(`Description too thin: "${clean}"`);
  if (clean.length <= DESCRIPTION_MAX) return clean;
  const cut = clean.slice(0, DESCRIPTION_MAX - 1);
  return `${cut.slice(0, cut.lastIndexOf(" ")).replace(/[,.;:]$/, "")}…`;
}

/** Absolute canonical URL on the brand's apex, or null while the domain is unconfirmed. */
export function canonical(b: Brand, path: string): string | null {
  const h = hosts(b);
  if (!h) return null;
  const clean = path === "/" ? "/" : `/${path.replace(/^\/+|\/+$/g, "")}`;
  return new URL(clean, h.site).toString();
}

type Json = Record<string, unknown>;

/** The operator. Every brand's Organization points here, so search sees one family. */
export function organizationLd(): Json {
  return {
    "@type": "Organization",
    "@id": `https://${company.domain}/#organization`,
    name: company.legalName ?? company.name,
    url: `https://${company.domain}`,
    sameAs: brands.filter((b) => b.domain && b.id !== "admetos").map((b) => `https://${b.domain}`),
  };
}

export function websiteLd(b: Brand): Json | null {
  const h = hosts(b);
  if (!h) return null;
  return { "@type": "WebSite", "@id": `${h.site}/#website`, name: b.name, url: h.site, publisher: { "@id": `https://${company.domain}/#organization` } };
}

/** The product itself. No price, rating or review unless the caller has a true one to give. */
export function softwareLd(b: Brand, opts: { offers?: { price: string; priceCurrency: string }[] } = {}): Json | null {
  const h = hosts(b);
  if (!h) return null;
  return {
    "@type": "SoftwareApplication",
    "@id": `${h.site}/#software`,
    name: b.name,
    url: h.site,
    description: b.tagline ?? undefined,
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    publisher: { "@id": `https://${company.domain}/#organization` },
    ...(opts.offers?.length ? { offers: opts.offers.map((o) => ({ "@type": "Offer", ...o })) } : {}),
  };
}

export function breadcrumbLd(b: Brand, trail: { name: string; path: string }[]): Json | null {
  if (!hosts(b) || !trail.length) return null;
  return {
    "@type": "BreadcrumbList",
    itemListElement: trail.map((t, i) => ({ "@type": "ListItem", position: i + 1, name: t.name, item: canonical(b, t.path) })),
  };
}

/** Only for questions the page visibly answers; search penalises hidden FAQ markup. */
export function faqLd(items: { q: string; a: string }[]): Json | null {
  if (!items.length) return null;
  return {
    "@type": "FAQPage",
    mainEntity: items.map((i) => ({ "@type": "Question", name: i.q, acceptedAnswer: { "@type": "Answer", text: i.a } })),
  };
}

export function articleLd(b: Brand, a: { headline: string; path: string; datePublished: string; dateModified?: string }): Json | null {
  const url = canonical(b, a.path);
  if (!url) return null;
  return {
    "@type": "Article",
    headline: a.headline,
    url,
    datePublished: a.datePublished,
    dateModified: a.dateModified ?? a.datePublished,
    publisher: { "@id": `https://${company.domain}/#organization` },
  };
}

/** One <script type="application/ld+json"> body holding a @graph. Escapes "<" so content can never close the tag. */
export function jsonLd(...nodes: (Json | null)[]): string {
  const graph = nodes.filter((n): n is Json => n !== null);
  return JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replace(/</g, "\\u003c");
}

/**
 * robots.txt. Crawlers, AI crawlers included, are welcome on the marketing
 * site: an agent that can read the product is a customer. The app's own paths
 * are private and never indexed.
 */
export function robotsTxt(b: Brand, opts: { disallow?: string[] } = {}): string {
  const h = hosts(b);
  const lines = ["User-agent: *", "Allow: /", ...[...DEFAULT_SITE_DISALLOW, ...(opts.disallow ?? [])].map((p) => `Disallow: ${p}`)];
  if (h) lines.push("", `Sitemap: ${h.site}/sitemap-index.xml`);
  return `${lines.join("\n")}\n`;
}

export interface LlmsSection {
  title: string;
  links: { title: string; href: string; note?: string }[];
}

/** llms.txt (llmstxt.org): what this product is and where its pages are, in the shape agents expect. */
export function llmsTxt(b: Brand, summary: string, sections: LlmsSection[]): string {
  const h = hosts(b);
  const abs = (href: string) => (h && href.startsWith("/") ? `${h.site}${href}` : href);
  const out = [`# ${b.name}`, "", `> ${b.tagline ?? summary}`, "", summary, ""];
  if (b.mcp) {
    if (b.guides?.agentSetup) {
      out.push(`Read [agent setup](${b.guides.agentSetup}) for access to ${b.mcp}. Check tools/list for the current grant.`, "");
    } else out.push(`Agents connect over MCP at ${b.mcp}.`, "");
  }
  if (h) out.push(`Docs: ${h.docs}`, "");
  for (const s of sections) {
    if (!s.links.length) continue;
    out.push(`## ${s.title}`, "");
    for (const l of s.links) out.push(`- [${l.title}](${abs(l.href)})${l.note ? `: ${l.note}` : ""}`);
    out.push("");
  }
  return out.join("\n");
}

/**
 * The page types a brand site ships, and the condition that earns each one.
 * A page type whose condition is false is left out, never faked.
 */
export const PAGE_TYPES = [
  { path: "/", when: "always" },
  { path: "/product/<feature>", when: "one per core capability the product really has" },
  { path: "/solutions/<use-case>", when: "one per real job the product does for a kind of team" },
  { path: "/agents", when: "always: how an agent connects (MCP command per client, scopes, what it can do)" },
  { path: "/pricing", when: "only when the product repo states prices or plans" },
  { path: "/integrations", when: "only listing integrations the code actually ships" },
  { path: "/security", when: "always: what the product does to protect data, nothing it does not" },
  { path: "/changelog", when: "always: from git history or release notes" },
  { path: "/compare/<alternative>", when: "only with verifiable, current, fair facts about both sides" },
  { path: "/learn/<topic>", when: "explainers the product team is qualified to write; evergreen search demand" },
  { path: "/customers", when: "only with real, consented customers; otherwise omit the route" },
  { path: "/about", when: "always" },
  { path: "/contact", when: "always" },
  { path: "/legal/<slug>", when: "always" },
] as const;
