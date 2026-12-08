# 0050 The Admetos app

Status: accepted (2026-12-08). Builds on ADR 0001 (Accounts is the issuer), 0007 (realtime is a nudge), 0012 (person tokens through the gateway), 0014 (personal workspaces) and 0035 (connections are connected on Accounts). Its client contract is ADR 0051.

## Context

A person or a team using Admetos has no place to run it. Accounts renders server pages for identity, members, the approvals queue, the wallet, cards, connections and the audit log, one form at a time. Nothing shows, in one place, which agents are running across Govern, the products and other platforms, what they did, what waits on the person, what they may do and what they spend. The products each show their own slice. The jobs, users and information architecture are in the app's working notes (four users: a solo builder, a team admin, a team member, an agent owner); the ranked jobs all start with "what needs me now?" and "are my agents doing well?".

This ADR decides how the app is built and where its trust boundary sits. What it reads and how each service serves it is ADR 0051.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **A Vite and React single page app, served as static assets by one Cloudflare Worker** (`platform/apps/web`, Worker `admetos-web`, origin `app.admetos.org`). The Worker is the app's only backend: `/auth/*` and `/api/*` run in it first (`run_worker_first`), every other path is an asset, unknown paths fall back to `index.html` so deep links load the app. | The platform already runs on Workers, D1 and Durable Objects; one Worker keeps one origin, one deploy and one CSP. The screens are an authenticated tool, not documents to index, so server rendering buys nothing a static shell does not. |
| 2 | **Accounts stays the only issuer.** The Worker is a confidential OAuth client (`client_secret_basic`): authorization code with PKCE S256, `state` and `nonce` in a sealed, ten-minute `__Host-admetos-flow` cookie, the ID token verified against the issuer's JWKS (issuer, audience, nonce, and a `sid`, which is required). | One sign-in for the ecosystem; the app adds no identity of its own. A confidential client can hold a refresh token server side, which a public client in a browser must not. |
| 3 | **Tokens never reach the browser (the BFF pattern).** Each Accounts session (`sid`) gets one session vault, a Durable Object named by the sid, holding the refresh token and the access tokens it minted. The browser holds one `__Host-admetos` cookie, AES-256-GCM sealed with the cookie's name as additional data, naming only `{sid, sub}`. | A script injected into the page can read nothing worth stealing. The cookie is useless without the vault and the vault is unreachable without the Worker. |
| 4 | **Per-audience tokens from refresh with RFC 8707 `resource`**: the bus (`urn:admetos:events`) and billing (`urn:admetos:billing`) today, each audience alone, as Accounts' token endpoint requires. Refresh tokens rotate and a replay ends the family, so **every refresh in a vault is serialized** (one queue for all audiences) and reads the newest refresh token inside the queue; two tabs asking at once share one refresh. Cached access tokens are reused until 30 seconds before expiry. | Rotation plus concurrency is the classic way a BFF signs its own users out. A Durable Object gives one instance per session and strongly consistent storage, which a KV namespace cannot. |
| 5 | **A refused refresh (`invalid_grant`) ends the session; an unreachable issuer does not.** The first empties the vault and the next request answers 401 (the app sends the person to sign in again, back to the page they were on); the second answers 503 and the screen keeps what it showed. | An outage must never sign anyone out; a revoked grant must never keep working. |
| 6 | **Back-channel logout empties the vault.** `POST /auth/backchannel-logout` verifies the logout token (typ `logout+jwt`, issuer, audience, at most five minutes old, the back-channel event, a `sid`, no `nonce`) and ends the vault for that sid. Sign-out (`POST /auth/logout`, same-origin only) revokes the refresh token, empties the vault, clears the cookie and goes to the issuer's end-session endpoint. | Signing out of Accounts, a suspended account or an ended session ends the app's session on its next request, with no deny-list to keep. |
| 7 | **Workspace switch is a new sign-in with `org_hint`** (`/auth/login?org=<slug>`). The token's `org` claim is the workspace; the app never holds two. | Every platform service authorizes by the token's org; one token per workspace keeps that true without the app re-implementing membership. |
| 8 | **Realtime is a nudge behind a port.** The browser asks `POST /api/realtime`; the Worker mints a subscribe-only token for the org's events channel and returns an SSE URL (the same adapter Accounts' activity page uses, from `@admetos/sdk/realtime`). Each message only tells the app to refetch through `/api`, debounced 250 ms; with no URL or a dropped stream the app polls every 15 seconds. Tests use a memory feed. | No payload, token or vendor SDK reaches the browser, and every read is authorized again. The vendor sits behind the Worker's adapter and can change without touching a screen. |
| 9 | **Offline and loading.** A small in-memory cache per surface paints the last answer at once and refetches behind it; a failed refetch keeps the screen and says it is stale; writes are disabled offline. Loading keeps the real row geometry. Nothing is written to browser storage except the theme preference, so a shared or signed-out device keeps no workspace data. | Fast return to a screen without an offline database that would outlive the session. |
| 10 | **Routing and deep links.** Client-side routes: `/`, `/agents`, `/agents/:id`, `/work`, `/chat`, `/chat/:id`, `/drive`, `/connections`, `/governance[/mandates|rules|audit]`, `/billing`, `/org`. `/l/<urn>` opens a platform object in the app (a held call, a mandate, an agent, a connection, a card, a Drive item, a member) and hands every product record to Accounts' resolver (`/l/<urn>`), which knows each product's URL. The URN pattern is the contracts' `OBJECT_URN_PATTERN`, held equal by a test. | One link format across the ecosystem; the app owns only the objects it shows. |
| 11 | **No vendor SDK, token or platform origin in the browser code.** Screens call one typed port (ADR 0051); only the http adapter and the composition root call `fetch`; contracts are imported for types only, so zod never enters the bundle. Guard tests read the source. | Vendors are replaceable in the Worker; the UI layer stays provider-neutral. |
| 12 | **Surfaces other teams own are linked, not rebuilt.** The approvals queue and history, wallet top-up, cards, the audit log export, members and roles, and connecting or managing a connection stay on Accounts' pages. The app shows the summary and the one-tap action, and links there for the rest. | Secret-collecting flows (card numbers, OAuth connects) belong to the issuer (ADR 0035 decision 7, ADR 0036); one console per job, no second copy to drift. |
| 13 | **First-party id.** The manifest is `platform/apps/web/admetos-app.json`, id `admetos` (`WEB_APP` in contracts, now a first-party service id, still reserved for anyone else), scopes `openid profile email offline_access events:read realtime:subscribe wallet:read connections:read`, back-channel logout URI on its own origin. | The reserved id stays the platform's; a third party cannot register it. |
| 14 | **Design.** Podium's tokens, type, corners and motion; Jiggicons only; the agent orb (seeded by `agt_` id) for agents everywhere; NumberFlow for counts. Corners are continuous squircles through the kit's engine, including the paint path that gives Safari and Firefox real squircles (no plain border-radius fallback). No status dots except a person's presence. The window structure (sidebar plus one inset card, sticky grouped lists, 40 px rows) is adapted from yoji (Apache-2.0, see `THIRD_PARTY_NOTICES.md`). | One design system across the ecosystem; the owner's rule on dots. |

