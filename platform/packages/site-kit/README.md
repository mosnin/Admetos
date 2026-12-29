# @admetos/site-kit

The shared contract for every Admetos marketing, docs and help site (ADR 0008, 0009). Sites draw it in their own theme.

- `ecosystem.json`: brands, apex domains, MCP endpoints. `null` means unconfirmed, and sites omit it.
- `nav(brand, product, solutions)`: Product, Solutions, Company, then Docs and Sign in (Admetos-only).
- Nav entries name a Jiggicons id (`docs/design/icons.md`); sparkle and lightning ids are refused by `test/icons.guard.test.ts`.
- `agentInstalls(brand)`: the "Get started with your agent" rows for Claude, Codex and Grok; `marks/` holds their marks (MIT, from @lobehub/icons-static-svg).
- `LEGAL_PAGES`: the legal set every site ships under `/legal`.
- `tagConfigFromEnv(env)` + `startTags(config, { posthog: () => import("posthog-js"), sentry: () => import("@sentry/browser") })` + `consent`: the consent-gated tag layer. Pass only the loaders the site installed; a bundler cannot resolve a module named at runtime. Env names are in `TAG_ENV_VARS`.
- `securityHeaders({ tags, extra })`: the security headers every site sends (CSP, HSTS, nosniff, frame denial, referrer and permissions policy). A site writes them into `public/_headers` and `vercel.json` and checks them in its build; the policy allows only `'self'` until a tag is listed in `tags`, and `policyGaps(csp, env)` refuses an env that sets a tag id the policy does not allow.

Vendoring: copy `ecosystem.json`, `src/` and `marks/` into a site's `src/admetos/`. Install `posthog-js` and `@sentry/browser` only if the site sets their keys.

For a product published on the suite reader, set `guides.home`, `guides.help` and `guides.quickstart` together. The helpers keep subdomain defaults for the other products. Set `guides.agentSetup` when a direct MCP URL also requires connection-specific credentials or workspace delegation. In that case `agentInstalls` returns null and the site should link to the setup guide. Keep all credentials out of this registry.

## Search and agents (`src/seo.ts`)

Every page gets a `pageTitle`, a `metaDescription`, a `canonical` on the brand apex, and one `jsonLd` graph. Organization and WebSite go on every page, SoftwareApplication on home, BreadcrumbList on everything else. FAQPage is only for answers the page visibly shows. Offers appear only when real prices are passed.

Sites also serve two things for crawlers and agents:
- `robots.txt` from `robotsTxt`. It welcomes crawlers, AI crawlers included, and keeps app paths out.
- `llms.txt` from `llmsTxt`. Content pages also get a markdown twin at `<path>.md`. A site for the agent economy should be the easiest site for an agent to read.

`PAGE_TYPES` lists every page a site may ship and the condition that earns it. A page type whose condition is false is left out.
