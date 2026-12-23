# Candor threat model (STRIDE)

Status: M6, 2026-12-20. It covers the code in `apps/candor` as committed. The decisions are in ADR 0078, the routes and tables in `docs/specs/candor.md`. Every row names the test that shows the mitigation. `test/docs.test.ts` fails if a row cites no test file, or a path that does not exist. Paths are relative to `platform/`.

## What is being protected

| Asset | Where it lives | Why it matters |
|---|---|---|
| Security evidence (reports, letters, policies) | Drive, in Candor's app space; Candor stores only the URN and version | The reason a reviewer signs an NDA. Leaking it hurts the company and breaks its NDA with its own auditors. |
| Who saw what (the disclosure log) | D1 `disclosure_log`, hash-chained, append-only, anchored with ES256 | The record the company shows when asked "who has seen our pen-test letter?". It is worthless if it can be edited. |
| Reviewers' identities | D1 `viewers`, the address sealed with AES-256-GCM under a per-viewer data key wrapped by a KEK in Doppler | Personal data of people outside the workspace. Hashes are keyed and scoped to the org. |
| Questionnaire answers | D1 `review_items`, `answers`, `answer_versions` | A submitted answer is a contractual statement made to a customer. |
| Grants and sessions | D1 `grants`, `guest_sessions` (keyed hashes only), `member_sessions` (SHA-256 of the cookie value only) | They decide who reads evidence. |

## Trust boundaries

1. **Reviewer's browser to `/p/<slug>`.** Untrusted, unauthenticated until a code is proved. Product-local cookie `cnd_g`, Path `/p/<slug>`, no Admetos token (ADR 0078 decision 3).
2. **Member or agent to `/v1` and `/mcp`.** Accounts tokens at Candor's audience, verified by the SDK; agents come through Govern's gateway with a receipt, and Candor holds every agent call to the platform floor of its own, since the receipt header proves nothing.
3. **The bus to `/v1/webhooks/events`.** Signed per org and type, deduplicated.
4. **Candor to Drive, billing, the bus and Postmark.** Candor's machine token per audience; Drive's signed URL is checked for origin, file and version and fetched inside the Worker.
5. **Operators.** Hold the KEK, the HMAC key and the anchor key in Doppler. Candor does not claim to protect evidence from the operator: bytes are not app-encrypted (ADR 0078 decision 5).

## Threats and mitigations

