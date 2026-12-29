# Candor

Customer security reviews: share security evidence with outside reviewers under NDA, record exactly who saw what, and answer questionnaires from approved, cited sources, with a person approving every answer (ADR 0078, `docs/specs/candor.md`). Not live; the name is provisional until a trademark search clears it.

- `src/index.ts`: the composition root (environment, verifier, limiter, cron). No R2 binding: bytes live in Drive.
- `src/app.ts`: routes, security headers, closed error codes (`src/errors.ts`), the bus's deliveries and back-channel logout.
- `src/auth.ts`, `src/members.ts`: Accounts token verification through `@admetos/sdk` (back-channel logout tokens at Candor's OAuth client id, `CANDOR_CLIENT_ID`), and what Candor's own records refuse (a retired key, an ended workspace, a revoked agent, a removed or erased person); members' browser sessions.
- `src/signin.ts`: members' browser sign-in with Accounts (`/auth/login`, `/auth/callback`, `/auth/logout`): code and PKCE S256 with state and nonce, the exchange as a confidential client, the ID token and the access token both verified, a hashed server-side session in a `__Host-candor` cookie, and the CSRF token every form carries.
- `src/memberpages.ts`, `src/shell.ts`: the member pages at `/app`, server-rendered with no script: access requests and grants, the trust page (proposals, a rendered preview, publish, roll back, withdraw), reviews (draft, approve or reject each item, submit), the log's verification and, for owners and admins, its export, the access review CSV; evidence (upload into Candor's Drive space, add, change, confirm a new version, withdraw, with ids and URNs listed) and settings (the portal address and NDA text); and `/o/<kind>/<id>` as a page for a signed-in browser.
- `src/lifecycle.ts`: the Accounts lifecycle events, applied once per delivery.
- `src/subscriptions.ts`, `src/outbox.ts`, `src/retention.ts`: the bus's subscriptions (secrets sealed at rest), the outbox (ADR 0060 delivery rules), pruning.
- `src/drive.ts`: the Drive port, Candor's `drive:app` token to its own app space (upload, file state, an in-Worker signed read, trash). No share, no link, no URL handed out.
- `src/evidence.ts`: evidence records, the gate in front of their bytes, Drive's `file.blocked`, `file.deleted` and `file.versioned`, and the validity sweep (`evidence.expiring`).
- `src/tools.ts`, `src/mcp.ts`: the one tool registry, which is also the manifest's `mcp.tools`: the four `evidence_*` tools, the eight review and answer tools (M5), and the tools for access requests, revocation, disclosures, trust page proposals and roll back, and log verification. Granting, deciding a request and publishing have no tool. The MCP endpoint applies the floor to every agent call, receipt or not.
- `src/core/`: the pure core ported from Atrium (expressions, the grant gate, crypto, the log chain and anchors, changesets, theme tokens, access flows). Every ported file there starts with the Atrium header; `src/core/questionnaire.ts` (the question row, CSV and the matcher) was written new and says so.
- `src/log.ts`: the disclosure log over D1 (appends, guarded appends, bounded verify, anchors, retention of the oldest prefix, the paged export, itself logged); `src/disclosurelog.ts`: who may verify and export it, shared by `/v1/log/*`, `/app/log` and the `disclosure_log_verify` tool; `src/kek.ts`: key-encryption keys and re-wrap; `src/viewers.ts`: guests' sealed identities, keyed hashes, logged export and erasure.
- `src/portal.ts`: the reviewer portal at `/p/<slug>`: the published trust page, code, NDA, the viewer page and the gated bytes, server-rendered with a strict CSP and no script. `src/http.ts` holds its headers and body reading.
- `src/trustpage.ts`: trust page versions (propose, publish, roll back); `src/grants.ts`: requests, decisions, grants, revocation, signals, the cron's grant sweep, disclosure receipts and the access-review CSV.
- `src/watermark.ts`: pdf-lib renditions stamped with the guest's pseudonym; watermarks deter and trace copying, they do not prevent it. `src/mailer.ts`: the guest mailer port and its Postmark adapter. `src/events.ts`: the event types and the Inbox work card.
- `src/reviews.ts`: security reviews (M5): import from Drive (CSV, or XLSX through `src/xlsx.ts`, which needs no dependency), drafting by the deterministic matcher, a person approving each item (cite or reject), submit once and logged, the answer library, and staleness when Company OS commits a cited document. `src/drafting.ts`: the LLM `Drafter` port, off unless the workspace opts in, and its gateway adapter. `src/meter.ts`: the wallet port and the meter outbox (`candor.review`, `candor.answer_draft`, `candor.trust_page_day`).

