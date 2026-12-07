import data from "../ecosystem.json" with { type: "json" };

export interface Brand {
  id: string;
  name: string;
  /** Apex domain. The marketing site and the app share it (path routing). Null until confirmed. */
  domain: string | null;
  theme: string | null;
  repo?: string;
  tagline: string | null;
  category: string;
  /** Streamable HTTP MCP endpoint agents connect to, when the product has one. */
  mcp?: string;
  /** The product's own sign-in route (it hands off to Admetos). Defaults to /sign-in. */
  signIn?: string;
}

export interface Company {
  name: string;
  domain: string;
  legalName: string | null;
  address: string | null;
  privacyEmail: string | null;
  securityEmail: string | null;
  accounts: string;
}

export const company: Company = data.company;
export const brands: readonly Brand[] = data.brands;

export function brand(id: string): Brand {
  const found = brands.find((b) => b.id === id);
  if (!found) throw new Error(`Unknown brand ${id}`);
  return found;
}

/** Where each surface of a brand lives. Docs and help are subdomains; the app shares the apex. */
export function hosts(b: Brand) {
  if (!b.domain) return null;
  return {
    site: `https://${b.domain}`,
    app: `https://${b.domain}`,
    docs: `https://docs.${b.domain}`,
    help: `https://help.${b.domain}`,
  };
}

/** The docs quickstart every "get started" link points at. One path, served by the shared docs engine. */
export function quickstart(b: Brand): string | null {
  const h = hosts(b);
  return h ? `${h.docs}/docs/getting-started/quickstart` : null;
}

/** The ecosystem strip for a footer: every other brand with a confirmed domain. */
export function siblings(id: string): Brand[] {
  return brands.filter((b) => b.id !== id && b.domain);
}

/** The legal operator line. Never invents a legal entity: falls back to the brand name only. */
export function operatorLine(b: Brand, year: number): string {
  const owner = company.legalName ?? company.name;
  return b.id === "admetos" ? `© ${year} ${owner}` : `© ${year} ${owner}. ${b.name} is an Admetos product.`;
}