## Rejected

- **Next.js on Vercel, or server-rendered pages like Accounts.** Adds a second runtime and host for an authenticated tool that gains nothing from server rendering; Accounts' page-at-a-time model is what this app replaces.
- **A public client with tokens in the browser (PKCE only, tokens in memory or storage).** Any XSS reads them; refresh tokens cannot be held safely; every service would need CORS for the app's origin.
- **Sessions in KV with a sid deny-list.** KV is eventually consistent (a revoked session works for up to a minute) and cannot serialize refreshes, so rotation would race.
- **The whole token set in the cookie.** Several JWTs exceed the 4 KB cookie limit, and a cookie copy of a rotated refresh token is a replay waiting to happen.
- **A shared persisted offline cache (IndexedDB).** Workspace data would outlive sign-out on a shared device; the gain over an in-memory cache is small for a tool that is used online.
- **Rebuilding the approvals queue, wallet, cards, members and connections in the app.** Duplicates surfaces other teams own; card and OAuth flows must stay on the issuer.

## Invariants, as tests

- A cookie sealed under one name never opens under another, after expiry, or tampered; a short key is refused (`test/worker.test.ts`).
- Concurrent token requests run one refresh at a time with the newest refresh token; cached tokens are reused; `invalid_grant` ends the session and an outage does not; sign-out empties the vault (`test/worker.test.ts`).
- ID tokens need the flow's nonce and a sid; logout tokens need their typ, the event and a sid, and no nonce (`test/worker.test.ts`, signed with a real key).
- `return_to` never leaves the origin and never lands on `/auth` or `/api`; the URN pattern equals the contracts' (`test/links.test.ts`).
- Production never serves fixtures: a pending surface refuses with what it waits on (`test/client.test.ts`).
- Only the http adapter and composition root call `fetch`; no vendor SDK, token or platform origin in `src`; nothing but the theme in browser storage; contracts imported for types only (`test/guards.test.ts`).
- Realtime nudges are debounced and fall back to polling; unsubscribing stops both (`test/client.test.ts`).
- Every screen renders in each account shape, and only people get a presence dot (`test/screens.test.tsx`).

