# Candor

Customer security reviews: share security evidence with outside reviewers under NDA, record exactly who saw what, and answer questionnaires from approved, cited sources, with a person approving every answer (ADR 0078, `docs/specs/candor.md`). Not live; the name is provisional until a trademark search clears it.

- `src/index.ts`: the composition root (environment, verifier, limiter, cron). No R2 binding: bytes live in Drive.
- `src/app.ts`: routes, security headers, closed error codes (`src/errors.ts`), the bus's deliveries and back-channel logout.
- `src/auth.ts`, `src/members.ts`: Accounts token verification through `@admetos/sdk`, and what Candor's own records refuse (a retired key, an ended workspace, a revoked agent, a removed or erased person).
- `src/lifecycle.ts`: the Accounts lifecycle events, applied once per delivery.
- `src/subscriptions.ts`, `src/outbox.ts`, `src/retention.ts`: the bus's subscriptions (secrets sealed at rest), the outbox (ADR 0060 delivery rules), pruning.
- `src/drive.ts`: the Drive port, Candor's `drive:app` token to its own app space (upload, file state, an in-Worker signed read, trash). No share, no link, no URL handed out.
- `src/evidence.ts`: evidence records, the gate in front of their bytes, Drive's `file.blocked`, `file.deleted` and `file.versioned`, and the validity sweep (`evidence.expiring`).
- `src/tools.ts`, `src/mcp.ts`: the one tool registry (`evidence_list`, `evidence_get`, `evidence_set_tier`, `evidence_restrict_tier`), which is also the manifest's `mcp.tools`, and the MCP endpoint with the floor applied to agent calls that did not come through the gateway.
- `src/core/`: the pure core ported from Atrium (expressions, the grant gate, crypto, the log chain and anchors, changesets, theme tokens, access flows). Every file there starts with the Atrium header.
- `src/log.ts`: the disclosure log over D1 (appends, bounded verify, anchors); `src/kek.ts`: key-encryption keys and re-wrap; `src/viewers.ts`: guests' sealed identities, keyed hashes, logged export and erasure.

`pnpm test` runs offline: an in-memory D1 over `node:sqlite`, a mock Accounts issuer, Drive in memory (`test/fake-drive.ts`), and the platform's conformance kit. Provenance of every file is in `PROVENANCE.md`.
