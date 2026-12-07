# apps/mcp

The MCP gateway: one address per org, `https://mcp.admetos.org/<org slug>`, serving the tools of every installed app that declares `mcp.url`. A Cloudflare Worker whose only state is its rate limit counters, in a Durable Object. ADR 0012; spec `docs/specs/mcp-gateway.md`.

Two addresses, one token: `/<slug>` lists five tools that work with every product (`admetos_search`, `admetos_describe`, `admetos_call`, `admetos_object`, `admetos_related`); `/<slug>/all` also lists every federated tool, 100 per page. Both call any `<app>_<tool>`.

- `src/gateway.ts`: protected resource metadata, auth, JSON-RPC, federation, the core tools.
- `src/search.ts`: ranking tools by intent.
- `src/graph.ts`: the shared graph at the event bus (cards and links).
- `src/downstream.ts`: a minimal MCP client for the apps (JSON or SSE replies, no redirects, size cap).
- `src/accounts.ts`: the catalog and the token exchanges (per app, and the graph token) at Accounts.
- `src/limits.ts`: the rate limit defaults and per-org overrides (ADR 0023).
- `src/index.ts`: composition root.

## Configuration

| Name | Kind | What |
| --- | --- | --- |
| `ISSUER` | var | Accounts' issuer |
| `PUBLIC_ORIGIN` | var | Defaults to `https://mcp.admetos.org` |
| `MCP_CLIENT_ID` | var | The gateway's web client at Accounts (manifest id `mcp`, first party) |
| `MCP_CLIENT_SECRET` | secret | Its secret |
| `EVENTS_URL` | var | The event bus, for `admetos_object` and `admetos_related`. Unset: they answer that the graph is unavailable |
| `RATE_LIMITER` | Durable Object | `RateLimitCounter`, the rate limit counters (one object per org and per unauthenticated address). Unset: each isolate counts alone |
| `RATE_LIMITS` | var | Optional per-org caps, JSON: `{"<org id>": {"call": {"principal": 300, "org": 2000}}}`. Defaults and refusals: `docs/specs/mcp-gateway.md`, "Rate limits" |

`pnpm test` runs offline against a fake Accounts and fake apps.