## Add evidence from Admetos Files

Install the updated manifest with `drive:app` after applying Files migration 0065. A workspace owner or admin who can share the source can choose **Open with → Prepare evidence** in Files. Confirmation creates an independent attachment in Candor’s App files. Candor resolves the 15-minute delivery using the signed-in manager’s subject and the workspace’s installed app token. Review the title, tier, expiry and download settings before selecting **Add as evidence**. Leaving the form keeps the attachment and creates no evidence record. See [receiving a copy](../../docs/specs/files-products.md#review-a-copy-in-a-connected-product).

## Security and compliance documents

- `docs/threat-model.md`: STRIDE over the portal, the log, evidence, members, agents and imports; every row names the test that shows its mitigation, and the accepted risks are stated.
- `docs/control-map.md`: what Candor does, mapped to Trust Services Criteria identifiers. A readiness map, not an attestation: Admetos holds no SOC 2 report, and `test/copy.test.ts` fails on any claim of certification or compliance in Candor's code or docs. Every row cites evidence that exists; `test/docs.test.ts` enforces it.

## Subprocessors

Candor itself sends data to: Cloudflare (Workers, D1, Durable Objects: hosting and storage), Doppler (secrets: the KEK, HMAC, anchor and mail keys) and Postmark (one-time codes and notices to outside reviewers: their address and the message, with no links or tracking), and the platform's trace exporter when one is configured (ADR 0029). Evidence bytes stay in Admetos Drive. A model provider receives question text and citation URNs only if a workspace opts in to drafting, through Govern's gateway; none is wired today.

## Key rotation (KEK)

`CANDOR_KEK` is `<id>:<base64url 32 bytes>[,...]`, first current. To rotate: put the new key first and keep the old one second; the cron re-wraps up to 200 guests' data keys a minute; when `pendingRewrap` is 0 (no row has another `kek_id`), drop the old key. Dropping it earlier leaves those guests unreadable until it is put back. `test/kek-drill.test.ts` runs this drill through the Worker's real scheduled handler.

## Not in the Admetos app yet

Candor adds no surface to `apps/web`; people use Candor's own pages at `/app` after signing in with Accounts. ADR 0050 decision 12 and ADR 0051 decision 6 have the app link product records through Accounts' resolver and call a service only with a person token for that service's audience; a Candor surface would need a `SURFACES` entry, a Worker route and Candor's audience among the app's tokens. Candor serves its object links (`/o/<kind>/<id>`): JSON for a bearer token, a page for a signed-in browser, so the resolver's links open. The app surface is a follow-up once Candor is live, recorded in ADR 0078.

`pnpm test` runs offline: an in-memory D1 over `node:sqlite`, a mock Accounts issuer and a fake Accounts for browser sign-in on top of it (`test/fake-accounts.ts`, driven by a cookie-jar browser in `test/browser-kit.ts`), Drive and the wallet in memory (`test/fake-drive.ts`, `test/fake-wallet.ts`), a fake drafter, and the platform's conformance kit. `test/conformance.test.ts` and `test/delivery.test.ts` run the platform's conformance kit (including all ten delivery rules against the real outbox, and the ordering rule over a person's role and teams; the reaction rules are marked not applicable with the reason); `test/mcpjam.test.ts` runs the MCP check and holds the tool surface to `test/mcp-surface.json` (`MCP_CHECK_UPDATE=1` rewrites it). Provenance of every file is in `PROVENANCE.md`.
