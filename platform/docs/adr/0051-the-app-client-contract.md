# 0051 The app's client contract

Status: accepted (2026-12-08). The data half of ADR 0050. Depends on ADRs 0026 (held calls), 0031 and 0040 (mandates), 0035 (connections), 0036 (cards), 0042 (teams), 0053 (Drive) and 0054 and 0055 (always-on and federated agents), several of which have not landed.

## Context

The Admetos app shows what every service holds: agents, held calls, activity, connections, mandates, rules, spend, members, files and conversations. Most of those services answer only app or agent tokens today, or answer a person only through Accounts' server pages. Building the screens against those gaps would either stall the app or tempt it to invent server behaviour. The app needs one contract that says what it reads, which of it is real today, and what each service must add for the rest.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **One typed port, `AdmetosClient`** (`platform/apps/web/src/client/port.ts`), is the only way a screen reads or writes: `viewer`, `home`, `agents`, `agent`, `setAgentPaused`, `approvals`, `decide`, `work`, `connections`, `cards`, `wallet`, `mandates`, `revokeMandate`, `policies`, `audit`, `members`, `drive`, `chat`, `send`. Shapes (`types.ts`) are each service's own record narrowed to what a screen draws; statuses and URNs come from contracts. Money is integer micro-dollars. | One contract to test, one place to see what the app depends on. |
| 2 | **Two adapters.** `http` calls the app's Worker at `/api` (ADR 0050), which calls the platform with the person's per-audience tokens and maps records to the app's shapes in pure, tested functions. `fake` holds deterministic fixtures in the same shapes, keeps writes in memory, and answers previews and tests. | Screens are built and tested against real shapes before every backend exists. |
| 3 | **The `SURFACES` table says which surface is live.** `live`: the http adapter calls an API that exists. `pending`: production refuses with `ClientError("pending", <what it waits on>)` and the screen says "Not connected yet"; previews and tests use the fake. A surface goes live by changing one line and adding its Worker route. **Production never serves fixture data**, by construction and by test. | Never invent server behaviour silently; the pending list is the report. |
| 4 | **Errors are a closed set**: `unauthenticated`, `forbidden`, `not_found`, `conflict`, `offline`, `unavailable`, `pending`. Screens choose their copy from the code, never from server text. The Worker maps every upstream status into the set; 501 carries `waitingOn`. | No upstream message reaches a person; every state has designed copy. |
| 5 | **Writes carry an idempotency key per intent** (`decide`, `revokeMandate`, `send`), and a vote is idempotent on (handle, person): a repeat returns the same state. | A double tap or a retry after a timeout must not vote twice. |
| 6 | **Every service serves a person the same way**: it accepts an access token for its own audience, minted from the person's refresh token with RFC 8707 `resource` (the rule Accounts already applies to the bus and billing), authorizes by the token's `org` and the person's role, and answers JSON. The Worker never calls a service with anything else, and no service is called from the browser. | One pattern for every service; no CORS, no browser tokens, no per-service sign-in. |
| 7 | **Secret-collecting and console flows stay on Accounts**: connecting or managing a connection, adding a card or setting card grants, topping up the wallet, inviting members and changing roles, the full approvals queue and history, and the audit log export. The app links to them (`accountsUrl`). | ADR 0035 decision 7 and ADR 0036; one console per job. |
| 8 | **Generated UI in chat follows the shared spec** (GENUI.md): a message is `{text, ui?: {type: "genui", v: 1, program}}`, the text always readable alone. Until the app vendors the shared core, it draws exactly one domain component, `Approval(id)`, loading the held call by id through `approvals` and voting through `decide`; any other program draws nothing under the text (the spec's fallback 5). | Agents supply ids, never content; the shared layer is not duplicated. |

## What is live, and what each pending surface needs

| Surface | Today | Needs (service, endpoint, scope) |
|---|---|---|
| `viewer` | live: the session's ID token claims | Accounts: `personal` in the `org` claim, and `GET /v1/me` (scope `profile`) listing the person's workspaces, so the switcher can list them and the Worker stops reading the `p-` slug. |
| `work` | live: events `GET /v1/activity` (`events:read`) | Events: a cursor on `/v1/activity`, the card title from `/v1/links` in the same answer, and a way to ask "events I caused" without exposing actor ids (today Mine shows nothing rather than everything). |
| `wallet` | live: billing `GET /v1/wallet`, `/v1/ledger` (`wallet:read`) | Billing: a period total and per-agent spend (today summed from the recent ledger page), and agent names on entries. |
| `setup`, `saveSetup` | live: Accounts `GET` and `POST /v1/orgs/:org/setup` with a person's token at `urn:admetos:accounts` (`org:read`) | Nothing. Reads for any member; a save is an owner's or admin's (their role now, never a token scope), idempotent per `Idempotency-Key`: it names the workspace, installs first-party products (`install`, audited as on `/install`), reserves the first agent's id in the workspace under Govern (`bindAgent`, so Govern's first token for it binds the same row), records the agent's colour and the AI client (migration 0015), and sends invitations as the members page does. A personal workspace takes no invitations, so its setup ends at the client. Govern still makes the agent a runtime record of its own when it first acts. |
| `home` | pending | Composed by the Worker from `approvals`, `agents` and `work` once those are live, plus the setup state above. |
| `agents`, `agent`, `setAgentPaused` | pending | Govern and the agent layer: a person-token registry of the agents in a workspace from Govern, products and federation (ADRs 0054, 0055) with state, current focus and spend; per-agent runs, scorecards (ADRs 0047 to 0049), mandates; `POST` pause and resume (the kill switch, per agent). |
| `approvals`, `decide` | pending | Govern: `GET /api/v2/approvals?state=waiting|decided` and `POST .../votes` for a person token (ADR 0026), with `mayVote` and votes still needed. |
| `mandates`, `revokeMandate`, `policies` | pending | Govern: person-token reads of mandates and rules, and mandate revoke (ADRs 0031, 0040, 0025). |
| `connections`, `slackChannels`, `chooseSlackChannels` | live: Accounts `GET /v1/orgs/:org/connections` and `GET`, `PUT /v1/orgs/:org/connections/:id/slack/channels` with a person's token at `urn:admetos:accounts` (`org:read`) | Nothing. Accounts calls the connections service's manage API with its own token for the person the token names, as its Connections page does, so the answer is that page's rows (ADRs 0035, 0069). The screen lists the viewer's own and the workspace's connections; a member's own, which an owner or admin sees on the page, is left out because the screen names no other owner. Connecting, granting and disconnecting stay on Accounts (decision 7); Accounts also answers `DELETE /v1/orgs/:org/connections/:id` as the page does. |
| `cards` | pending | Card vault: a person-token read of cards and their agent grants, never the number (ADR 0036). |
| `audit` | pending | Accounts: the audit log as JSON for owners and admins (the console agent's surface). |
| `members` | live: Accounts `GET /v1/orgs/:org/members` with a person's token at `urn:admetos:accounts` (`org:read`) | Accounts: presence. The answer mirrors the members page: every member sees names, emails, roles and teams; last activity and pending invitations are for owners and admins only; a personal workspace has no teams. Accounts keeps no presence, so only the viewer reads as here now. The Worker also names the people Drive shares are to from it ("Former member" for someone no longer in the workspace), and draws shares by id as before when Accounts does not answer. |
| `drive` | live: the Worker's `/api/drive` over the Drive service binding (ADR 0053); a file's presence and discussion through the collab port, in the file's room (ADR 0073) | Nothing for listing, upload, sharing, versions, trash, search, thumbnails and PDF text. A file's room needs collab's `DRIVE` binding. |
| `chat`, `send` | pending | The agent layer: a person's conversation with an agent (ADRs 0027, 0054), messages in the GENUI wire shape. |

## Rejected

- **Calling services from the browser with CORS.** Puts tokens in the browser (ADR 0050) and multiplies the places authorization is configured.
- **One aggregate "app API" service.** A second copy of every service's authorization; the Worker composes, the services decide.
- **Showing fixtures in production behind a banner.** A person would act on numbers that are not theirs.
- **Hiding pending screens.** The navigation would change shape as services land; "Not connected yet" inside the card is honest and stable.

## Invariants, as tests

- `composeClient(live, null)` refuses every pending surface with its `waitingOn`; the live list is exactly what the http adapter calls (`test/client.test.ts`).
- Status codes map to the closed set; 501 is pending with its source; a network failure is offline (`test/client.test.ts`).
- Votes are idempotent; multi-person approvals count down (`test/client.test.ts`).
- Activity becomes work without claiming to know who acted; budgets in credits become micro-dollars; unlimited budgets are left out (`test/worker.test.ts`).
- Every screen renders from the fake in each account shape; loading, error, pending and stale states render through the shared primitives (`test/screens.test.tsx`).
- The manifest parses and has no problems as a first-party app (`test/worker.test.ts`).
- Connections: Accounts answers the person the token names and nobody else (another person's Slack link is `not_found` whoever the request names; an agent's or a product's token is refused), passes the revision through and relays refusals scrubbed (accounts `test/connections.test.ts`); the Worker asks only Accounts and maps its answer to the closed set (`test/worker-connections.test.ts`).
- Members: Accounts answers any member and nobody else, with manager-only facts left out for members and no teams in a personal workspace (accounts `test/setup.test.ts`); the Worker maps it, asks it once per request, names shares from it and never fails Drive when it does not answer (`test/worker-members.test.ts`, `test/worker-drive.test.ts`).

## Owner steps

1. Re-register the app's manifest in Accounts (`/operator/apps`) so its web client asks for `org:read` and is linked to the accounts audience; people already signed in to the app sign in again once, to consent to it.
2. In Accounts, add `personal` to the `org` claim (one line in the claim hook). Connections need no new link: the app reaches them through Accounts' own routes at the accounts audience.
3. Nothing else until a pending service lands; each lands with its own ADR and moves one row of the table above.
