# Collab

The collab service (ADR 0064, `docs/specs/collab.md`): rooms, presence, comments, the inbox and history from `@admetos/collab`, deployed as one Worker with a Durable Object per room over D1.

- `src/index.ts`: the composition root. The default export serves the REST routes to person and agent tokens for `urn:admetos:collab`; `CollabService` is RPC for bound Workers that verified the caller themselves (the dashboard's Worker binds it as `COLLAB`).
- `src/verify.ts`: who is calling, from the bearer token. App tokens are refused.

The [MCP handler](src/mcp.ts) accepts scoped delegation from the [global gateway](../../docs/mcp.md) for discussions and the caller's notifications. It uses the product audience `urn:admetos:app:collab` with `collab:read` and `collab:inbox`. Apply every package migration including `0002_mcp_discussions.sql` and verify the private Drive binding before enabling this route.

Deploy: create the D1 database, put its id in `wrangler.toml`, apply `packages/collab/migrations`, then `wrangler deploy`. `ABLY_API_KEY` and `EVENTS_TOKEN` are optional. The `DRIVE` service binding (Drive's `DriveStore`) opens Drive files' rooms (ADR 0073); deploy Drive first.

`pnpm test` runs offline against a mock issuer.
