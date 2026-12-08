# Admetos Connections

Apps connected once, for the account (ADR 0035). A person or a workspace
connects Gmail, Slack, GitHub and the rest in Accounts; every product and
agent on the account then uses the connection as far as its grants allow.
A Cloudflare Worker with D1 and a one-minute cron. Spec:
[`../../docs/specs/connections.md`](../../docs/specs/connections.md).

- The provider sits behind a port (`ConnectionsProvider` in the contracts).
  Composio is the first adapter (`src/composio.ts`); the composition root
  (`src/index.ts`) is the only other file that knows it. The provider key
  lives here and nowhere else; tokens stay at the provider.
- Connections are owned by a person or the org and granted to members,
  people, agents or products. One rule decides use (`mayUse`).
- Accounts manages them through `/v1/manage/*` with tokens it signs for
  itself; products call `/v1/toolkits`, `/v1/tools` and `/v1/execute`;
  the MCP gateway federates `/mcp` as `connections_<tool>`, with every tool
  declared in the manifest.
- Instant toolkits run on the provider's own account: a billing hold for
  the tool's bound, then the reported charge captured, capped at the hold.
- Every call leaves a receipt (arguments only as a hash) and a
  `tool.called` event through the outbox; events carry ids only.
- Accounts' lifecycle events revoke connections and grants
  (`/v1/lifecycle`), and the cron removes revoked ones at the provider.
- Migrations in `migrations/` are forward-only; the tests apply them from
  empty. Tests run offline against a fake provider and a fake Composio REST.

```sh
pnpm --filter @admetos/connections test
pnpm --filter @admetos/connections typecheck
```
