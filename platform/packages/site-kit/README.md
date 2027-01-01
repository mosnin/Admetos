# @admetos/site-kit

Shared contract for Admetos marketing, docs, help and workspace discovery. The [Apollo map](../../docs/design/MAPPING.md) describes the product boundaries.

- `ecosystem.json`: brands, apex domains, MCP endpoints. `null` means unconfirmed, and sites omit it.
- `nav(brand, product, solutions)`: Product, Solutions, Company, then Docs and Sign in (Admetos-only).
- [Apollo CSS](apollo.css) imports the canonical Orbit roles, native controls and local Inter face from Accounts. Use `@admetos/site-kit/apollo.css` in the workspace.
- `workspaceApps` describes the services that the global catalog can present. `tool-labels.json` supplies human names for their reviewed tool IDs. Visibility and grants come from live services.
- Navigation entries name [Lucide glyphs](../../docs/design/icons.md). Use an official mark for a client only when it identifies that client.
- `agentInstalls(brand)`: the "Get started with your agent" rows for Claude, Codex and Grok; `marks/` holds their marks (MIT, from @lobehub/icons-static-svg).
- `LEGAL_PAGES`: the legal set every site ships under `/legal`.
- `tagConfigFromEnv(env)` + `startTags(config, { posthog: () => import("posthog-js"), sentry: () => import("@sentry/browser") })` + `consent`: the consent-gated tag layer. Pass only the loaders the site installed; a bundler cannot resolve a module named at runtime. Env names are in `TAG_ENV_VARS`.
- `securityHeaders({ tags, extra })`: the security headers every site sends (CSP, HSTS, nosniff, frame denial, referrer and permissions policy). A site writes them into `public/_headers` and `vercel.json` and checks them in its build; the policy allows only `'self'` until a tag is listed in `tags`, and `policyGaps(csp, env)` refuses an env that sets a tag id the policy does not allow.

A separate consumer needs the registry, marks, notices and the resolved stylesheet with its fonts. Copying only the CSS import leaves it pointing outside the consumer. Install optional analytics packages only on a site that enables them.

## Search and agents (`src/seo.ts`)

Every page gets a `pageTitle`, a `metaDescription`, a `canonical` on the brand apex, and one `jsonLd` graph. Organization and WebSite go on every page, SoftwareApplication on home, BreadcrumbList on everything else. FAQPage is only for answers the page visibly shows. Offers appear only when real prices are passed.

Optional exports support crawlers and agents.
- `robots.txt` from `robotsTxt`. It welcomes crawlers, AI crawlers included, and keeps app paths out.
- `llms.txt` from `llmsTxt`. A consumer can also publish a markdown copy of its public content. The public build here uses the generated HTML and sitemap.

`PAGE_TYPES` lists every page a site may ship and the condition that earns it. A page type whose condition is false is left out.
