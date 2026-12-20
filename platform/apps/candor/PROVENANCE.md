# Candor provenance

What Candor's code was built from, what was consulted and what was not, and how that was checked. Decision record: `docs/adr/0078-candor.md` decision 17. Notices: `THIRD_PARTY_NOTICES.md`, "Atrium".

## Sources

| source | licence | how it was used |
|---|---|---|
| Atrium, `https://github.com/mosnin/agentic-dataroom` at `aec71af853d1c2279633b358bee4f60995ee804c` | Apache-2.0; NOTICE "Atrium, Copyright 2026 The Atrium Authors" | read in full; the modules marked **port** below are adapted, with the header; the rest is either dropped, replaced by the platform, or rewritten |
| Admetos platform (`platform/apps/research`, `platform/apps/drive`, `platform/apps/accounts/src/mailer.ts`, `@admetos/sdk`, `@admetos/contracts`, `@admetos/conformance`, ADRs and specs) | Admetos's own | the template for layout, conventions and wiring; reused as dependencies, not copied |
| Public product behaviour and documentation of data rooms and trust centers | n/a | ideas at the level of "what a reviewer expects" only (NDA before view, a record of views, watermarks), never source, templates, copy or answer libraries |

Not consulted in building Candor (a rule for everyone who works on it, recorded here):

- Papermark source, schema, copy or assets (`mfts/papermark`, AGPLv3 and commercial), including `ee/` and `app/(ee)`.
- Coral Enterprise Edition (`ee/`) or any Coral image or configuration. Candor uses no Coral component.
- Source, templates or answer libraries of any trust-center or questionnaire vendor.
- SIG (Shared Assessments), CAIQ (CSA) or AICPA Trust Services Criteria text. Control identifiers such as "CC6.1" are used as identifiers only.

The only contact with Papermark's code was the mechanical scan below, run by a script that compares normalised token fingerprints and reports numbers; nobody read the matching Papermark text.

## Atrium's own provenance

Atrium's NOTICE says it is a clean-room implementation that took only publicly observable behaviour from Papermark and no Coral Enterprise code. That statement is the authors' own. Four of Atrium's five commits (`ec8b473`, `187fa08`, `699ed0b`, `aec71af`, all 2026-12-02) name `Claude <noreply@anthropic.com>` as author; the first (`1f000b7`) names `mosnin`. Because who holds copyright in the AI-authored commits is uncertain, Candor does **not** rely on any relicensing: it takes Atrium under Apache-2.0 as published, keeps the notice and marks every derived file. Atrium's reserved "files under `ee/`" clause is not carried over (Atrium has no such files). Atrium's `apps/web/src/styles.css` carries colour tokens (`#FF6FFF`, `#E44DE4`) that its NOTICE attributes to yoji's design language; that file is not used.

## Similarity scan (the M0 gate)

**Method.** Every `.ts`, `.tsx`, `.js`, `.mjs` and `.sql` file of Atrium at `aec71af` was compared with every such file of Papermark at commit `ed19717` (1,513 reference files, 1,151,390 distinct fingerprints). Comments are removed; every identifier that is not a keyword becomes `ID`, so renamed copies still match; the token stream is cut into overlapping 40-token windows and each window hashed. A file's score is the share of its windows found anywhere in Papermark. This catches copied or lightly edited code of about 40 tokens or more; it does not catch shorter fragments, `.css` files, or ideas.

**Result.** Highest score 12.9%, on `apps/api/src/env.ts` (16 of 124 windows): a 37-line TypeScript interface listing Cloudflare Worker bindings, a shape every Workers project writes. Every other file scored below 2.3%. No file Candor ports scored above 2.3%.

