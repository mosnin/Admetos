# @admetos/site-kit

The shared contract for every Admetos marketing, docs and help site (ADR 0008, 0009). Sites draw it in their own theme.

- `ecosystem.json`: brands, apex domains, MCP endpoints. `null` means unconfirmed, and sites omit it.
- `nav(brand, product, solutions)`: Product, Solutions, Company, then Docs and Sign in (Admetos-only).
- `agentInstalls(brand)`: the "Get started with your agent" rows for Claude, Codex and Grok; `marks/` holds their marks (MIT, from @lobehub/icons-static-svg).
- `LEGAL_PAGES`: the legal set every site ships under `/legal`.
- `tagConfigFromEnv(env)` + `startTags(config)` + `consent`: the consent-gated tag layer. Env names are in `TAG_ENV_VARS`.

Vendoring: copy `ecosystem.json`, `src/` and `marks/` into a site's `src/admetos/`. Install `posthog-js` and `@sentry/browser` only if the site sets their keys.
