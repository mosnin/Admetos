# 0008 One family of sites: marketing, docs and help per brand

Status: accepted (2026-12-07)

## Context
Every brand needs a marketing site, documentation and a help center. Each brand has a purchased Astro theme (Lexington Themes, Astro 7 + Tailwind 4) that sets its look. The products already run as apps on their apex domains, and the marketing site must share that domain ("operate.to" is both).

## Decision
- **Astro, one theme per brand, fidelity kept.** Each brand's marketing site is built on the branch of its theme repository (private, as the themes are licensed). Content is adapted into the theme's sections; the theme's layout, type and motion are not redesigned.
- **Docs and help are two shared engines.** Docs run on zeroindex-theme and help on kaevo-theme. Each is one codebase that builds per brand (`BRAND=<id>`), with content in `src/content/<brand>/`. Per-brand docs live at `docs.<domain>` and help at `help.<domain>`. One engine keeps every brand's docs the same quality and moves them forward together.
- **Marketing and app share the apex domain through path routing.** A Cloudflare Worker on the apex serves marketing paths from the static Astro build and proxies everything else (`/app`, `/dashboard`, `/api`, `/sign-in`, `/oauth`, `/.well-known`, ...) to the product. Each brand lists its app path prefixes in one place in the router. No `www` or `app` subdomain.
- **One contract, many skins: `@admetos/site-kit`.** The kit holds the ecosystem registry (brands, domains, MCP endpoints), the navigation contract (Product, Solutions, Company, then Docs and sign-in), the "Get started with your agent" install rows (Claude, Codex, Grok), the legal page set, and the tag layer. Sites vendor it into `src/admetos/` and draw it in their own theme. A site never hardcodes another brand's domain.
- **Sign-in is Admetos everywhere.** Every "Sign in" points at the product's own `/sign-in`, which is Admetos-only (ADR 0001).
- **Icons are Jiggicons.** Sites render icons through one `Icon` component backed by the `jiggicons` package. The 80 free icons are used now. The paid set is fetched with `JIGGICONS_LICENSE_KEY` (an env var or `jiggicons login`, never committed) and the fetched source lives only in the private theme repos. Agent marks (Claude, Codex, Grok) are the vendors' own marks, not icons.
- **Honest content.** No invented customers, logos, quotes, metrics or legal entities. Where a fact is unknown (a domain, the legal entity), the kit holds `null` and the site omits it.

## Consequences
- A brand can change its theme without touching the kit, and the kit can change the ecosystem without touching any theme.
- Docs drift is one engine's problem, not fourteen.
- The edge router is a new single point of failure on each apex; it is static-first and holds no state.