| Atrium file | windows | matched | score | Candor |
|---|---:|---:|---:|---|
| `apps/api/src/env.ts` | 124 | 16 | 12.90% | dropped (Candor's `Env` follows `apps/research`) |
| `packages/core/src/access.ts` | 1023 | 23 | 2.25% | port, reworked (link becomes grant, password gate removed) |
| `apps/api/src/store.ts` | 2283 | 20 | 0.88% | replaced by Drive |
| `apps/api/src/tools/handlers.ts` | 3682 | 32 | 0.87% | dropped |
| `apps/web/src/Viewer.tsx` | 3070 | 25 | 0.81% | dropped; the portal is rewritten |
| `packages/core/src/forms.ts` | 3788 | 26 | 0.69% | rewritten as the narrow questionnaire row |
| `apps/web/src/Admin.tsx` | 14187 | 81 | 0.57% | dropped |
| `packages/core/test/core.test.ts` | 5183 | 15 | 0.29% | port (tests of ported modules only) |
| `packages/core/src/theme.ts` | 1210 | 3 | 0.25% | port |
| `packages/core/src/flows.ts` | 1845 | 4 | 0.22% | port, reworked (closed node set) |
| `apps/api/src/routes/mcp.ts` | 1186 | 2 | 0.17% | rewritten on `apps/research/src/mcp.ts` |
| every other file (30) | | 0 | 0.00% | as listed below |

The files at 0.00%: `vitest.config.ts`, `packages/core/src/{index,policy,expr,analytics,changeset,audit,crypto,tools,planner}.ts`, `sim/{mcp-protocol,security,founder-raise,policy-guardrails}.sim.ts`, `sim/harness.ts`, `apps/web/vite.config.ts`, `apps/web/src/api.ts`, `apps/web/src/{main,FormRenderer,icons}.tsx`, `apps/api/build.mjs`, `apps/api/src/{lib,index,guard,auth,copilot}.ts`, `apps/api/src/tools/execute.ts`, `apps/api/src/routes/{admin,viewer}.ts`, `apps/api/migrations/0001_init.sql`.

**Reading.** Nothing reaches a level that suggests copying. The 2.25% on `access.ts` is 23 windows of normalised control flow in a 92-line file; it is ported only after rework (M2), and its rewritten parts are written from Candor's spec, not from Atrium's text. If a later scan of Candor's own tree finds any file above 5% against Papermark, that file is rewritten from the spec before it ships.

## Port, rewrite, drop

**Port** (adapted from Atrium; carries the header; listed in the notice):

| Atrium | Candor path | change |
|---|---|---|
| `packages/core/src/expr.ts` | `src/core/expr.ts` | none beyond names; used for tier rules, flow edges and `when` |
| `packages/core/src/access.ts` | `src/core/access.ts` | link becomes grant; password gate dropped; tiers, domain lists, view caps, expiry |
| `packages/core/src/crypto.ts` | `src/core/crypto.ts` | keyed HMAC, signed tokens, AES-GCM envelope with the row id as additional data; adds re-wrap; drops PBKDF2 |
| `packages/core/src/audit.ts`, the serialiser in `apps/api/src/guard.ts` | `src/core/audit.ts`, `src/log.ts` | becomes the disclosure log: keyed pseudonyms, `canonicalJson`, bounded verify, signed anchors, a paged export that logs itself |
| `packages/core/src/changeset.ts` | `src/core/changeset.ts` | content is `trust_page`, `answer` or `evidence_meta` |
| `packages/core/src/theme.ts` | `src/core/theme.ts` | `--atr-*` becomes `--cnd-*`; the logo is a Drive URN; keeps the contrast lint |
| `packages/core/src/flows.ts` | `src/core/flows.ts` | keeps the interpreter and `validateFlow`; closed node set `request_access`, `verify_email`, `agreement`, `await_approval`, `grant`, `end` |
| `apps/api/src/index.ts` (headers), `apps/api/src/lib.ts` (`readJson`, `HttpError`) | `src/http.ts` | strict CSP, Permissions-Policy, COOP and CORP layered on `withSecurityHeaders`; `cf-connecting-ip` only |
| `packages/core/test/core.test.ts`, `sim/security.sim.ts`, `sim/policy-guardrails.sim.ts` | `test/core.test.ts`, `test/security.test.ts`, `test/guardrails.test.ts` | to vitest with the `node:sqlite` D1 shim; Coral and approvals-table cases dropped; the guardrail scenarios are checked against Govern's receipt, Candor's floor and its person-only routes (M6) |

A file that ends up taking nothing from Atrium is written without the header and removed from the notice in the same commit.

**Planned but not adapted:** `apps/api/src/tools/execute.ts` (Atrium's tool-call skeleton with its approvals table). In Candor, Govern decides an agent's call before the gateway forwards it, the platform's `floorRules` apply to every agent call (a receipt header is recorded, never trusted), and approvals are a person's routes; `src/mcp.ts` was written new on `apps/research` and there is no `src/execute.ts`.

**Rewrite** (written new from Candor's spec; Atrium's file was not used as a base and the file carries no header):

- The portal and viewer (`src/portal.ts` and its page), replacing `apps/api/src/routes/viewer.ts` and `apps/web/src/Viewer.tsx`; watermarks are pdf-lib renditions, not a CSS overlay; no heartbeats or dwell time.
- Signals and view counts (in `src/grants.ts`: `rapid_paging`, `bulk_download`, `shared_credentials`, and the per-minute `grant_hits`), replacing `packages/core/src/analytics.ts`; no engagement score.
- The questionnaire row and the deterministic matcher (`src/core/questionnaire.ts`), replacing `packages/core/src/forms.ts` and the matching half of `packages/core/src/planner.ts`.
- The tool registry (`src/tools.ts`) and the MCP endpoint (`src/mcp.ts`), on `apps/research`.
- Drafting: the `Drafter` port and its gateway adapter (`src/drafting.ts`, M5; planned as `src/core/draft.ts`), replacing `apps/api/src/copilot.ts`; the matcher lives with the row shape in `src/core/questionnaire.ts`.
- Viewer export and erasure, replacing the privacy routes in `apps/api/src/routes/admin.ts`.

**Replaced by the platform:** `packages/core/src/policy.ts` (Govern, the gateway, `floorRules`), `apps/api/src/auth.ts` (Accounts OIDC; the guest code rules are rewritten from ADR 0014), the limiter in `apps/api/src/guard.ts` (`durableObjectLimiter`), `apps/api/src/store.ts` (Drive).

**Dropped:** `apps/api/src/tools/handlers.ts`, the document and chat routes of `apps/api/src/routes/admin.ts`, the data-room tables of `apps/api/migrations/0001_init.sql`, `apps/api/src/env.ts`, `apps/web/src/{Admin,FormRenderer,icons}.tsx`, `apps/web/src/styles.css`, `deploy/coral/*`, `sim/founder-raise.sim.ts`, `sim/mcp-protocol.sim.ts` (replaced by `@admetos/mcp-check`), and Atrium's docs, whose claims (KV, Queues, Containers, runbooks, Time Travel, a recovery drill) Candor does not repeat.

## Written new in src/core

Files in `src/core` are ported from Atrium and carry the header, except these, which were written for Candor without opening Atrium's source. Each starts with the line `// Written for Candor, not derived from Atrium (PROVENANCE.md, "Written new in src/core")` instead, and none is in the notice. `test/provenance.test.ts` holds this list, the first lines and the notice in step.

- `src/core/questionnaire.ts` (M5): the narrow row shape, the CSV reader, the table-to-rows import, applicability through the ported `expr.ts`, and the deterministic matcher. Atrium's `packages/core/src/forms.ts` and `packages/core/src/planner.ts` were not opened; the shape is the one in the plan's section 5.5 and ADR 0078 decision 16.

## What each milestone took

| milestone | files | from Atrium |
|---|---|---|
| M1 | `README.md`, `package.json`, `tsconfig.json`, `vitest.config.ts`, `wrangler.toml`, `admetos-app.json`, `migrations/0001_init.sql`, `src/{index,app,auth,members,lifecycle,subscriptions,outbox,retention,limits,errors,ids,service,mcp,tools}.ts`, `test/{app,manifest,migrations,isolation,lifecycle,conformance,outbox,subscriptions}.test.ts` and `test/harness.ts` | nothing: written new from `docs/specs/candor.md` on the conventions of `apps/research`, with `@admetos/sdk`, `@admetos/contracts` and `@admetos/conformance`. No Atrium file was opened while writing them, and none carries the header. `test/d1.ts` and `test/node-shims.d.ts` are copied unchanged from `apps/research` (same repository, same licence). |
| M2 | `src/core/{expr,access,crypto,audit,changeset,theme,flows}.ts`, `src/log.ts`, `test/core.test.ts` (header; listed in the notice) | adapted from `packages/core/src/{expr,access,crypto,audit,changeset,theme,flows}.ts`, the append queue in `apps/api/src/guard.ts` and `packages/core/test/core.test.ts`. Each file's opening comment lists what changed. `expr.ts` is the closest to Atrium (grammar and evaluator unchanged). `crypto.ts` drops `newId` (ids are `src/ids.ts`) and PBKDF2, makes every identifying hash keyed with a purpose label, binds wrapped data keys to their row, adds `rewrapDek` and ES256 helpers, and gives signed tokens a purpose. `access.ts` turns the link gate into the grant gate (evidence coverage, grant state, NDA revision, 30/90-day expiry, no password gate). `audit.ts` takes Candor's entry shape, the platform's `canonicalJson`, an entry check that refuses addresses and network addresses, bounded segment verification and signed anchors. `flows.ts` closes the node set and refuses a flow that grants without `verify_email`. `log.ts` keeps Atrium's per-isolate queue and adds conflict-safe appends, batched side effects, bounded verify and anchoring. `core.test.ts` keeps the expr, flow, access, theme, token, envelope and chain cases on the new shapes and drops forms, policy, analytics, tools, planner and password cases. |
| M2 | `src/kek.ts`, `src/viewers.ts`, `test/{crypto,log,provenance}.test.ts` | nothing: written new from ADR 0078 decisions 5 and 6 and `docs/specs/candor.md`. They call the ported core but copy nothing, and carry no header. They close the Atrium defects the plan lists, each with a test: no address in log entries (`assertLoggable`, `log.test.ts`), privacy export logged before it returns and erasure logged in the same batch (`viewers.ts`), keyed address and network hashes, bounded verify, signed anchors, tamper detection. `test/node-shims.d.ts` gains a `statSync` typing. |
| M4 | `src/http.ts`, `test/security.test.ts` (header; listed in the notice) | `src/http.ts` adapts the header set of `apps/api/src/index.ts` and `readJson` of `apps/api/src/lib.ts`: a nonce-based page CSP with no script at all, the bytes CSP, COOP and CORP, `cf-connecting-ip` only, form bodies alongside JSON, and an `esc` for server-rendered pages. `test/security.test.ts` takes the link-access and hardening cases of `sim/security.sim.ts` (allow and deny lists with suffix spoofing, expiry, view caps, revocation of a live session, the agreement before the bytes, downloads, cookies bound to their link, code brute force, strict headers, refused input, logout replay) and rewrites them against grants on the portal; the password, Coral, R2 and admin-tool cases are dropped. |
| M4 | `migrations/0003_portal.sql`, `src/{portal,trustpage,grants,watermark,mailer,events}.ts`, `test/{portal,grant,guests,availability,retention}.test.ts`, `test/portal-kit.ts`; changes to `src/{app,index,log,viewers,evidence,service,lifecycle,retention}.ts`, `admetos-app.json`, `test/{migrations,manifest}.test.ts`, `test/harness.ts` and `test/fake-drive.ts` | nothing: written new from ADR 0078 decisions 3, 5 to 11 and `docs/specs/candor.md`. The portal, viewer and signals are the rewrite the plan names: Atrium's `routes/viewer.ts`, `Viewer.tsx` and `analytics.ts` were not opened while writing them, and no data room or trust-center vendor source was consulted. Signals live in `src/grants.ts` (`countRead`, `raiseSignal`) rather than a separate `src/core/signals.ts`. `fake-drive.ts`'s `remove` now honours the down switch like every other call. |
| M5 | `migrations/0004_reviews.sql`, `src/core/questionnaire.ts` (see "Written new in src/core"), `src/{reviews,xlsx,meter,drafting}.ts`, `test/{questionnaire,review,answers,drafting,meter,review-tools,mcpjam}.test.ts`, `test/{fake-wallet,review-kit,zip-kit}.ts`, `test/mcp-surface.json`; changes to `src/{app,index,tools,events,errors,ids}.ts`, `admetos-app.json`, `test/{manifest,mcp,provenance,conformance}.test.ts` and `test/harness.ts` | nothing: written new from ADR 0078 decisions 7, 12, 13, 15 and 16, `docs/specs/candor.md`, the plan's section 5.5, the contracts (`ToolPolicyDeclaration`, `UsageRequest`, `HoldRequest`) and `apps/{research,drive}/src/meter.ts` for the wallet calls. Atrium's `forms.ts`, `planner.ts`, `copilot.ts` and `tools/handlers.ts` were not opened. The XLSX reader is Candor's own (a ZIP central directory and the sheet XML, inflated with the platform's `DecompressionStream`); it adds no dependency. No file carries the header. |
| M3 | `migrations/0002_evidence.sql`, `src/{drive,evidence}.ts`, `src/{tools,mcp}.ts` (rewritten), `test/{evidence,invariants,mcp}.test.ts`, `test/fake-drive.ts`; changes to `src/{app,index,outbox}.ts`, `admetos-app.json`, `test/{app,manifest,conformance}.test.ts` and `test/harness.ts` | nothing: written new from ADR 0078 decisions 4, 8 and 10, `docs/specs/candor.md`, `docs/specs/drive.md` and the contracts (`DriveFile`, `DRIVE_EVENT_DATA`, `ToolPolicyDeclaration`, `floorRules`). The plan marks Atrium's `tools.ts`, `routes/mcp.ts` and `store.ts` as rewrite or replace-with-platform; none of them was opened. `src/mcp.ts` follows `apps/research/src/mcp.ts`. No file carries the header. |
| M6 | `test/guardrails.test.ts` (header; listed in the notice) | the scenarios of `sim/policy-guardrails.sim.ts` (reads allowed, writes approved once by a person, destructive and exfiltrating calls blocked, no loosening of one's own guardrails, revocation at once, other workspaces not found), re-expressed against Candor's routes and tools; none of Atrium's harness or engine code |
| M6 | `docs/{threat-model,control-map}.md`, `test/{kek-drill,docs,copy,delivery,xlsx-hostile}.test.ts`; a log line per published event in `src/outbox.ts` | nothing: written new from ADR 0078 and plan section 8. The threat model is not a port of Atrium's `docs/security.md`, whose overclaims are the reason for the control map's evidence rule |
| Sign-in | `migrations/0007_member_signin.sql`, `src/{signin,memberpages,shell}.ts`, `test/{signin,member-pages}.test.ts`, `test/{fake-accounts,browser-kit}.ts`; changes to `src/{app,index,members,portal}.ts`, `test/harness.ts` | nothing: written new from ADR 0078 decisions 7 and 15, `docs/specs/candor.md` and the platform's own relying party, `apps/web/worker/{oidc,seal}.ts` (read as the pattern; nothing copied), with `authorizeUrl`, `pkcePair` and `issuerKeys` from `@admetos/sdk/auth`. Atrium's `apps/api/src/auth.ts` and `apps/web/src/Admin.tsx` were not opened. The fake Accounts is built on the conformance kit's mock issuer. No file carries the header. |
| Tools | `src/disclosurelog.ts`, `test/access-tools.test.ts`; changes to `src/{tools,app,grants,memberpages}.ts`, `admetos-app.json`, `test/mcp-surface.json` (regenerated), `test/{manifest,conformance}.test.ts`; and to two ported files, `src/log.ts` (`exportLog`, the paged export, logged) and `src/core/audit.ts` (the `log.exported` action), which keep the header and stay in the notice | nothing: written new from ADR 0078 decisions 6 and 8, `docs/specs/candor.md` and the conformance kit's `ordering` hook. Atrium was not opened. No new file carries the header |
| Setup pages | `test/member-setup.test.ts`; changes to `src/{auth,index,app,evidence,memberpages,shell}.ts`, `test/{browser-kit,fake-accounts,fake-drive,harness}.ts`, `test/{signin,lifecycle,conformance,member-pages}.test.ts` | nothing: written new from ADR 0078 decision 15 (amended with the setup pages) and `docs/specs/candor.md`. No Atrium file was opened, and none carries the header. |

## Final file set (M6)

Adapted from Atrium, with the header, and listed in the notice (12 files): `src/core/{access,audit,changeset,crypto,expr,flows,theme}.ts`, `src/http.ts`, `src/log.ts`, `test/{core,guardrails,security}.test.ts`. Everything else under `apps/candor` (the other `src` and `test` files, `src/core/questionnaire.ts`, the migrations, the manifest, `docs/`) was written for Candor. `test/provenance.test.ts` holds the header set and the notice equal.

## The header rule

Every file adapted from Atrium starts with exactly this line:

```
// Adapted from Atrium (Apache-2.0), mosnin/agentic-dataroom@aec71af — modified for Candor
```

Every file with that line is listed under "Atrium" in `platform/THIRD_PARTY_NOTICES.md`, and every file listed there has the line. `test/provenance.test.ts` (M2) checks both directions. A file gains the header in the commit that first copies anything from Atrium into it.

## Dependencies

Runtime: hono, zod, jose, pdf-lib 1.17 (MIT; brings `@pdf-lib/standard-fonts` and `@pdf-lib/upng` (MIT), `pako` 1.0 (MIT and Zlib) and `tslib` 1.14 (0BSD)); `@admetos/contracts`, `@admetos/sdk` (Admetos). The portal ships no script: documents open in the browser's own viewer in a same-origin frame, so pdf.js is not a dependency (it was planned; ADR 0078, "Not yet"). Excluded by licence: iText, MuPDF, Ghostscript, and any linked ClamAV.

The licence gate (review round 2): `scripts/licences.ts` walks the installed production tree from `package.json` (dependencies only; workspace packages are first-party and are walked for their own dependencies) and fails on any third-party package whose declared licence is not on the allowlist over transitive production dependencies (MIT, ISC, BSD-2-Clause, BSD-3-Clause, Apache-2.0, 0BSD, CC0-1.0, Zlib; OFL-1.1 for fonts only, none of which ships). An SPDX `AND` needs every licence allowed, an `OR` one of them; a `WITH` exception, `LicenseRef-`, `SEE LICENSE IN` or a missing licence is refused. With `--sbom <file>` it writes a CycloneDX 1.5 JSON bill of materials. CI runs it in Platform CI's check job and keeps the SBOM as a build artifact; `test/licences.test.ts` plants an AGPL package three levels deep and an unlicensed one and sees the gate fail, and runs the gate on Candor's own tree. Review round 3 added a second pass over the development tree: every package reached from `devDependencies`, transitively, with a first-party package's own `devDependencies` walked too (so `@mcpjam/sdk`, which `@admetos/mcp-check` brings, is judged), checked against the same allowlist plus LGPL-2.1, LGPL-3.0 and MPL-2.0, which a tool that is never shipped may carry; AGPL, GPL, SSPL, BUSL, `SEE LICENSE IN`, `LicenseRef-` and a missing licence still fail it, and the test plants a GPL package reached through a dev dependency. At this commit the tree is hono, zod, jose (MIT), pdf-lib 1.17.1, `@pdf-lib/standard-fonts`, `@pdf-lib/upng` (MIT), pako 1.0.11 (MIT AND Zlib), tslib 1.14.1 (0BSD), and the first-party `@admetos/contracts` and `@admetos/sdk`.