## Security boundary

The browser is untrusted and holds nothing but a sealed cookie naming a vault. The Worker is the trust boundary: it checks the cookie, the vault and the subject on every `/api` call, accepts writes only from its own origin, maps every upstream failure to a closed set of codes (never upstream text), and sets a CSP (`script-src 'self'`, `connect-src 'self'` plus the realtime origin, `frame-ancestors 'none'`). Every platform service still authorizes the token it receives; the Worker adds no authority of its own.

## Solo experience

A new personal workspace sees Home with three rows that close themselves as the platform state becomes true (bring an agent, connect a tool, set a budget), and every other screen with a one-line empty state and the action that fills it. No team chrome is drawn in a personal workspace. Until the org claim says `personal` (ADR 0051), the Worker reads Accounts' unchosen `p-` slug to decide; it only hides chrome, never grants anything.

## Migration and product adoption

Nothing moves. Accounts keeps every page; the app links to them. Products need do nothing; their records open through `/l/<urn>` and their activity appears in Work as it does on Accounts' activity page. As each service in ADR 0051 lands its person-facing read, one line in the app's `SURFACES` table moves it from pending to live.

## Consequences

- New app `platform/apps/web` (SPA and Worker), Durable Object class `SessionVault`, manifest `admetos-app.json`.
- Contracts: `WEB_APP = "admetos"` joins `FIRST_PARTY_SERVICE_IDS`.
- Dependencies: react, react-router, @number-flow/react, figma-squircle, jiggicons-react, jose (Worker), vite, tailwindcss.

## Owner steps

1. Register the app in Accounts from `platform/apps/web/admetos-app.json` as a first-party confidential client; link it to the events and billing resources (and connections, when ADR 0051's read lands). Note the client id.
2. Create the Worker `admetos-web` on `app.admetos.org`; set `CLIENT_ID` and `APP_ORIGIN` in `wrangler.toml` and `wrangler secret put CLIENT_SECRET` and `SESSION_KEY` (32 random bytes, base64: `openssl rand -base64 32`).
3. Deploy: `pnpm --filter @admetos/web build && wrangler deploy` from `platform/apps/web` (the first deploy applies the Durable Object migration `v1`).
4. Jiggicons: set `JIGGICONS_LICENSE_KEY` in the build environment so the paid icons are drawn (they are generated at build, gitignored, never committed).
