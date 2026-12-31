import { type Brand, hosts } from "./ecosystem.js";

/**
 * The navigation contract every brand site follows: Product, Solutions,
 * Company, then Docs as a plain link, then sign-in. Brands fill Product and
 * Solutions with their own pages; Company is shared so the ecosystem reads as
 * one family. These actions share the Orbit control and link treatments.
 */
export interface NavLink {
  label: string;
  href: string;
  description?: string;
  /** Name of a Lucide glyph for the Orbit navigation item. */
  icon?: string;
}

export interface Nav {
  product: NavLink[];
  solutions: NavLink[];
  company: NavLink[];
  docs: string | null;
  signIn: string;
}

export function companyMenu(b: Brand): NavLink[] {
  const h = hosts(b);
  return [
    { label: "About", href: b.id === "admetos" ? "/company/" : "/about", icon: "building" },
    { label: "Connect an assistant", href: "https://admetos.org/connect/", icon: "plug" },
    { label: "Changelog", href: b.id === "admetos" ? "/news/" : "/changelog", icon: "calendar" },
    { label: "Ecosystem", href: "https://admetos.org/products", description: "One Admetos account across every product.", icon: "globe" },
    ...(h ? [{ label: "Help center", href: h.help, icon: "headset" }] : []),
    { label: "Legal", href: b.id === "admetos" ? "/legal/terms/" : "/legal", icon: "book" },
    { label: "Contact", href: "/contact", icon: "mail" },
  ];
}

export function nav(b: Brand, product: NavLink[], solutions: NavLink[]): Nav {
  if (!product.length || !solutions.length) throw new Error(`${b.name}: Product and Solutions need at least one page`);
  const h = hosts(b);
  return {
    product,
    solutions,
    company: b.id === "admetos" ? companyMenu(b).filter((l) => l.label !== "Ecosystem") : companyMenu(b),
    docs: h?.docs ?? null,
    // Admetos is the only login: every product's sign-in is the Admetos-backed route on its own domain.
    signIn: b.id === "admetos" ? "https://app.admetos.org/" : b.signIn ?? "/sign-in",
  };
}

/** Pages every site ships under /legal, sourced from one set of templates. */
export const LEGAL_PAGES = [
  { slug: "terms", title: "Terms of Service" },
  { slug: "privacy", title: "Privacy Policy" },
  { slug: "cookies", title: "Cookie Policy" },
  { slug: "acceptable-use", title: "Acceptable Use Policy" },
  { slug: "dpa", title: "Data Processing Addendum" },
  { slug: "subprocessors", title: "Subprocessors" },
  { slug: "security", title: "Security Policy" },
] as const;
