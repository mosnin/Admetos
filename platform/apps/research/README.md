# Research

Web research with citations and read-only tools from a tool catalog, for every agent on Admetos (ADR 0033, `docs/specs/research.md`).

- `src/providers.ts`: the `ResearchProvider` port, the Parallel adapter and a deterministic fake.
- `src/catalog.ts`: the `ToolCatalog` port, the treg.to adapter and a fake.
- `src/meter.ts`: the wallet port (holds and captures at billing) and an in-memory wallet for tests.
- `src/service.ts`: the operations, receipts, task lifecycle and catalog rules.
- `src/mcp.ts`, `src/app.ts`: the MCP endpoint and REST routes. `src/index.ts` is the composition root.

`pnpm test` runs offline against the fakes. Secrets for a deployment are listed in `wrangler.toml`; without them the matching routes answer 503.
