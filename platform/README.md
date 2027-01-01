# Admetos platform

[Global MCP](docs/mcp.md) · [User permissions](docs/specs/mcp-permissions.md) · [Client packages and skills](integrations/mcp/README.md) · [Add a product](docs/specs/mcp-product-guide.md) · [Release procedure](docs/runbooks/mcp.md)

Start with the [implementation and launch status](../IMPLEMENTATION.md). Build the public site from the repository root. The signed-in product and application Workers use this pnpm workspace. The [Apollo surface map](docs/design/MAPPING.md) lists the component sources and each product destination.

The shared layer under independent products includes one account, one event backbone, one realtime port, one manifest, one conformance suite. The marketing site lives at the repository root; this directory is its own pnpm workspace.

| path | what |
|---|---|
| `packages/contracts` | Zod schemas and types every service and app shares: token claims, scopes, event envelope, realtime channels, app manifest |
| `packages/sdk` | `@admetos/sdk`: OIDC relying-party helpers, event creation and publishing, webhook signing, realtime port with Ably and memory adapters, manifest checks, event safety helpers (`@admetos/sdk/safety`, ADR 0024) |
| `packages/conformance` | Mock issuer and the offline suite an app passes before listing |
| `packages/mcp-check` | The MCP server check every product runs, on MCPJam (`docs/testing/mcp.md`) |
| `packages/residents` | The runtime for always-on agents (residents, ADR 0054): lifecycle, wakes, budgets, the effect ledger and the floor behind ports, with memory and Durable Object adapters; an optional cheap triage route beside the work route, and skills a resident proposes after finished work and a person accepts (ADR 0077) |
| `apps/web` | Signed-in workspace, session vault and client setup at `/mcp`. Run `pnpm --filter @admetos/web build` before packaging its Worker. |
| `apps/mcp` | Workspace MCP gateway and embedded results view. See [operating requirements](docs/runbooks/mcp.md). |
| `apps/drive` and `apps/collab` | Files, requests, sharing, conversations, reactions and inbox activity. |
| `apps/candor` | Security evidence, access review, trust publishing, questionnaire review and the external reviewer experience. |
| `packages/site-kit` | [Shared Apollo roles, app names, domains, marks, tool labels and discovery](packages/site-kit/README.md). |
| `apps/accounts` | Admetos Accounts: OAuth 2.1 / OIDC provider on Cloudflare Workers + D1 |
| `apps/events` | Event bus on Workers + D1 + Queues: append-only log, signed webhooks, realtime notify, hop limits and cycle refusal, idempotency keys, per-subject order, pull consumers, backpressure (ADR 0024) |
| `apps/billing` | One wallet per workspace on Workers + D1: append-only ledger, holds, budgets, metering API, x402 and card top-ups, reconciliation, operator resolutions and reversals, rate limits (ADR 0017, 0022, 0023, `docs/specs/billing.md`) |
| `apps/cards` | The card vault on Workers + D1: references to cards people and workspaces keep at the provider (never a card number), grants that let one agent pay with one card within limits, the `pay` tool behind the gateway, lifecycle cut-offs (ADR 0036, `docs/specs/cards.md`) |
| `apps/connections` | Apps connected once for the account (ADR 0035): connections owned by a person or a workspace, grants to members, people, agents and products, a provider port with Composio as the first adapter, Instant tools paid from the wallet, an MCP endpoint the gateway federates (`docs/specs/connections.md`) |
| `apps/research` | Web research with citations (Parallel) and read-only tools from the tool catalog (treg.to) for every agent, behind provider-neutral ports, metered through the wallet with receipts, completion events and rate limits (ADR 0033, `docs/specs/research.md`) |
| `apps/messaging` | Text your agents from iMessage, WhatsApp, Telegram, SMS or email through your own account: verified handles, routing to the agent you choose per workspace, one send API with consent, STOP, limits and quiet hours, and approvals by reply (Photon behind a provider-neutral port; ADR 0037, `docs/specs/messaging.md`) |
| `e2e` | The demo end to end, offline: real Accounts, bus and MCP gateway in one process (`docs/demo.md`) |
| `docs/adr` | Decisions |
| `docs/specs` | Token, event, manifest and realtime specs |
| `docs/testing/mcp.md` | Testing MCP servers: the check, the snapshot, the inspector, optional evals |
| `docs/demo.md` | The demo script, beat by beat, with what is built and what is missing |
| `schemas` | JSON Schemas generated from contracts (`pnpm --filter @admetos/contracts schemas`) |

```sh
pnpm install
pnpm typecheck
pnpm test
```

Tests are offline and deterministic. Nothing here deploys on push.
