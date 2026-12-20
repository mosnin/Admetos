# Candor

Customer security reviews: share security evidence with outside reviewers under NDA, record exactly who saw what, and answer questionnaires from approved, cited sources, with a person approving every answer (ADR 0078, `docs/specs/candor.md`). Not live; the name is provisional until a trademark search clears it.

- `src/index.ts`: the composition root (environment, verifier, limiter, cron). No R2 binding: bytes live in Drive.
- `src/app.ts`: routes, security headers, closed error codes (`src/errors.ts`), the bus's deliveries and back-channel logout.
- `src/auth.ts`, `src/members.ts`: Accounts token verification through `@admetos/sdk`, and what Candor's own records refuse (a retired key, an ended workspace, a revoked agent, a removed or erased person).
- `src/lifecycle.ts`: the Accounts lifecycle events, applied once per delivery.
- `src/subscriptions.ts`, `src/outbox.ts`, `src/retention.ts`: the bus's subscriptions (secrets sealed at rest), the outbox (ADR 0060 delivery rules), pruning.
- `src/drive.ts`: the Drive port, Candor's `drive:app` token to its own app space (upload, file state, an in-Worker signed read, trash). No share, no link, no URL handed out.
- `src/evidence.ts`: evidence records, the gate in front of their bytes, Drive's `file.blocked`, `file.deleted` and `file.versioned`, and the validity sweep (`evidence.expiring`).
- `src/tools.ts`, `src/mcp.ts`: the one tool registry (the four `evidence_*` tools and, from M5, the eight review and answer tools), which is also the manifest's `mcp.tools`, and the MCP endpoint with the floor applied to agent calls that did not come through the gateway.
- `src/core/`: the pure core ported from Atrium (expressions, the grant gate, crypto, the log chain and anchors, changesets, theme tokens, access flows). Every ported file there starts with the Atrium header; `src/core/questionnaire.ts` (the question row, CSV and the matcher) was written new and says so.
- `src/log.ts`: the disclosure log over D1 (appends, guarded appends, bounded verify, anchors, retention of the oldest prefix); `src/kek.ts`: key-encryption keys and re-wrap; `src/viewers.ts`: guests' sealed identities, keyed hashes, logged export and erasure.
- `src/portal.ts`: the reviewer portal at `/p/<slug>`: the published trust page, code, NDA, the viewer page and the gated bytes, server-rendered with a strict CSP and no script. `src/http.ts` holds its headers and body reading.
- `src/trustpage.ts`: trust page versions (propose, publish, roll back); `src/grants.ts`: requests, decisions, grants, revocation, signals, the cron's grant sweep, disclosure receipts and the access-review CSV.
- `src/watermark.ts`: pdf-lib renditions stamped with the guest's pseudonym; watermarks deter and trace copying, they do not prevent it. `src/mailer.ts`: the guest mailer port and its Postmark adapter. `src/events.ts`: the event types and the Inbox work card.
- `src/reviews.ts`: security reviews (M5): import from Drive (CSV, or XLSX through `src/xlsx.ts`, which needs no dependency), drafting by the deterministic matcher, a person approving each item (cite or reject), submit once and logged, the answer library, and staleness when Company OS commits a cited document. `src/drafting.ts`: the LLM `Drafter` port, off unless the workspace opts in, and its gateway adapter. `src/meter.ts`: the wallet port and the meter outbox (`candor.review`, `candor.answer_draft`, `candor.trust_page_day`).

`pnpm test` runs offline: an in-memory D1 over `node:sqlite`, a mock Accounts issuer, Drive and the wallet in memory (`test/fake-drive.ts`, `test/fake-wallet.ts`), a fake drafter, and the platform's conformance kit. `test/mcpjam.test.ts` runs the MCP check and holds the tool surface to `test/mcp-surface.json` (`MCP_CHECK_UPDATE=1` rewrites it). Provenance of every file is in `PROVENANCE.md`.
