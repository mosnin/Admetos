# Admetos platform

**Building an app or connecting an agent?** Open the [v1 application guide](docs/sdk/v1/README.md). [Job Desk](docs/sdk/v1/first-read.md) adds one read to an existing product. The [Field Notes quickstart](docs/sdk/v1/quickstart.md) runs a generated product against an offline issuer and bus. The [shared record example](docs/sdk/v1/shared.md) uses an agent and two products. [Attach a file](docs/sdk/v1/attachments.md) adds a report photo using the app's Drive space. [ADR 0079](docs/adr/0079-application-sdk.md) records the proposed design and [verification](docs/sdk/v1/verification.md) separates the billion-profile routing study from measured storage behavior.

From this directory with pnpm 10.28.0, recent Node 22 or 24 and Python 3.11+ with `venv`, run `pnpm install --frozen-lockfile`, `pnpm sdk:check` and `pnpm sdk:kit ../../admetos-kit`. Choose an unused output path outside the workspace. The 0.10.0-rc.1 preview builds local packages without a registry login. [Create a project](docs/sdk/v1/project.md) from the kit without installing either sample. Try the [Python agent](docs/sdk/v1/python.md) from its offline wheel or use the generated TypeScript app.

For a Rust backend, [run an assigned read](docs/sdk/rust/first-read-1.27.md) with a person and an enrolled agent. The [Rust guide](docs/sdk/rust/README.md) covers architecture, migration, capacity and verification. [Decision 0082](docs/adr/0082-assigned-reads.md) records why both entry points share a transaction.

## Workspace

The shared layer under independent products: one account, one event backbone, one realtime port, one manifest, one conformance suite. The marketing site lives at the repository root; this directory is its own pnpm workspace.

| path | what |
|---|---|
| `packages/contracts` | Zod schemas and types every service and app shares: token claims, scopes, event envelope, realtime channels, app manifest |
| `packages/sdk` | `@admetos/sdk`: OIDC relying-party helpers, event creation and publishing, webhook signing, realtime port with Ably and memory adapters, manifest checks, event safety helpers (`@admetos/sdk/safety`, ADR 0024) |
| `rust/` | Native geometry and backend SDK, standalone read service and SQLite host example |
| `packages/conformance` | Mock issuer and the offline suite an app passes before listing |
| `packages/mcp-check` | The MCP server check every product runs, on MCPJam (`docs/testing/mcp.md`) |
| `packages/residents` | The runtime for always-on agents (residents, ADR 0054): lifecycle, wakes, budgets, the effect ledger and the floor behind ports, with memory and Durable Object adapters; an optional cheap triage route beside the work route, and skills a resident proposes after finished work and a person accepts (ADR 0077) |
| `apps/accounts` | Admetos Accounts: OAuth 2.1 / OIDC provider on Cloudflare Workers + D1 |
| [`apps/drive`](apps/drive/README.md) | [Files in Admetos](docs/specs/files.md) at `/files`, with private R2 storage, D1 metadata and a linked-product picker. [Try two local accounts](docs/testing/files-session.md#try-files-inside-admetos) or [trace a request](docs/design/files.md). |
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