| # | Component | STRIDE | Threat | Mitigation | Evidence |
|---|---|---|---|---|---|
| S1 | Portal | Spoofing | Someone asks for access with another person's address | A 6-digit code mailed to the address, 15 minutes, 5 tries, single use; the grant is bound to the verified address | `apps/candor/test/security.test.ts`, `apps/candor/test/portal.test.ts` |
| S2 | Portal | Spoofing | An address on a refused domain, or a lookalike suffix, gets in | Domain allow and deny lists (deny wins, suffix spoofing refused), checked at request, decision and every read; a refused address gets the same answer and no mail | `apps/candor/test/security.test.ts`, `apps/candor/test/grant.test.ts` |
| S3 | Portal | Spoofing | A stolen or replayed guest cookie | HttpOnly, Secure, SameSite=Strict, scoped to one slug, stored only as a keyed hash, ended on logout and on revoke, 12 hours at most | `apps/candor/test/security.test.ts`, `apps/candor/test/guests.test.ts` |
| S4 | `/v1`, `/mcp` | Spoofing | A token from another audience, a retired key, a revoked agent, a removed or erased person | SDK verifier at `urn:admetos:app:candor`; Candor's own records refuse retired kids, ended orgs, revoked agents and removed people | `apps/candor/test/lifecycle.test.ts`, `apps/candor/test/conformance.test.ts`, `apps/candor/test/mcp.test.ts` |
| S5 | Webhooks | Spoofing | A forged or replayed bus delivery | Signature per org and type, timestamp window, deduplication in the same batch as the change, payload org must match the envelope | `apps/candor/test/lifecycle.test.ts`, `apps/candor/test/isolation.test.ts` |
| S6 | Member sign-in | Spoofing | A forged or replayed sign-in: another person's code, a tampered ID or access token, a login CSRF, a stolen session cookie | Code and PKCE S256 with `state` (constant time) and `nonce` in a signed `__Host-` flow cookie; the code exchanged once as a confidential client; the ID token and the access token both verified and naming the same person and workspace; Candor's records refuse an erased person, an ended workspace or a removed person; the session is a random value in a `__Host-candor` `HttpOnly` `Secure` cookie, stored only as its SHA-256, replaced at every sign-in, ended by logout, back-channel logout, lifecycle events, a retired key and 12 hours | `apps/candor/test/signin.test.ts` |
| T1 | Disclosure log | Tampering | Someone with database access edits or deletes an entry | Triggers refuse UPDATE and early DELETE; the hash chain detects edits below the triggers; signed anchors detect a rebuilt chain and a chain cut short at the end; a missing prefix passes only where a retention pass recorded it (`log_prunes`) | `apps/candor/test/log.test.ts`, `apps/candor/test/migrations.test.ts`, `apps/candor/test/retention.test.ts` |
| T2 | Disclosure log | Tampering | Two writers race and fork the chain | `(org_id, seq)` primary key plus a conflict retry; tested with and without the queue | `apps/candor/test/log.test.ts` |
| T3 | Evidence | Tampering | Drive's file changes after it was approved, or is replaced by another file | The gate serves only the confirmed version; `file.versioned` sends items back for confirmation; signed URLs for another file or version are refused | `apps/candor/test/evidence.test.ts`, `apps/candor/test/invariants.test.ts` |
| T4 | Answers | Tampering | An answer changes after a person approved it | Approved versions are append-only (triggers); a second approval is a conflict; submit is once and logged | `apps/candor/test/review.test.ts`, `apps/candor/test/guardrails.test.ts`, `apps/candor/test/migrations.test.ts` |
| T5 | Trust page | Tampering | A member publishes, or two edits overwrite each other | Changesets guarded on the base version; only an owner or admin publishes or rolls back; each logged | `apps/candor/test/portal.test.ts` |
| R1 | Disclosure log | Repudiation | A reviewer, or the company, denies that a document was seen | Each view and download is logged before the bytes are served, with the pseudonym, the grant, the evidence and the version; exports and erasures are logged too | `apps/candor/test/portal.test.ts`, `apps/candor/test/log.test.ts`, `apps/candor/test/guests.test.ts` |
| R2 | Decisions | Repudiation | Nobody can say who approved a grant or an answer | Decisions and approvals are person-only and recorded with the member id; Govern's receipt id is recorded on agent calls (never used to authorize) | `apps/candor/test/grant.test.ts`, `apps/candor/test/review.test.ts`, `apps/candor/test/mcp.test.ts` |
| I1 | Evidence bytes | Information disclosure | Bytes leak through a public link, a second store or a Drive share | No R2 binding, no share/link/file-request call in the source, Drive's signed URL fetched inside the Worker and never handed out | `apps/candor/test/invariants.test.ts` |
| I2 | Evidence bytes | Information disclosure | A reviewer reads an item before the NDA, after expiry, past the view cap, or one the grant does not name | The grant gate: NDA revision accepted, state active, dates, cap counted atomically with the log entry, item named | `apps/candor/test/grant.test.ts`, `apps/candor/test/security.test.ts` |
| I3 | Evidence bytes | Information disclosure | A blocked (malware) or deleted file is served | Served only when Drive says scanned clean and in Candor's space; `file.blocked` and `file.deleted` withdraw the evidence | `apps/candor/test/evidence.test.ts` |
| I4 | Evidence bytes | Information disclosure | A copy leaves through download or screenshot | Download off unless both item and grant allow it; every page watermarked with the pseudonym. Watermarks deter and trace copying, they do not prevent it | `apps/candor/test/security.test.ts`, `apps/candor/test/grant.test.ts` |
| I5 | Any workspace | Information disclosure | One workspace reads another's data | Every query filters on `org_id`; guests are bound to one org; agents see only their org | `apps/candor/test/isolation.test.ts`, `apps/candor/test/guests.test.ts`, `apps/candor/test/guardrails.test.ts` |
| I6 | Reviewers' identities | Information disclosure | Addresses or network addresses in the log, events or the database in clear | Sealed with a per-row data key; keyed hashes scoped to org and purpose; `assertLoggable` refuses addresses in entries | `apps/candor/test/crypto.test.ts`, `apps/candor/test/log.test.ts` |
| I7 | KEK | Information disclosure | The KEK leaks or must be rotated | Keyring with re-wrap by the cron; drill: rotate, wait for zero pending, drop the old key | `apps/candor/test/kek-drill.test.ts`, `apps/candor/test/crypto.test.ts` |
| I8 | Portal | Information disclosure | Injected script reads the page or frames it | No script at all; nonce CSP with `default-src 'none'`, `frame-ancestors 'none'`; bytes framable only by the portal; escaping of typed text | `apps/candor/test/security.test.ts`, `apps/candor/test/portal.test.ts` |
| I9 | Drafting | Information disclosure | Evidence is sent to a model provider | Drafting is off unless the workspace opts in; the drafter gets only question text and URNs, never Drive bytes | `apps/candor/test/drafting.test.ts` |
| I10 | Member pages | Information disclosure | A cross-site form makes a signed-in person grant, publish or submit; injected text in a reviewer's reason or a question runs in a member's page | Every form needs the session's CSRF token (an HMAC of the session value) and Candor's origin; pages carry no script under the portal's nonce CSP; outsiders' words are escaped; the session cookie is not a credential on `/v1` | `apps/candor/test/member-pages.test.ts`, `apps/candor/test/signin.test.ts` |
| I11 | Disclosure log export | Information disclosure | The whole record of who saw what is taken quietly, or by someone who should not have it | Owners and admins only, as a person (agents and machine tokens are refused); pseudonyms and ids only, never an address; every page appends `log.exported` before it is returned | `apps/candor/test/access-tools.test.ts`, `apps/candor/test/log.test.ts` |
| D1 | Portal, `/v1` | Denial of service | Floods of requests or code guesses | Per-address and per-principal limits with the ADR 0062 429 shape; code tries capped | `apps/candor/test/app.test.ts`, `apps/candor/test/security.test.ts` |
| D2 | Dependencies | Denial of service | The bus, Govern, Operate, billing, Drive or mail is down | Human paths work with every outside service failing; events wait in the outbox; charges wait in the meter outbox | `apps/candor/test/availability.test.ts`, `apps/candor/test/meter.test.ts`, `apps/candor/test/outbox.test.ts` |
| D3 | Import | Denial of service | A hostile XLSX (zip bomb, ZIP64, encryption) | Size caps, entry caps, refusal of ZIP64 and encryption; a bad file is refused whole | `apps/candor/test/xlsx-hostile.test.ts`, `apps/candor/test/questionnaire.test.ts` |
| E1 | `/v1`, `/mcp` | Elevation of privilege | An agent or a product's machine token approves, grants, publishes or changes settings | Every member write route refuses agent and app tokens; no tool approves, decides, grants or publishes; the tools an agent may change things with only narrow access (`access_revoke`) or propose (`trust_page_propose`); rolling the trust page back is external and refused to agents | `apps/candor/test/guardrails.test.ts`, `apps/candor/test/mcp.test.ts`, `apps/candor/test/access-tools.test.ts` |
| E2 | `/mcp` | Elevation of privilege | An agent bypasses Govern and calls an external tool | The floor applies to every agent call whatever receipt header it carries, so external tools are refused to agents; `setTier` refuses an agent making an item public; `review_submit` refuses every agent | `apps/candor/test/mcp.test.ts`, `apps/candor/test/guardrails.test.ts`, `apps/candor/test/review-tools.test.ts` |
| E3 | Roles | Elevation of privilege | A member acts as an admin, or a stale token keeps an old role | Role checks per route; membership versions order role changes, which never widen from an older token | `apps/candor/test/lifecycle.test.ts`, `apps/candor/test/mcp.test.ts` |
| E4 | Portal | Elevation of privilege | A guest cookie reaches `/v1`, `/mcp` or webhooks, or a member token opens the portal | The two sides authenticate separately and refuse each other's credentials | `apps/candor/test/guests.test.ts` |
| E5 | Grants | Elevation of privilege | Two decisions on one request produce two grants | The grant id is reserved at request time; the insert is guarded; concurrency tested | `apps/candor/test/grant.test.ts` |

## Accepted risks and what is not covered

These are stated, not mitigated. They are tracked under "Not yet" in ADR 0078.

- Operators who hold the KEK and Drive's storage can read evidence. Candor does not claim zero access or customer-managed keys.
- There is no real antivirus engine behind Drive's scan port (ADR 0053 decision 7).
- Watermarks trace copies; a reviewer can still photograph a screen.
- Removing the last entries of the log (the tail) is detectable only once an anchor covers them; anchors are signed every 5 minutes when the head moved.
- `assertLoggable` is a shape check: a short IPv6 form such as `::1` would pass it.
- Company OS citations are checked by URN shape only until Company OS has a lookup API.
- The organisation-level controls (alerting, on-call, incident response, penetration test) are not Candor's and do not exist yet; see the gaps in `apps/candor/docs/control-map.md`.
