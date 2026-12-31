# Candor: customer security reviews

Why: ADR 0078. Service: `apps/candor` (working origin `candor.sh`, name pending a trademark search). Provenance: `apps/candor/PROVENANCE.md`. Status: being built; not live, not listed.

Candor shares a company's security evidence with outside reviewers under NDA, records exactly who saw what, and answers their questionnaires from approved, cited sources, with a person approving every answer.

## Global MCP

The [Candor tool inventory](mcp-products.md#candor) distinguishes person and agent permissions. [Global MCP](mcp-gateway.md) requires an installed, reviewed declaration and a bound product permit. Tool-specific [connection limits](mcp-permissions.md) can further narrow the shared `drive:app` grant. A gateway request cannot turn an agent into a person or a portal guest into a member. The product guards delegated changes with its own command table.

## Who calls what

| caller | credential | reaches |
|---|---|---|
| a member, in Candor's own pages | a browser session from Accounts OIDC sign-in (code and PKCE S256; the access token at `aud=urn:admetos:app:candor`, one `org`, verified at sign-in), in the `__Host-candor` cookie | `/app/*`, `/o/<kind>/<id>` (as a page), `POST /auth/logout` |
| a member's or a product's client calling the API | a person's bearer token, `aud=urn:admetos:app:candor`, one `org` | `/v1/*`, `/o/<kind>/<id>` (as JSON) |
| a product's backend or Candor's own cron | Candor's machine token (`client_credentials`, `org=`, 5 minutes) | outbound only: Drive, billing, the bus |
| an agent through the MCP gateway | Candor's app audience, exchanged by the gateway; agent tokens verified with `verifyAgentToken` | `POST /mcp`, tools federated as `candor_<name>` |
| an outside reviewer (a guest, ADR 0078 decision 3) | a portal session cookie for one org, after an emailed code | `/p/<org-slug>/*` only |
| the public | none | `/p/<org-slug>` (the published trust page and `public` evidence) |
| the bus | `verifyWebhook` signature | `POST /v1/webhooks/events` |
| Accounts | a logout token (`verifyLogoutToken`, `aud` = Candor's OAuth client id, `CANDOR_CLIENT_ID`, the one sign-in uses; the manifest id only when none is configured) | `POST /auth/backchannel-logout` |

A guest session is refused on every route but `/p/<its org>/*`. A member token is refused on `/p/*` (members preview the portal through `/app/trust-page/preview`, the page as reviewers see it, or `/v1/trust_page/preview`, its content as JSON). Gateway tokens (`aud=urn:admetos:mcp`) are refused on `/mcp`. Approving an answer, deciding an access request, publishing the trust page and submitting a review are person-only routes: agent and machine tokens are refused with `person_required`.

## Manifest (`apps/candor/admetos-app.json`)

- `id`: `candor`. `publisher.firstParty: true`. Not a platform service.
- `auth.scopes`: `openid profile email org:read events:publish events:subscribe wallet:read wallet:charge drive:app`. `auth.agents.scopes`: `drive:app`. No `agents:read`, `context:read`, `messaging:*` or connections scope.
- `objects`: see Records. `url` is `https://candor.sh/o/<kind>/{id}`.
- `events.publishes`: every type under Events, listed exactly, each added in the milestone that first publishes it (M1 publishes nothing, so the list is empty). `events.subscribes`: as under Events, each added with the code that applies it (M1: the eight Accounts lifecycle types; M3: the Drive file types). M3 publishes the four `evidence.*` types. M5 publishes the `review.*`, `review_item.*` and `answer.*` types and subscribes to `com.admetos.companyos.document.committed`.
- `mcp.url`: `https://candor.sh/mcp`; `mcp.tools` generated from `src/tools.ts` (one registry, also `tools/list`).
- `categories`: `security`, `compliance`.

Scopes, and why:

| scope | for |
|---|---|
| `openid profile email` | member sign-in; person-only, never granted to an installation |
| `org:read` | member and team names when a person names an approver |
| `events:publish`, `events:subscribe` | the outbox; lifecycle and Drive events |
| `wallet:read`, `wallet:charge` | metering |
| `drive:app` | Candor's own space in the workspace's Drive; also the scope an agent's token must carry to call Candor's MCP tools (`_meta["com.admetos/scopes"]`) and `GET /v1/me`. One scope serves both because the contracts vocabulary has no app-tool scope yet; an agent holding it reaches Candor's tools, never Drive files outside Candor's space. Candor-specific tool scopes are a follow-up (ADR 0078, Not yet) |

## Records

URN `urn:admetos:candor:<noun>:<id>`. Ids are `<prefix>_` plus 22 base62 characters.

| noun | `is` | prefix | holds |
|---|---|---|---|
| `trust_page` | `document` | `tp` | theme tokens, sections, the published evidence list; changes only through changesets |
| `evidence` | `document` | `ev` | one Drive file URN and version, `tier` (`public`, `nda`, `approval`), `validFrom`, `validUntil`, `watermark`, `allowDownload`, `status` (`active`, `needs_confirmation`, `expired`, `withdrawn`) |
| `answer` | `document` | `ans` | approved text, `citations` (at least one Company OS document URN or evidence URN), `state` (`draft`, `needs_human`, `approved`, `stale`, `retired`), versions |
| `review` | `work` | `rev` | one inbound security review: `about` a Scalar organization, `part_of` a Scalar deal, `state` (`received`, `drafting`, `in_review`, `approved`, `submitted`, `archived`) |
| `review_item` | `work` | `itm` | one question of a review awaiting a person's approval (from M5, so each approval is its own Inbox card; ADR 0078 decision 2 as amended): `part_of` its review, `state` (`open`, `drafted`, `needs_human`, `approved`) |
| `access_request` | `work` | `arq` | a guest's request while `pending`; `granted`, `denied` or `expired` once decided |
| `disclosure` | `run` | `dsc` | one view or download session, `about` the evidence, with the viewer's pseudonym |

| `changeset` | `work` | `chg` | a proposed trust page change (round 2): the Inbox card a publisher decides; `open` while proposed, done when published, canceled when superseded |

Private rows (never declared): `grant` (`grt`), `viewer` (`vwr`), `nda_acceptance`, `rendition` (`rnd`), disclosure log entries.

## Tables (`migrations/0001_init.sql`)

Every table has `org_id TEXT NOT NULL`; every query filters on it. Times are ISO 8601 UTC text. No column holds document bytes, a raw email address, a raw network address or key material, except `viewers.sealed_identity` (AES-256-GCM ciphertext) and `viewers.dek_wrapped`.

| table | columns | rules |
|---|---|---|
| `members` | `org_id, account_sub, role, membership_version, teams_json, display_name, removed_at, erased_at, updated_at` | cache from tokens and lifecycle; removal and erasure keep the row so the newest `membership_version` outlives them; `display_name` (from the ID token at sign-in) is the one name Candor holds and erasure clears it; an erased subject is refused at sign-in and never written again |
| `member_sessions` | `org_id, id_hash, account_sub, sid, expires_at, created_at, scope, kid, issued_at` | a member's browser session, keyed by the SHA-256 of the cookie's value; `sid` (the ID token's) for back-channel logout; `scope`, `kid` and `issued_at` from the access token verified at sign-in; at most 12 hours; no token is stored |
| `org_settings` | `org_id, slug, retention_days (>= 365), llm_opt_in (0), domain_allow_json, domain_deny_json, nda_text_hash, nda_revision, theme_json` | |
| `trust_pages` | `org_id, id, current_version, published_version, state` | |
| `trust_page_versions` | `org_id, page_id, version, content_json, created_by, created_at, published_at` | append-only (triggers) |
| `changesets` | `org_id, id, target_kind (trust_page, answer, evidence_meta), target_id, base_version, content_json, state, proposed_by, decided_by, decided_at` | decided at most once |
| `evidence` | `org_id, id, drive_urn, drive_version_id, title, tier, valid_from, valid_until, watermark, allow_download, status, citation_urns_json, expiring_noticed_at, withdrawn_reason (member, file_blocked, file_deleted), created_by` | no byte columns; `drive_version_id` is the version a person confirmed and the only one served; `expiring_noticed_at` is cleared when `valid_until` changes (migration `0002_evidence.sql`) |
| `answers` | `org_id, id, current_version, state` | |
| `answer_versions` | `org_id, answer_id, version, text, citations_json, state, created_by, approved_by, approved_at` | `CHECK (state <> 'approved' OR json_array_length(citations_json) > 0)`; append-only |
| `reviews` | `org_id, id, scalar_org_urn, deal_urn, source_drive_urn, state, submitted_at` | |
| `review_items` | `org_id, review_id, item_id, question_json, draft, answer_id, answer_version, citations_json, state (open, drafted, needs_human, approved)` | `question_json` is the narrow row shape below |
| `viewers` | `org_id, id, email_hmac, sealed_identity, dek_wrapped, kek_id, pseudonym, erased_at` | unique `(org_id, email_hmac)`; erasure deletes `dek_wrapped` and `sealed_identity` |
| `otp_codes` | `org_id, email_hmac, code_hash, expires_at, attempts, ip_hmac` | purged at expiry |
| `viewer_sessions` | `org_id, id_hash, viewer_id, grant_id, expires_at, ended_at` | |
| `access_requests` | `org_id, id, viewer_id, evidence_ids_json, reason, state, decided_by, decided_at, work_urn` | decided with `UPDATE … WHERE state = 'pending' RETURNING` |
| `grants` | `org_id, id, viewer_id, request_id, evidence_ids_json, expires_at, max_views, views, allow_download, watermark, nda_revision, state (active, suspended, revoked, expired)` | default 30 days, at most 90; unique `request_id` |
| `nda_acceptances` | `org_id, grant_id, viewer_id, nda_hash, nda_revision, at, ip_hmac, country` | append-only |
| `renditions` | `org_id, id, grant_id, evidence_id, drive_urn, created_at, deleted_at` | deleted from Drive when the grant ends |
| `disclosure_log` | `org_id, seq, prev_hash, hash, entry_json, receipt_id, at` | `BEFORE UPDATE` and `BEFORE DELETE` `RAISE(ABORT)`; primary key `(org_id, seq)` |
| `log_anchors` | `org_id, seq, head_hash, sig, kid, published_event_id, at` | |
| `outbox` | `org_id, event_id, type, subject, envelope, status (pending, sent, dead), attempts, next_at, claim_id, last_error, created_at, sent_at, dead_at, redriven_at` | `DeliveryState` from `@admetos/contracts` (ADR 0060); sent rows pruned after 7 days; dead letters kept until redriven |
| `received_events` | `org_id, event_id, type, received_at` | deduplication on the bus event `id` |
| `subscriptions` | `org_id, subscription_id, filter, sealed_secret, created_at` | one per manifest filter per workspace while ADR 0013 is proposed; the secret sealed with AES-256-GCM under `SUBSCRIPTION_SECRET_KEY`, additional data `<org>/<subscription id>` |
| `meter_outbox` | `org_id, idempotency_key, meter, quantity, created_at, sent_at, attempts` | idempotency key per charge |
| `ended_orgs` | `org_id, reason (organization_deleted, installation_removed), ended_at` | every token for the workspace refused; a deletion is for good; after a removal, tokens issued more than 5 minutes later (a new installation) are let in |
| `revoked_agents` | `org_id, agent_id, revoked_at` | `agent.revoked`; never lifted |
| `retired_kids` | `org_id, kid, retired_at` | `signing_key.retired`, refused in every isolate, not only the one that heard the event; `org_id` is the workspace the event arrived in |

### M4 tables (`migrations/0003_portal.sql`)

`nda_texts` (append-only; `org_id, revision, text, text_hash`; `PUT /v1/settings {nda: {text}}` adds the next revision); `disclosures` (one per session, item and network address: views, downloads, first and last read, `reported_at`); `grant_hits` (reads and downloads per grant per minute, for the signals). `access_requests` gains the reserved `grant_id`, `tier`, `nda_revision` and `nda_accepted_at`; `viewer_sessions` gains `request_id` and `ip_hmac`; `grants` gains `suspended_reason` and `updated_at`; `otp_codes` holds the requested items and reason until the code is proven; `renditions` record the evidence version they were stamped from.

### M5 tables (`migrations/0004_reviews.sql`)

`answers` gains `question`, `question_norm`, `section_norm`, `answer_type`, `approved_version` (the version offered to reviews), `created_by` and `updated_at`, with an index for the matcher; `reviews` gains `recipient_domain`, `item_count`, `source_version_id` (the Drive version read), `submitted_by`, `archived_at` and `updated_at`; `review_items` gains `position`, `drafted_by` (`matcher`, `drafter`, `agent`, `person`), `reason` (`no_match`, `uncited`, `stale`, `drafting_disabled`), `approved_by`, `approved_at` and `updated_at`, unique on `(org_id, item_id)`; `meter_outbox` gains `micros`, `agent_id`, `refused_at` and `refused_code`.

### Review round 1 (`migrations/0005_hardening.sql`)

`org_settings.deny_email_hmacs_json` (single refused addresses, as the workspace-scoped keyed hash `viewers.email_hmac` uses; `PUT /v1/settings {denyEmails: {add?, remove?}}`, owners and admins; the settings answer only `deniedEmails`, a count); `meter_outbox.next_at` (an unanswered charge backs off from one minute, doubling, to six hours, for 30 tries, about five days, then is logged as abandoned; a drafting charge is recorded unsent and marked sent when its capture succeeds, and the drain charges it with the capture's key after the hold lapses); `log_prunes` (append-only); a retention delete trigger on `disclosures`.

### Review round 2 (`migrations/0006_review_round2.sql`)

`reviews.idempotency_key` (a client's retry key, unique per org where set); `disclosures` rebuilt unique on `(org_id, session_hash, evidence_id, evidence_version, ip_hmac)`, so each confirmed version a session reads has its own receipt, with a `BEFORE UPDATE` trigger that refuses any change but the view and download counters and `last_at`.

### Member sign-in (`migrations/0007_member_signin.sql`)

`member_sessions` gains `scope`, `kid` and `issued_at`: what the access token verified at sign-in said, which the session then acts with. The role, teams and membership version are read from `members` on every request, so a lifecycle event applies to a live session at once.

### Imported question rows

`{id, section, text, answerType: "yes_no" | "text" | "choice" | "evidence_ref", options?, when?: Expr, sourceRow}`. `when` is the ported expression language, reading only `answers.<row id>` (the approved answers so far; a yes/no answer reads as `yes` or `no`); the language has no regular-expression operator, so `isSafeRegex` has nothing to check. At most 2,000 rows a review, 4,000 characters a question, 5 MB a file.

How a file becomes rows (M5, `src/core/questionnaire.ts`, `src/xlsx.ts`): CSV is RFC 4180 (quotes, doubled quotes, line breaks in a cell, CRLF or LF, a byte-order mark); XLSX is read without a dependency (the ZIP central directory, stored or deflated parts through the platform's `DecompressionStream`, the first sheet through the workbook's relationship, shared and inline strings; ZIP64 and encrypted workbooks refused; every inflated part counted against a cap). The first row is the header; column names are matched case-insensitively against short alias lists (`question`, `text`, `prompt`; `section`, `category`, `control`; `id`, `ref`; `type`, `answer type`; `options`, `choices`; `when`, `condition`). A row with a section and no question starts a section the following rows inherit. Ids become letters, digits and underscores (`r<row>` when empty). Cells are never evaluated. Any problem (a duplicate id, an unknown type, a choice with fewer than two options, a `when` that is not an expression or reads anything but `answers.*`, a row over the limits) refuses the whole file, naming the rows.

The matcher (`matchQuestion`): text is NFKC, lower case, runs of non-letters as one space. A library answer of the same answer type scores 1000 for the same normalised question, otherwise the Jaccard similarity of their content words (a short stopword list removed) in thousandths, plus 50 when the sections agree, capped at 999. The best score at or above 750 wins, ties to the smaller answer id, so the result never depends on the library's order. Only `approved` answers, at their approved version, are offered; `stale` and `retired` never are.

## Routes

Members (OIDC session; owners and admins unless said):

| route | body | answer |
|---|---|---|
| `GET /v1/evidence` | `?tier=&status=&cursor=&limit=` (at most 50) | `{evidence: Evidence[], cursor}` newest first (any member) |
| `POST /v1/evidence/uploads` | `{name, bytes, mediaType?}` | 201 `{upload: {url, token, partBytes, parts, expiresAt}}`: an upload into Candor's app space; the page sends the parts to Drive with the one-upload credential, then adds the file |
| `POST /v1/evidence` | `{driveUrn, title, tier, validFrom?, validUntil?, watermark?, allowDownload?, citations?}` | 201 `{evidence}`; the file must be in Candor's app space, scanned clean and not trashed (`file_not_ready`); `validUntil` in the future; `citations` are Company OS URNs (at most 19). Watermark defaults on for `nda` and `approval` |
| `GET /v1/evidence/:id` | | `{evidence}` (any member) |
| `PATCH /v1/evidence/:id` | `{title?, tier?, validFrom?, validUntil?, watermark?, allowDownload?, citations?, confirmVersion?: true}` | `{evidence}`; compare-and-set on `updatedAt` (`conflict`); a withdrawn item never changes. `confirmVersion` takes Drive's current version once it is scanned clean |
| `POST /v1/evidence/:id/withdraw` | | `{evidence}`; for good; repeating answers the same |
| `GET /v1/evidence/:id/content` | | the bytes, proxied through the gate below (any member); inline only for PDF and raster images, otherwise an attachment; `default-src 'none'; sandbox`. A member's preview is not a disclosure and is not in the disclosure log |
| `GET /v1/access_requests` | `?state=` | `{requests}` (any member) |
| `POST /v1/access_requests/:id/decide` | `{decision: grant or deny, expiresInDays? 1..90, maxViews?, allowDownload?}` | `{request, grant?}`; person only; a decided request, or one whose NDA is not yet accepted, is `conflict`; the domain lists are checked again |
| `POST /v1/grants/:id/revoke`, `/suspend`, `/resume` | | `{grant}` |
| `GET /v1/disclosures` | `?evidence=&viewer=&cursor=` | `{disclosures, cursor}` |
| `GET /v1/access_review.csv` | | the grants and member roles, for the quarterly access review; guests by pseudonym and domain, never an address; cells that would start a formula are neutralised |
| `GET /v1/trust_page`, `GET /v1/trust_page/preview` | | the current version; the preview is the content as JSON with its evidence resolved (any member) |
| `POST /v1/trust_page/changesets` | `{baseVersion, content}` | 201 `{changeset}` (any member) |
| `POST /v1/trust_page/publish`, `/rollback` | `{changeset}` or `{version}` | `{trustPage}`; person only |
| `POST /v1/trust_page/withdraw` | | `{trustPage}`; person only, owners and admins; takes the page down (`trust_page.withdrawn`, logged); a later publish puts it back |
| `GET /v1/reviews` | `?state=&cursor=&limit=` | `{reviews, cursor}` newest first (any member) |
| `POST /v1/reviews` | `{sourceDriveUrn, scalarOrgUrn?, dealUrn?, recipientDomain?, idempotencyKey?}` | 201 `{review, problems: []}`; the file must be in Candor's app space and scanned clean (`file_not_ready`) and must not be the file of any evidence item or rendition (`invalid_request`); a repeated `idempotencyKey` answers the review it made and is charged once; any problem in the file refuses it whole (`invalid_request`, naming rows); `candor.review` is charged before anything is written and billing's refusal passes through |
| `GET /v1/reviews/:id` | | `{review, items}` (any member); each item says whether it `applies` under its `when` |
| `PATCH /v1/reviews/:id` | `{recipientDomain}` | `{review}`; person only, owners and admins; while the review is not submitted or archived |
| `POST /v1/reviews/:id/draft` | `{useDrafter?}` | `{review, items, drafted, needsHuman}`; claims the review (`drafting`) for at most 10 minutes, so a second run is `conflict` and a crashed run lapses; the counts are what applied; the matcher first; with `useDrafter` the LLM drafter for what is left, only when the workspace opted in (`drafting_disabled`) and a drafter is set up (`service_unavailable`); open and needs-human items only |
| `POST /v1/reviews/:id/items/:item/approve` | `{text?, citations?, seen?}` | `{item, answer}`; person only; the draft as it stands (with `seen`, the item's `version` as shown; a draft replaced since is `conflict`), or the person's own text and citations; cite or reject (`uncited`); the type holds (yes/no starts with yes or no; a choice is one of the options); at most once |
| `POST /v1/reviews/:id/submit` | `{recipientDomain?, itemCount?}` | `{review}`; person only; the review must have a recipient domain (set it with `PATCH`); every applicable item approved (`review_incomplete`); citations resolve again; facts given must be the review's; logged as `review.submitted`; at most once |
| `POST /v1/reviews/:id/archive` | | `{review}`; cancels every open item's card; a submitted review is never archived |
| `GET /v1/reviews/:id/answers.csv` | | the approved answers, one row per applicable item, formula cells neutralised (any member) |
| `GET /v1/answers` | `?q=&state=` | `{answers}` (any member) |
| `POST /v1/answers` | `{text, citations, question?, section?, answerType?, review?, item?}` | 201; a library proposal (`draft`, or `needs_human` without a resolving citation), or a draft onto one item of a review (any member) |
| `POST /v1/answers/:id/approve` | `{text?, citations?}` | `{answer}`; person only; a new approved version, cite or reject |
| `POST /v1/answers/:id/retire` | | `{answer}`; person only; drafts that came from it go back to a person |
| `GET`, `PUT /v1/settings` | `{retentionDays?, llmOptIn?, domainAllow?, domainDeny?, denyEmails?: {add?, remove?}, nda?}` | `{settings}` (`deniedEmails` is a count; refused addresses are never shown) |
| `GET /v1/viewers?email=` | | `{viewer: {id, pseudonym} or null}`: the viewer an address names, for a data request |
| `GET /v1/viewers/:id/export`, `POST /v1/viewers/:id/erase` | | the viewer's data (identity, requests, grants, NDA acceptances, disclosures); `{erased: true}`. Both logged; erase also deletes the viewer's renditions |
| `GET /v1/log/verify` | `?from=&to=` (at most 10,000 entries) | `{ok, head, anchor, firstBad?, next?, prunedThrough?}` (any member) |
| `GET /v1/log/export` | `?from=&limit=` (`limit` 1 to 1,000, the default) | `{org, from, to, head, entries: [{seq, prevHash, hash, entry}], anchors: [{seq, headHash, kid, sig, at}], next, prunedThrough?, exported: {seq}}`; person only, owners and admins; the whole chain a page at a time, from the first entry retention kept; each page appends `log.exported` (`{from, to, entries}`) before it is returned, and `next` is null once the page reached the head as it was read |

Portal (`/p/<org-slug>`, guests and the public): `GET /` the published trust page; `POST /request` `{email, evidenceIds, reason?}`; `POST /code` `{email, code}`; `POST /nda` `{accept: true, revision}`; `GET /e/:evidenceId` the viewer page; `GET /e/:evidenceId/bytes` the proxied, gated (and watermarked) bytes; `POST /logout`. Answers never reveal whether an address is known or allowed.

How the portal is built (M4, `src/portal.ts`):

- Pages are server-rendered HTML with no script: `default-src 'none'; style-src 'nonce-…'; img-src 'self'; frame-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`, plus COOP, CORP and `no-store`. The bytes carry `default-src 'none'; frame-ancestors 'self'` and open in the browser's own viewer in a same-origin frame. Every route answers JSON when asked (`Accept: application/json`) and HTML otherwise; forms post `application/x-www-form-urlencoded`.
- A request with an `Authorization` header is refused (`forbidden`); a POST whose `Origin` is not Candor's, or whose `Sec-Fetch-Site` is not `same-origin`, is refused (the portal's no-referrer pages post `Origin: null`, accepted only with `Sec-Fetch-Site: same-origin`); every route is limited per network address.
- The flow is the default access flow (`src/core/flows.ts`): request, code, NDA, then a grant (tier `nda`) or an Inbox work card (tier `approval`, any item in the request at that tier). The request row is made when the code is proven and reserves its grant id; the grant is inserted under that id, guarded on the request being pending with the NDA accepted, so a request yields at most one grant whoever decides it and however often.
- An address the domain lists refuse is stored a decoy code nobody holds and no mail is sent; every later answer reads as a wrong or expired code.
- The guest session: cookie `cnd_g` (32 random bytes, base64url), `Path=/p/<slug>; HttpOnly; Secure; SameSite=Strict`, 12 hours; stored as `HMAC(session, "<org>/<token>")`, bound to one org and one request (so one grant). It ends on logout, revocation, suspension, expiry, erasure and the end of the workspace.
- A read of gated evidence: the gate (`checkGrant`, with the address unsealed from the viewer row), Drive's gate, the signals, the rendition (reused from Drive's app space or stamped and uploaded, `rendition.created`), then one batch with `evidence.viewed` or `evidence.downloaded`, the disclosure record and `views + 1` under the cap, guarded so a capped read writes nothing; only then the bytes. Public evidence listed on the published page is served without a session and nothing is recorded.
- Watermarks (`src/watermark.ts`, pdf-lib): every page of a PDF, PNG or JPEG (at most 25 MB) gets a diagonal stamp and a footer with the guest's pseudonym, the company and the time. The copy says watermarks deter and trace copying; they do not prevent it.
- Signals (`src/grants.ts`): more than 30 reads in a minute (`rapid_paging`), more than 20 downloads in an hour (`bulk_download`) or more than 4 network addresses in a day (`shared_credentials`) suspend the grant (`grant.suspended` with the reason), end its sessions and raise `signal.raised`; a person resumes or revokes it.
- Disclosure receipts: one row per session, item and network address; the cron reports a record as `evidence.disclosed` once its session has been quiet for 30 minutes or ended.

## Member sign-in and pages

Sign-in (`src/signin.ts`), the relying party's half of OIDC with Accounts, as `apps/web/worker/oidc.ts` does it for the Admetos app:

- `GET /auth/login?return_to=`: a 302 to `<issuer>/oauth2/authorize` (`authorizeUrl` from `@admetos/sdk/auth`) with `response_type=code`, Candor's client id, `redirect_uri=<origin>/auth/callback` (the manifest's), `scope=openid profile email`, a fresh `state` and `nonce` (32 random bytes each), `code_challenge` S256 of a fresh verifier (`pkcePair`), and `resource=urn:admetos:app:candor`. The verifier, state, nonce and return path go in `__Host-candor-flow` (`Path=/; Secure; HttpOnly; SameSite=Lax`, 10 minutes), a token signed with `CANDOR_HMAC_KEY` (`signToken`, purpose `candor.signin.flow`). `return_to` is kept only when it is a path under `/app` or an object URL `/o/<kind>/<id>`; anything else becomes `/app`. Limited per network address (`unauthenticated`).
- `GET /auth/callback`: the flow cookie must verify and its `state` match (constant time), else 400 and the flow cookie is cleared; an `error` from Accounts is 400. The code is exchanged at `<issuer>/oauth2/token` as a confidential client (`client_secret_basic`, the verifier, the same redirect URI; 8 seconds). The ID token is verified against the issuer's keys (`issuerKeys`; issuer, `aud` = Candor's client id, ES256/RS256/EdDSA, the flow's `nonce`); the access token is verified by the same SDK verifier every bearer call uses (`at+jwt`, Candor's audience, a person's token) and must name the ID token's `sub` and `org`, with `openid`. Any failure is 401 and no session. Then `admit` (a retired key, an ended workspace, a removed or erased person refuse: 403) and `signIn`: the member row (role, teams, membership version, display name from the ID token's `name` or `email`) and a session row keyed by the SHA-256 of a fresh 32-byte value, with the ID token's `sid`. `signIn` is one batch guarded by `admit`'s rules, since a lifecycle event can land between the two: the footing is written only when it is at least as new as Candor's (after a removal, only a newer one), the membership version never goes back, and the session row is inserted only while the person's row is still live with a role and the workspace has not ended; otherwise no session and 403. The browser gets `__Host-candor=<value>; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=43200` and a 303 to the return path; the session its cookie held before, if any, ends. Accounts unreachable: 503. No token is kept: the session acts with the scopes and key its sign-in verified and the role Candor holds now.
- A session is live while its row is unexpired, the person is neither removed nor erased, and the workspace has not ended; `admit` runs on every request, so a retired signing key ends it too. It ends on `POST /auth/logout`, on back-channel logout (by `sid`), on `member.removed`, `person.erased`, `organization.deleted` and `installation.removed`, at 12 hours, and when the browser signs in again. The cookie is not a credential on `/v1/*`, `/mcp` or the portal.
- `POST /auth/logout`: the session's form (below); ends the session, clears the cookie, and answers 200 with a page whose `Refresh: 0; url=…` header and link go to `<issuer>/oauth2/end-session?client_id=…&post_logout_redirect_uri=<origin>/`. Not a 303: the form's page is under `form-action 'self'`, which browsers enforce on redirects after a form submission, so a redirect to the issuer would be blocked and Accounts' session would live on. No `id_token_hint` is sent: Candor keeps no token.
- Without Candor's client credentials or `CANDOR_HMAC_KEY`, `/auth/login` answers 503 ("not set up"); nothing falls back to a fake.

Forms: every state-changing form under `/app` and `/auth/logout` posts `application/x-www-form-urlencoded` (anything else is 415; the one exception is `POST /app/evidence/upload`, `multipart/form-data` of at most 25 MiB and 64 KiB of fields, with the same `csrf` field and origin checks) with `csrf`, `HMAC(CANDOR_HMAC_KEY, "candor/member-csrf/v1\n" + session value)`, compared in constant time; a post whose `Origin` is not Candor's, or whose `Sec-Fetch-Site` is not `same-origin`, is refused (403). The pages are `Referrer-Policy: no-referrer`, under which a browser posts a form with `Origin: null`; `null` is accepted only with `Sec-Fetch-Site: same-origin` (`postOriginAllowed` in `src/http.ts`, which the portal's forms use too). A form without a live session is 401; a page without one is a 303 to `/auth/login?return_to=<path>`.

Pages (`src/memberpages.ts`), server-rendered with no script, under the portal's page CSP (`default-src 'none'; style-src 'nonce-…'; img-src 'self'; frame-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`), COOP, CORP and `no-store`, limited per person like every member route. Each calls the same service as the `/v1` route, with the session's principal, so the same rules and refusals apply; a refusal is a page with the closed code's status and its message, and success is a 303 back with a fixed notice (nothing from the request is reflected). A reviewer's reason and a review's questions are shown as text.

| page | does |
|---|---|
| `GET /` | a sign-in link; a signed-in browser goes to `/app` |
| `GET /app` | what waits for a person; the access review CSV link for owners and admins |
| `GET /app/access`; `POST /app/access/:request/decide` `{decision, expiresInDays?, maxViews?, allowDownload?, watermark?}`; `POST /app/grants/:id/suspend`, `/resume`, `/revoke` | requests (grant with terms or deny, once the NDA is accepted) and grants |
| `GET /app/access-review.csv` | the access review, as `GET /v1/access_review.csv` |
| `GET /app/trust-page`; `POST /app/trust-page/changesets` `{baseVersion, content}` (JSON in a text area), `/publish` `{changeset}`, `/rollback` `{version}`, `/withdraw` | the page's state and proposals |
| `GET /app/trust-page/preview?changeset=` | the published content, or a proposal, rendered as reviewers see it, with the page's theme and a preview banner; withdrawn items are listed apart |
| `GET /app/reviews`, `GET /app/reviews/:id`; `POST /app/reviews/:id/draft`, `/items/:item/approve` (`mode=draft` with `seen`, the item's version as the page showed it, or `mode=own` with `text` and `citations`, which rejects the draft), `/recipient` `{recipientDomain}`, `/submit` `{recipientDomain, itemCount}` (the facts on the button, which must be the review's); `GET /app/reviews/:id/answers.csv` | reviews: cite or reject, at most once, submit once and logged |
| `GET /app/log` | `verifyLog` over the workspace's chain and anchors; for an owner or admin, a link to the export |
| `GET /app/evidence?status=&cursor=`, `GET /app/evidence/:id` | the evidence, with each item's id and URN (what trust page content lists and answers cite), tier, status and dates; for an owner or admin, the forms below |
| `POST /app/evidence/upload` (multipart: `file`, `title`, `tier`, `validUntil?`, `watermark?`, `allowDownload?`, `citations?`) | an owner or admin: the file to Candor's space in Drive through the Worker (`DrivePort.upload`), then `add`; a file Drive has not scanned clean yet answers 202 with the add form filled in |
| `POST /app/evidence/add` `{driveUrn, title, tier, ...}`; `POST /app/evidence/:id/edit`, `/confirm` (`confirmVersion`), `/withdraw` | as `POST /v1/evidence`, `PATCH /v1/evidence/:id` and `/withdraw`; an empty `validUntil` on edit clears it |
| `GET /app/evidence/:id/content` | the confirmed bytes, as `GET /v1/evidence/:id/content` |
| `GET /app/settings`; `POST /app/settings` `{slug, ndaText, retentionDays, domainAllow, domainDeny, llmOptIn}` | the portal address and its URL, the NDA revision; an owner or admin saves them through `PUT /v1/settings`; a changed NDA text is the next revision, the same text is not |
| `POST /app/log/export.json` (form: `csrf`, optional `from`) | one page of `GET /v1/log/export` as a JSON download (`next` is the `from` of the following page), owners and admins, logged the same way; a form post with the session's CSRF token because each export writes a `log.exported` entry for good, so no link from another site can cause one (`GET` is 405) |

`GET /o/:kind/:id` without an `Authorization` header and with a live session is a page: the record's kind, URN, a summary and a link to the page where it is acted on, for a record in the session's workspace, otherwise a 404 page; without a session, a request that accepts `text/html` is sent to sign in and back. With a bearer token it answers JSON as below.

Other: `GET /health`; `GET /.well-known/admetos-app.json`; `GET /v1/me` (a person with `openid` or an agent with `drive:app`: `{org, kind, id, role}`, what the token names here); `GET /auth/login`, `GET /auth/callback`, `POST /auth/logout`, `POST /auth/backchannel-logout`; `POST /mcp` (`GET` and `DELETE` answer 405); `POST /v1/webhooks/events`; `GET /o/:kind/:id` (each declared object's URL from the manifest, which Accounts' resolver opens for an Inbox card; with a person's token it answers `{object: {kind, id, urn}, href}`, the API path that reads the record, for a record in the caller's workspace, otherwise `not_found`; for a signed-in browser it is the page above).

## MCP tools

Declared names (the gateway prefixes `candor_`). Every schema is `type: object` with no top-level combinators; every tool sets `readOnlyHint` and `destructiveHint`. No tool returns bytes or signed URLs.

| tool | declaration | arguments |
|---|---|---|
| `evidence_list` | read, trusted | `tier?`, `status?`, `cursor?` |
| `evidence_get` | read, trusted; what `evidence_set_tier` is observed through | `evidence` |
| `evidence_set_tier` | external, `facts: [{tier: enum}]`, `target: evidence`, `cardinality.records: 1`, `compensation: evidence_restrict_tier` with the previous tier, `observe: evidence_get` on `tier` | `evidence`, `tier` |
| `evidence_restrict_tier` | write, `facts: [{tier: enum nda, approval}]`, `target: evidence`, compensation `manual`; refuses a tier that loosens the item | `evidence`, `tier` |
| `access_requests_list` | read, untrusted (each request carries the reviewer's own reason); at most 200, newest first | `state?` |
| `access_revoke` | write, `target: accessRequest`, `cardinality.records: 1`, compensation `manual`, trusted; revokes the grant the request became (ends its sessions, deletes its renditions); an agent may (it only narrows), a person must be an owner or admin; a request not granted is `conflict`; the agent's receipt is kept in the log entry | `accessRequest` (its URN) |
| `disclosures_list` | read, trusted (ids, keyed pseudonyms, counts and times, all Candor's own); 50 a page | `evidence?` (its URN), `viewer?`, `cursor?` |
| `trust_page_propose` | write, `cardinality.records: 1`, compensation `manual`, trusted; a changeset and its Inbox card, nothing published | `baseVersion`, `content` |
| `trust_page_rollback` | external, `environment: production`, `cardinality.records: 1`, compensation `manual`, trusted; republishes an earlier version to outsiders, so the floor refuses it to agents and the service refuses them too (`person_required`); a person, owner or admin, through the gateway | `version` |
| `review_list`, `review_get` | read, untrusted (the counterparty's questions) | `state?`, `cursor?`; `review` |
| `review_import` | external, `areas: [billing]` (it spends), `cardinality.records: 1`, `compensation: review_archive` on `/result/review/urn`, `observe: review_get` on `state`, trusted | `source` (a Drive file URN), `scalarOrgUrn?`, `dealUrn?`, `recipientDomain?`, `idempotencyKey?` |
| `review_archive` | write, `target: review`, compensation `manual`, trusted | `review` |
| `review_draft` | external, `areas: [billing]` (opted-in drafting spends), `target: review`, compensation `manual`, untrusted | `review`, `useDrafter?` |
| `answers_search` | read, untrusted (approved answers only; each carries the customer's question it answered) | `query`, `limit?` |
| `answer_propose` | write, compensation `manual`, untrusted; onto an item only when the workspace opted in to drafting | `text`, `citations`, `review?`, `item?`, `question?`, `section?`, `answerType?` |
| `review_submit` | external, `irreversible: true`, `facts: [{domain: recipientDomain}, {count: itemCount}]`, `cardinality: {records: 1, recipients: 1}`, `target: review`, compensation `none`, trusted; refuses every agent (`person_required`), so it exists only for the gateway's policy to see | `review`, `recipientDomain`, `itemCount` |
| `disclosure_log_verify` | read, trusted; as `GET /v1/log/verify`, any member or agent | `from?`, `to?` |

Deciding a request, granting access and publishing the trust page are a person's and get no tool at all (decisions 7 and 8); `test/access-tools.test.ts` holds that no tool's name grants, decides, approves or publishes. Revoking narrows access, so it is an ordinary write the floor lets an agent make; what it deletes are copies stamped for that grant alone, and access again is a new request a person grants, so its compensation is `manual`. Rolling back changes the live, public page: its inverse would publish again, which is external and cannot be a compensation, so a person rolls forward (`manual`). The tool name has "rollback" in it, which the conformance kit reads as acting on a deployed runtime; its environment is declared `production`, which is true of the public page, and the floor then refuses an agent's call outright.

`evidence_set_tier` is declared `external` because one of its values publishes; a call that does not lower the tier to `public` is still checked as external (ADR 0025: what is declared is checked strictly). The manifest schema refuses an external tool as its own inverse (taking a call back must stay inside the app), so its inverse is `evidence_restrict_tier`, a write that only ever makes an item harder to reach: undoing a publish restricts it back; undoing a tightening would loosen it, which only the external tool does, so that undo fails and a person decides. Every tool lists `_meta["com.admetos/scopes"]: ["drive:app"]`. Every agent call is held to `floorRules` in Candor, whatever `admetos-receipt-id` it carries: the header has a receipt's shape or not, and nothing more can be checked, so it is recorded, never taken as a grant. What the floor would not simply allow (any external or irreversible tool) is refused `forbidden` to an agent: `evidence_set_tier`, `review_submit`, and the spending tools `review_import` and `review_draft` (billing needs a person's approval) are run by people through the gateway until the gateway attests what it forwards (ADR 0078 decision 8). Candor never sets `com.admetos/untrusted-output`; the gateway does, from `output`. `review_submit` is external because it delivers to someone outside the workspace. Person-only operations (approving an answer, deciding a request, granting access, publishing the trust page) have no tool. A tool's error never repeats a questionnaire's cells: an import problem names the row and the column.

## Events

From the outbox only. `subject` is the record's URN; `data` holds `{org, object, links, ...ids}` and never text, addresses or names (the card's title is the kind, "Security evidence", never the item's title); each event sets `idempotencykey`, `correlationid` and `hopcount`, and an event caused by another (a Drive file event) is derived from it with `deriveEvent` (its `causationid`, hop and chain). The drain publishes with Candor's machine token, which the bus lets publish only as `actortype: system`, `actorid: candor`, or as an agent with that agent's token attached; an outbox row outlives the agent's token, so every event is published as Candor, and the person or agent behind a change is in Candor's own rows and, for disclosures, the log. `links`: an evidence event links `from` its Drive file and `about` each Company OS document it cites.

Publishes (`com.admetos.candor.` plus):

| type | `data` beyond `org`, `object`, `links` |
|---|---|
| `trust_page.published`, `trust_page.rolled_back`, `trust_page.withdrawn` | `trustPageId, version` |
| `trust_page.proposed`, `trust_page.proposal_closed` | `changesetId`; the changeset's `work` card (`open` when proposed; `done` when published, `canceled` when another version is written) |
| `evidence.added`, `evidence.updated`, `evidence.withdrawn` | `evidenceId, tier, driveUrn` |
| `evidence.expiring` | `evidenceId, validUntil` (30 days before, once per `validUntil`; the cron also moves an item past its date to `expired` with `evidence.updated`) |
| `access.requested` | `accessRequestId, evidenceCount`; the `work` card (`state: open`) |
| `access.granted`, `access.denied`, `access.revoked`, `access.expired` | `accessRequestId?, grantId?` |
| `nda.accepted` | `grantId, ndaHash` |
| `evidence.disclosed` | `disclosureId, evidenceId, viewer` (pseudonym), `views`, `downloads`; batched per session |
| `signal.raised` | `grantId, signal` (`bulk_download`, `shared_credentials`, `rapid_paging`) |
| `review.received`, `review.drafted`, `review.approved`, `review.submitted`, `review.archived` | `reviewId, itemCount` (`drafted, needsHuman` on `review.drafted`); the review's `work` card |
| `review_item.proposed`, `review_item.approved`, `review_item.canceled` | `reviewId, itemId`; each item's `work` card (`open` until a person approves it, or the review is archived); `links` `part_of` the review and `about` each citation |
| `answer.proposed`, `answer.approved`, `answer.stale`, `answer.retired` | `answerId, version`; `links` `about` each citation |
| `disclosure_log.anchored` | `seq, headHash, sig, kid` |

Subscribes:

- `com.admetos.accounts.organization.deleted`, `installation.removed`, `member.removed`, `member.role_changed`, `member.teams_changed`, `person.erased`, `signing_key.retired`, `agent.revoked`.
- `com.admetos.drive.file.blocked`, `file.deleted` (withdraw), `file.versioned` (needs confirmation).
- `com.admetos.companyos.document.committed` (M5, source `adm://companyos`, the document's URN as `subject`): every approved answer citing it becomes `stale` (`answer.stale`, derived), and every drafted or approved item of a review not yet submitted that cites it goes back to a person (`needs_human`, reason `stale`; `review_item.proposed`, derived), an approved review back to `in_review`. A submitted review is never changed.
- When their publishers declare them: `com.admetos.scalar.organization.*` and `person.*` (keep links fresh), and an Operate decision on a `work` item (ADR 0078 decision 7).

Each delivery is verified (`verifyWebhook`), deduplicated on `id` (`received_events`), and lifecycle events are applied in `membershipVersion` order.

## Evidence bytes

Built in M3 (`src/drive.ts`, `src/evidence.ts`). Candor's Drive token is minted for Drive's audience with `drive:app` alone (client credentials, `org=`), which Drive confines to Candor's app space. The Drive port has five calls: `startUpload`, `upload` (small bytes from the Worker, for renditions in M4), `file`, `read` and `remove`; it has no share, link or file-request call, and `test/invariants.test.ts` fails if the source names one. `read` asks Drive for a five-minute signed URL, checks that it is on Drive's own origin, for the same file and for exactly the confirmed version, fetches it inside the Worker and returns only the body: the URL never leaves the function.

The gate (`open`) serves an item only while it is `active`, within `validFrom` and `validUntil`, and Drive reports its file in Candor's space, scanned clean, not trashed and at the confirmed version. Anything else answers `not_found`, so the reason is not information. A file Drive reports blocked at read time is withdrawn on the spot (`file_blocked`), before the event arrives. Drive's `file.blocked` and `file.deleted` withdraw every item on the file in the delivery's batch; `file.versioned` moves active items to `needs_confirmation` until an owner or admin confirms the new version. A withdrawn item never changes again.

## The disclosure log

One chain per org. M4 appends straight to D1: each append names its `seq` and the primary key serialises writers (see below); the `DisclosureLog` Durable Object, a queue in front of that, is not built yet. Entry: `{seq, at, action, actor, subject, data}`, `actor` being `{type: member | agent | guest | system, id}` where a guest is its pseudonym (`HMAC(viewer key, viewer id)`), never an address. `hash = SHA-256(prev_hash || canonicalJson(entry))`. Actions: `grant.issued`, `grant.changed`, `grant.suspended`, `grant.resumed`, `grant.revoked`, `grant.expired`, `nda.accepted`, `evidence.viewed`, `evidence.downloaded`, `rendition.created`, `rendition.deleted`, `viewer.exported`, `viewer.erased`, `log.exported`, `trust_page.published`, `trust_page.rolled_back`, `trust_page.withdrawn`, `review.submitted`. Anchors: the head is ES256-signed every 5 minutes when it moved. Verify reads at most 10,000 entries per call.

How it is built (M2): the pure chain is `src/core/audit.ts`; the D1 layer is `src/log.ts`. A guest's pseudonym is `gst_` plus the first 32 hex characters of `HMAC(CANDOR_HMAC_KEY, "candor/pseudonym/v1\n<org>/<viewer id>")`. Every append is checked first: an unknown action, a guest named by anything but a pseudonym, or any string in `subject` or `data` (keys included) shaped like an email address or a network address is refused, and nothing is written. An append names its `seq`; the primary key refuses a second row at that place and the loser re-reads the head and retries, so two writers can never fork a chain, with or without the `DisclosureLog` object's queue. An append can carry other statements that commit in the same batch (an erasure lands with its entry or not at all). An agent's `admetos-receipt-id` is stored both in the hashed entry (`receipt`) and in `receipt_id`; a column that disagrees with the entry fails verification. Anchors sign `canonicalJson({typ: "candor.disclosure_log.anchor/v1", org, seq, headHash, kid})` with ES256 (P-256); verifiers hold the public keys by `kid`. `GET /v1/log/verify` returns `next` when the range was cut at 10,000 entries. Viewer export writes `viewer.exported` before returning anything; if the log refuses, the export fails. The log export (`exportLog` in `src/log.ts`, behind `src/disclosurelog.ts`, which also answers verify for the routes, the member pages and the tool) does the same with `log.exported`; each page carries the hashes that chain its entries and the anchors inside it, so a page can be checked offline from the entry before it (or from genesis) with the anchor keys.

Keys (Doppler, set as Worker secrets): `CANDOR_KEK` is `<id>:<base64url 32 bytes>` entries separated by commas, the first current; `CANDOR_HMAC_KEY` is base64url, at least 32 bytes, for address, network-address and pseudonym hashes (all scoped by org, so one address in two orgs hashes differently); `CANDOR_ANCHOR_KEY` is a private P-256 JWK with its `kid`. Rotation of the KEK: put the new key first and keep the old one second; the cron re-wraps viewers' data keys (compare and set per row) until none is left on the old key; then drop it. Erasure deletes the wrapped key and the sealed address, and replaces `email_hmac` with `erased:<viewer id>`, so the address no longer finds the row.

## Money

Integer micro-dollars through the wallet, keyed for idempotency: `candor.review` (one per imported review), `candor.answer_draft` (per drafted item, LLM drafting only), `candor.trust_page_day` (one per org per day with a published page). Billing refusals pass through unchanged (402 with the x402 challenge, 403 `budget_exceeded`). Billing being unavailable never blocks a guest view or a revocation; charges retry from `meter_outbox`.

How it is built (M5, `src/meter.ts`). Prices, provisional until the owner sets them: `candor.review` 2,000,000 (two dollars), `candor.answer_draft` 20,000 per drafted item, `candor.trust_page_day` 50,000. Candor charges with its machine token for billing's audience (`wallet:charge`): `POST /v1/usage` for a charge, `POST /v1/holds`, `/capture` and `/release` for a hold. An import charges `candor.review:<review id>`, or `candor.review:<SHA-256 of org and idempotencyKey>` when the client gives a key, before writing anything: a refusal is the answer, unchanged; billing not answering still imports and leaves the charge in `meter_outbox` for the cron. Opted-in drafting holds the price of every question it sends, captures what was drafted and releases the rest; a refused hold is the answer and the drafter is never called. Each charge is written to `meter_outbox` once by its key (`INSERT OR IGNORE`); the cron records one `candor.trust_page_day:<org>:<UTC date>` per workspace with a published page and sends every waiting charge, at most 50 tries; a refusal is recorded (`refused_at`, `refused_code`) and not retried. Billing takes a key at most once, so a resend after a lost answer spends nothing more.

## Errors

`{error, message}`:

| code | status | when |
|---|---|---|
| `invalid_request` | 400 | body or query fails its schema |
| `unauthorized` | 401 | no valid token or session; a gateway token on `/mcp` |
| `forbidden` | 403 | the role or scope does not allow it |
| `person_required` | 403 | an agent or machine token on a person-only route |
| `not_found` | 404 | missing, in another org, withdrawn, expired or blocked (existence is information) |
| `conflict` | 409 | the record changed state (a decided request, a stale base version) |
| `precondition_failed` | 412 | an `If-Match` (ADR 0032) no longer matches |
| `uncited` | 422 | an answer with no citation, or a citation that does not resolve in the org (a Candor evidence record must be the org's and not withdrawn; a Company OS URN is accepted by its shape until Company OS can be asked) |
| `billing_refused` | 402 or 403 | billing refused a charge or hold; the answer is billing's own status and body, unchanged |
| `review_incomplete` | 409 | submit before every item is approved |
| `drafting_disabled` | 403 | LLM drafting asked for while the workspace has not opted in |
| `file_not_ready` | 409 | the Drive file is not in Candor's space, not scanned clean, or blocked |
| `rate_limited` | 429 | with `Retry-After` and `{error, retryAfter}` (ADR 0062) |
| `drive_unavailable`, `billing_unavailable`, `service_unavailable` | 503 | a platform dependency did not answer (`service_unavailable`: the drafting agent, or none is set up) |

Portal codes (same shape, no enumeration): `code_expired`, `wrong_code`, `too_many_attempts`, `nda_required`, `awaiting_approval` (202), `access_ended`.

## Limits

Per minute (ADR 0062, `durableObjectLimiter`): members 300 per caller and 600 per workspace; `/mcp` 120 per caller; portal 60 per address and 600 per org; code requests as ADR 0014 (one a minute and 10 an hour per address, 100 an hour per network address); failed tokens 60 a minute per address, then 429; code guesses 60 a minute per network address, counted before the code is checked, and each code's five tries claimed atomically. A workspace's removal withdraws its published page and stops the page-day charge; reinstalling restores the portal, and the page stays down until a person publishes it again.

## Retention

The disclosure log, NDA acceptances and disclosure receipts: at least 365 days, the org's `retention_days` if longer. Codes and sessions: at expiry; ended sessions an hour after they end. Renditions: at grant end (`sweepGrants`, which retries any Drive did not delete). Requests nobody decided: expired after 30 days. Reported disclosure receipts: with the log. Per-minute read counts: 2 days. The log loses only its oldest prefix and never its head; each pass records the last entry it removed and that entry's hash in the append-only `log_prunes`, and verify starts from the first entry kept (`prunedThrough`) only when a pass recorded exactly that end; a chain shorter than any signed anchor fails. The delete triggers on the log, NDA acceptances and disclosure receipts refuse any row younger than the org's retention, whatever the code asks; updates are always refused on the log and NDA acceptances (a receipt's view and download counters change in place while its session reads). The cron picks only workspaces with rows past their own cutoff, in org order, so a long retention never starves another workspace. Outbox and received events: 7 days after sending or receipt. Viewer data: until erased; erasure removes the sealed identity and its wrapped key from the live database (D1 backups and Time Travel keep them until they age out; ADR 0078 decision 5).

A single-use MCP read leaves an organization ID, an opaque ticket digest and an expiry on the primary. The [organization upgrade](../adr/0250-mcp-candor-ticket-ownership.md) preserves pre-existing claims with an explicit historical marker. The existing maintenance cycle can remove 256 entries per minute once they are ten minutes past expiry. An insertion can remove eight eligible rows. The [rollout procedure](../runbooks/mcp.md#candor-ticket-ownership) covers retention monitoring and rollback.

## Milestones

| | lands |
|---|---|
| M0 | ADR 0078, this spec, `PROVENANCE.md`, the Atrium notice |
| M1 | the app skeleton from `apps/research`: OIDC token verification, migrations with triggers, outbox, cron, subscriptions, lifecycle, back-channel logout, settings, manifest without tools. The browser sign-in (`/auth/login`, `/auth/callback`, `/auth/logout`) landed with the member pages (row "Sign-in"); `signIn` in `src/members.ts` is what its callback calls |
| M2 | the ported core with headers and its tests (`src/core/*`, `test/core.test.ts`); the disclosure log over D1 (`src/log.ts`), KEK re-wrap (`src/kek.ts`) and viewer identities with logged export and erasure (`src/viewers.ts`); the Atrium defects fixed, each with a test; the header and notice check. Routes, the Durable Object, the anchor cron and its event come with M4 |
| M3 | evidence on Drive: the Drive port (`src/drive.ts`), evidence records, routes and the gate (`src/evidence.ts`), the validity sweep in the cron, the Drive file subscriptions, the four `evidence_*` tools from one registry, the local floor on `/mcp`; `test/{evidence,invariants,mcp}.test.ts` and the policy and compensation round-trip conformance rules. The disclosure log, guests and grants still come with M4 |
| M4 | trust page and portal: `migrations/0003_portal.sql`; `src/{portal,http,trustpage,grants,watermark,mailer,events}.ts`; guests, codes (through `GuestMailer`, not Messaging), versioned NDA text, requests and the Inbox work card, grants at most once, pdf-lib watermarks, revocation that ends sessions and deletes renditions, guarded log appends, signals, disclosure receipts, viewer lookup, export and erase, retention of the log's oldest prefix, anchors in the cron with their event, the access-review CSV (first sellable release); `test/{portal,grant,security,guests,availability,retention}.test.ts`. Not in M4: the `DisclosureLog` Durable Object (D1's primary key serialises appends), pdf.js, the logo on the page, MCP tools for access, the trust page and the log, and the member pages with `/auth/login` |
| M5 | reviews: `migrations/0004_reviews.sql`; `src/core/questionnaire.ts` (written new: the row shape, CSV, the matcher), `src/xlsx.ts` (XLSX without a dependency), `src/reviews.ts` (import, draft, per-item approval as `review_item` work cards, cite-or-reject, submit once and logged, archive, the answer library, staleness on Company OS commits), `src/drafting.ts` (the `Drafter` port, off by default, and its gateway adapter), `src/meter.ts` (the wallet port, the meter outbox, trust-page days); eight review tools with their policy declarations; `test/{questionnaire,review,answers,drafting,meter,review-tools,mcpjam}.test.ts` and the committed MCP surface `test/mcp-surface.json`. Not in M5: a production drafting agent (its token comes from Govern; `index.ts` wires none, so opted-in drafting answers `service_unavailable`), a Company OS lookup for citations, delivery of submitted answers to the reviewer's portal (the answers are exported as CSV), an Operate decision event, and the member pages |
| M6 | hardening: the KEK rotation drill through the real scheduled handler (`test/kek-drill.test.ts`); the STRIDE threat model and the control map in `apps/candor/docs/`, each row citing evidence that exists (`test/docs.test.ts`); the copy lint (`test/copy.test.ts`); Atrium's guardrail scenarios against Govern's receipt, the floor and the person-only routes (`test/guardrails.test.ts`, adapted, with the header); the conformance kit's ten delivery rules against the real outbox (`test/delivery.test.ts`), which added one log line per published event; hostile XLSX archives (`test/xlsx-hostile.test.ts`). Atrium's `execute.ts` is not adapted (Govern and the floor decide agent calls). Not in M6: a surface in `apps/web` (ADR 0078, Not yet), the object URLs as pages (row "Sign-in"), the tools for access, the trust page and the log and the log export (row "Tools"), the conformance kit's reaction rules (the publish rules run, and the ordering rule from row "Tools"), and the product page once live |
| Sign-in | members' browser sign-in and pages: `migrations/0007_member_signin.sql`; `src/{signin,memberpages,shell}.ts`; `/auth/login`, `/auth/callback`, `/auth/logout`, `/app/*`, `/` and `/o/<kind>/<id>` as a page; `test/{signin,member-pages}.test.ts` against a fake Accounts (`test/fake-accounts.ts`, on the conformance kit's mock issuer) and a cookie-jar browser (`test/browser-kit.ts`). Not here: a surface in `apps/web` (ADR 0078, Not yet). Evidence and settings pages landed after (`/app/evidence`, `/app/settings`; `test/member-setup.test.ts`) |
| Tools | the remaining agent tools: `access_requests_list`, `access_revoke`, `disclosures_list`, `trust_page_propose`, `trust_page_rollback` (external, a person's), `disclosure_log_verify`, in the one registry and the manifest, with `test/mcp-surface.json` regenerated; `src/disclosurelog.ts` (verify and the log export, for the routes, the pages and the tool); `GET /v1/log/export` and `POST /app/log/export.json`, each page logged as `log.exported`; the conformance kit's `webhook.out-of-order-converges` run on a person's footing (`ordering` in `test/conformance.test.ts`); `test/access-tools.test.ts`. Granting, deciding and publishing still have no tool |
