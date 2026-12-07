# apps/mcp

The MCP gateway: one address per org, `https://mcp.admetos.org/<org slug>`, serving the tools of every installed app that declares `mcp.url`. A Cloudflare Worker with no storage. ADR 0012; spec `docs/specs/mcp-gateway.md`.

- `src/gateway.ts`: protected resource metadata, auth, JSON-RPC, federation.
- `src/downstream.ts`: a minimal MCP client for the apps (JSON or SSE replies, no redirects, size cap).
- `src/accounts.ts`: the catalog and the token exchange at Accounts.
- `src/index.ts`: composition root.

## Configuration

| Name | Kind | What |
| --- | --- | --- |
| `ISSUER` | var | Accounts' issuer |
| `PUBLIC_ORIGIN` | var | Defaults to `https://mcp.admetos.org` |
| `MCP_CLIENT_ID` | var | The gateway's web client at Accounts (manifest id `mcp`, first party) |
| `MCP_CLIENT_SECRET` | secret | Its secret |

`pnpm test` runs offline against a fake Accounts and fake apps.
