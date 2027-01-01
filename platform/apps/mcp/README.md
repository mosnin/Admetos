# apps/mcp

The MCP gateway: one address per org, `https://mcp.admetos.org/<org slug>`, serving the tools of every installed app that declares `mcp.url`. A Cloudflare Worker whose only state is its rate limit counters and the calls it holds for approval, each in a Durable Object, and its autonomy meters in D1. ADR 0012; spec `docs/specs/mcp-gateway.md`.

Two addresses, one token: `/<slug>` lists nine tools that work with every product (`admetos_search`, `admetos_describe`, `admetos_call`, `admetos_object`, `admetos_related`, `admetos_brief`, `admetos_fitness`, `admetos_approval`, `admetos_undo`); `/<slug>/all` also lists every federated tool, 100 per page. Both call any `<app>_<tool>`.

- `src/gateway.ts`: protected resource metadata, auth, JSON-RPC, federation, the core tools.
- `src/search.ts`: ranking tools by intent.
- `src/graph.ts`: the shared graph at the event bus (cards and links).
- `src/downstream.ts`: a minimal MCP client for the apps (JSON or SSE replies, no redirects, size cap).
- `src/accounts.ts`: the catalog and the token exchanges (per app, and the graph token) at Accounts.
- `src/limits.ts`: the rate limit defaults and per-org overrides (ADR 0023).
- `src/policy.ts`, `src/govern.ts`: the policy decision point, the approvals at Govern and the service token (ADR 0025, 0026).
- `src/waitpoint.ts`: calls held for approval, run at most once (ADR 0026).
- `src/autonomy.ts`: the autonomy meters: agents' calls, the decisions they got and what they reached, counted in memory, flushed to D1 in batches, and the report the console reads (`AutonomyReports` in `src/index.ts`). They observe and never enforce; `mcp.budget_shadow` logs a call a default budget would have held.
- `src/policy.ts`: the policy decision point port, its Govern adapter and an in-memory one for tests, what a call does from the manifest, and the decision cache (ADR 0025).
- `src/index.ts`: composition root.

For a fixed set of tools, use the [single-product listing](../../docs/specs/mcp-gateway.md#request-one-products-definitions). A Fabric1 client can request three guide tools in one call. The gateway still checks every action against the caller's current authority.

## Configuration

| Name | Kind | What |
| --- | --- | --- |
| `ISSUER` | var | Accounts' issuer |
| `PUBLIC_ORIGIN` | var | Defaults to `https://mcp.admetos.org` |
| `MCP_CLIENT_ID` | var | The gateway's web client at Accounts (manifest id `mcp`, first party) |
| `MCP_CLIENT_SECRET` | secret | Its secret |
| `EVENTS_URL` | var | The event bus, for `admetos_object`, `admetos_related`, `admetos_brief` and `admetos_fitness`. Unset: they answer that the graph is unavailable |
| `RATE_LIMITER` | Durable Object | `RateLimitCounter`, the rate limit counters (one object per org and per unauthenticated address). Unset: each isolate counts alone |
| `RATE_LIMITS` | var | Optional per-org caps, JSON: `{"<org id>": {"call": {"principal": 300, "org": 2000}}}`. Defaults and refusals: `docs/specs/mcp-gateway.md`, "Rate limits" |
| `POLICY_URL` | var | Govern, the policy decision point every tool call is put to (ADR 0025). Unset: every call is refused |
| `HELD_CALLS` | Durable Object | `HeldCallStore`, one object per call held for approval (ADR 0026). Unset: a call that needs approval is refused |
| `METERS` | D1 | The autonomy meters, database `admetos-mcp` (`migrations/`; `wrangler d1 migrations apply admetos-mcp`). Unset: nothing is counted and the console's Autonomy report says the meters are not connected |
| `POLICY_SECRET` | secret | Development only: a fixed credential at Govern (at least 32 characters) in place of the service token, which the gateway otherwise mints with `MCP_CLIENT_ID` and `MCP_CLIENT_SECRET`. Govern refuses it in production |

`pnpm test` runs offline against a fake Accounts and fake apps. `pnpm mcp:check` runs MCPJam's checks against the gateway in process and compares its tools with `test/mcp-surface*.json` (`docs/testing/mcp.md`); the OAuth flow with the real Accounts is `e2e/test/mcp-oauth.test.ts`. To look by hand: `pnpm dev`, then `npx @mcpjam/inspector@latest` against `http://localhost:8787/<slug>`.
