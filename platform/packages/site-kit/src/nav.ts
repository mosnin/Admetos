import { type Brand, hosts, sharedDocs } from "./ecosystem.js";

/**
 * The navigation contract every brand site follows: Product, Solutions,
 * Company, then Docs as a plain link, then sign-in. Brands fill Product and
 * Solutions with their own pages; Company is shared so the ecosystem reads as
 * one family. Each site draws this in its own theme.
 */
export interface NavLink {
  label: string;
  href: string;
  description?: string;
  /** A Jiggicons id; the site renders it through its Icon component. */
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
    { label: "About", href: "/about", icon: "building" },
    { label: "Changelog", href: "/changelog", icon: "calendar" },
    { label: "Ecosystem", href: "https://admetos.org/products", description: "One Admetos account across every product.", icon: "globe" },
    ...(h ? [{ label: "Help center", href: h.help, icon: "headset" }] : []),
    { label: "Legal", href: "/legal", icon: "book" },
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
    docs: sharedDocs(b) ?? h?.docs ?? null,
    // Admetos is the only login: every product's sign-in is the Admetos-backed route on its own domain.
    signIn: b.signIn ?? "/sign-in",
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
