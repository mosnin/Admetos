# Console spec

The signed-in pages of Accounts (`apps/accounts`): the account and the orgs it belongs to. Roles are the platform's `owner | admin | member` (ADR 0002). Rules: `apps/accounts/src/members.ts`.

## Pages
- `/`: name (the heading), email; Workspaces: each org with your role ("Personal" for your own), your personal workspace first, then "Create a workspace" (name and handle; the handle is the token's `org.slug` and does not change); Password: "Set password" or "Change password" (`specs/sign-in.md`); Two-step verification: On or Off, with Turn on or Turn off; your unexpired sessions, named by browser and system ("Chrome on Mac", the full user agent as the row's title). Any session but the current one can be ended; the current one signs out. Your data: "Download your data", and "Delete account" (below).
- `/account/export`, `/account/delete`, `/account/delete/confirm`: download your data and delete your account (below, "Your data").
- `/messaging`: your numbers and accounts for messaging your agents, where messages go in each workspace, and quiet hours (below, "Messaging"). Linked from `/` when `MESSAGING_URL` is set; 404 otherwise.
- `/two-step/setup`, `/two-step/confirm`: the key and setup link, then the backup codes, shown once (`specs/sign-in.md`, "Two-step verification").
- `/orgs/<slug>`: the org's members (the members table, below), teams, installed apps and agents, to everyone in it, and Leave for everyone but the last owner. Owners and admins also see pending invitations, the invite form (not in a personal workspace), app removal and the name (rename). Owners of a workspace that is not personal also see "Delete workspace", which asks them to type its handle. Anyone else gets 403, whether or not the org exists. Agents are the ones Govern has bound to the org (`agentPrincipal`, ADR 0011), by name, revoked ones marked; the section is left out until there is one. The list is read-only: agents are added, suspended and deleted in Govern.
- `/orgs/<slug>/audit`: the workspace's security audit log, owners and admins only (below). Linked from `/orgs/<slug>` for them.
- `/orgs/<slug>/autonomy`: what the org's agents asked of the gateway and of people, owners and admins only (below, "Autonomy"). Linked from `/orgs/<slug>` for them.
- `/orgs/<slug>/activity`: the org's newest 50 events, newest first, live. Same membership check as `/orgs/<slug>` (403 whether or not the org exists; signed out goes to `/login` and back). Linked from `/orgs/<slug>`. Details below.
- `/cards`: your cards, and `/orgs/<slug>/cards`: the workspace's, owners and admins only (below, "Cards"). Linked from `/` and, for them, from `/orgs/<slug>`.
- `/operator/apps`: register or update an app from its manifest. Operators only (below).
- `/operator/agents`: the kill switch for one agent id: Revoke or Reactivate. Operators only (below).
- `/operator/keys`: the issuer's signing keys: Rotate, and Retire immediately for a key that is no longer current. Operators only (below).
- `/invite/<id>`: join. Requires a signed-in user whose verified email is the invited address; signed out goes to `/login` (where the code verifies the address), unverified to `/verify`, both returning here. A used invitation opens the org; an expired or withdrawn one says so.

## Personal workspace
"Workspace" is the product word for an org (ADR 0015); code, claims and tables keep `org`. Every account has a personal workspace, made with the account (ADR 0014): an org named "<Name>'s workspace" ("Personal workspace" until the name is given; migration 0006 renamed those made as "<Name>'s space"), a generated handle (`p-` and 12 characters), the person as its only owner, and `metadata` `{"personal":true}`. It is an ordinary org everywhere else: tokens, apps installed in it, activity. It has no other members: its page has no invite form, and the organization plugin refuses invitations and new members for it. Only `createPersonalSpace` sets that metadata: a workspace a person creates carries none, and a rename changes the name and nothing else (the handle and metadata are refused), audited as `organization.renamed`. Other workspaces are created beside it from `/` or `/select-org`. Wherever Accounts lists workspaces (`/`, `/select-org`, `/device`, `/install`) the personal one comes first and is marked "Personal".

## Roles
- Only owners and admins invite, change roles, remove members, withdraw invitations, remove apps and rename.
- Nobody invites or assigns a role above their own; only an owner changes or removes an owner.
- The last owner can be neither demoted, removed nor leave.
- Removing or leaving revokes the person's refresh tokens for the org, deletes their consents there and ends their sessions whose active workspace is that one (back-channel logout to each app; the leaver's current session stays and leaves the workspace). The MCP gateway's exchange is refused for them at once, and `com.admetos.accounts.member.removed` is published so every product ends their access too (`specs/events.md`, "Accounts events"). Access tokens already issued are not revocable and last 15 minutes. The plugin's JSON leave and remove do the same: it all happens in one hook (auth.ts) that both paths run through.
- Changing a role publishes `com.admetos.accounts.member.role_changed`.
- Teams (ADR 0042): owners and admins of a workspace that is not personal make, rename and delete teams and put members in them, on `/orgs/<slug>`. Names are unique in the workspace (ignoring case), at most 80 characters, never an address; a workspace holds at most 200 teams and a person is in at most 32. Every change to a person's teams moves their membership version and publishes `member.teams_changed` with their whole footing; a name change publishes `team.updated`; a deletion publishes each member's footing, then `team.deleted`. Leaving or removal takes the person out of every team there. A personal workspace has no teams and its page never mentions them.

## Members table
One row per member, then pending invitations (owners and admins). Everyone sees a person's initials, name over address, role, and, once the workspace has a team, "Approves for": the teams they are in, since a team approval (ADR 0044) counts only its people; a dash when none. Owners and admins also see "Two-step" (On, or Off tinted as a risk) and "Active" (the last use of any of their sessions: Today, Yesterday, N days ago, then weeks and months), change an editable role in its row, and remove a person from the row's "More" menu. The role select saves on change through the one same-origin script `/assets/members.js` (`script-src 'self'` on this page, for owners and admins only); without it a Save button sits beside the select. A member's page loads no script. On a phone each row is a card with its cells labelled. No status dots: two-step and activity are words.
- Deleting a workspace: owners only, never a personal one, confirmed by typing its handle (`/organization/delete` over JSON is owners only too, through the same hook). Before the workspace is deleted, every refresh token and consent in it is revoked, its installations and agent principals are deleted, and every session in it but the owner's ends. `com.admetos.accounts.organization.deleted` is published. Installed apps cannot receive it (their grant is gone with the workspace); it stays in the log.

## Invitations
Organization plugin invitations, 48 hours, `inv_` ids. Mail goes through the `Mailer` port (`specs/sign-in.md`, "Email delivery"); if sending fails the invitation is withdrawn and the page says so. Inviting the same address again resends. At most 20 invitations per sender per hour.

## Activity
What a row shows is the event's summary and nothing else: time, the publishing app (its installed name, else the id from `source`), the type without `com.admetos.<app>.` (e.g. `task.completed`), the subject, the trace id when the event has one (`<code class="trace">`, which one click selects whole; the trace its webhook deliveries share, ADR 0029), and who acted as a kind: Person, Agent or App (`actortype` user, agent, system). Never `data`, `dataref` or `actorid`.

- Reading. Accounts signs its own bus token per request (`activity.ts`, auth.ts `consoleBusToken`, a server-only endpoint with no HTTP route): audience `urn:admetos:events`, `sub`, `client_id` and `app` all `accounts`, `org` the viewer's org with role `app`, scope `events:read realtime:subscribe`, 60 seconds. It never reaches the browser. With it Accounts calls `GET /v1/activity?limit=50` (`specs/events.md`) and keeps only the summary fields of each item, whatever the bus sends. That token cannot read payloads (`GET /v1/events` needs `events:subscribe`), publish or subscribe webhooks.
- Live. With realtime on, the same token asks `POST /v1/realtime/token` for `org:<orgId>:events` alone, and a browser feed adapter (`RealtimeBrowserFeed` in `@admetos/sdk/realtime`; Ably's SSE endpoint today) turns the subscribe token into one URL, put on the list as `data-live`. The page's one script (`/assets/activity.js`, served by Accounts; CSP `script-src 'self'`, `connect-src 'self'` plus that URL's origin) opens it with `EventSource`; no vendor SDK. Every message is a nudge: 250 ms later the script refetches `/orgs/<slug>/activity/feed` (the rows as HTML, membership checked again) and prepends the rows it has not shown, keeping 50. It also refetches when the stream opens. Nothing animates.
- Fallback. When realtime is not configured (`REALTIME_FEED` unset in Accounts), the bus will not mint a token, or the stream closes (an expired token included), the script refetches every 15 seconds instead. A 401 or 403 from the feed stops it; a redirect (signed out) or a network error is retried on the next nudge or poll. When the bus cannot be read (or `EVENTS_URL` is unset) the page still renders and says "Activity is unavailable right now", and the feed answers 503.

## Audit log
An append-only record of security-relevant actions, in Accounts' D1 database (`auditLog`, migrations 0008 and 0009; `apps/accounts/src/audit.ts`). Triggers refuse every UPDATE and DELETE but two (ADR 0020): clearing a row's IP and nothing else (erasing an account), and deleting a row at least 365 days old (retention, above). So nothing, Accounts included, can rewrite a row or remove a recent one; rows about a deleted workspace or an erased person stay. Each row has a sequence number, time, the workspace (null for an account-level action), the account it is about, who did it (`user`, `agent`, `app`, `operator`, `system`, or `anonymous` for a sign-in attempt that names no account), the action, its target (an id), success or failure, the caller's IP, the trace id and a small object of ids. Never a code, password, token or email body.

| Action | Recorded by |
|---|---|
| `sign_in`, `sign_in.failed`, `sign_in.locked` (with the kind: password, code, two-step, reset) | the sign-in pages |
| `password.set`, `password.changed`, `password.reset` | the account page and `/reset` |
| `two_factor.enabled`, `two_factor.disabled` | the account page |
| `member.invited`, `member.joined`, `member.role_changed`, `member.removed`, `member.left`, `organization.created`, `organization.deleted` | the organization plugin's hook, console and JSON alike |
| `member.added` | adding a member directly (`addMember`, server only): by the admin whose session the call carries, else by Admetos (`system`) |
| `installation.created`, `installation.removed` | `/install` and app removal |
| `operator.app_registered` | `/operator/apps` |
| `mcp_permissions.changed`, `mcp_clients.changed` | Settings commits, including a matching [receipt fingerprint](mcp-permissions.md#verify-a-saved-revision) on permission edits from the current issuer |
| `mcp_receipt.exported` | Accounts before returning a private revision file. Includes the target kind, revision and digest. |
| `mcp_key.created`, `mcp_key.used`, `mcp_key.refused`, `mcp_key.revoked` | MCP key lifecycle |
| `token.exchanged`, `token.exchange_refused` | the MCP gateway's token exchange (ADR 0012), in the subject's workspace |
| `agent.revoked`, `agent.reactivated` | the operator kill switch, `/operator/agents` (ADR 0011) |
| `account.exported`, `account.erased` | "Your data" on the account page (ADR 0020) |
| `mcp_consent.disconnected` | Disconnecting one member's MCP registration in one workspace through the reviewed screen or the provider's JSON operation. The audit preserves the consent revision and task class. [Scope and lifetime](mcp-gateway.md#oauth-disconnection) |
| `consent.revoked` | revoking a non-MCP app's consent (`/oauth2/delete-consent`), which also revokes that app's refresh tokens for the person in that workspace (ADR 0028) |
| `session.revoked` (with which: one, all, others) | ending sessions, from the account page or Better Auth's revoke endpoints (ADR 0028) |
| `signing_key.rotated` (with the previous and new kid) | the operator's key rotation, `/operator/keys` (ADR 0028) |
| `signing_key.retired` (with the operator's reason and how many sessions are to end) | retiring a key at once, `/operator/keys/retire` (ADR 0028) |

`/orgs/<slug>/audit` shows the workspace's rows, newest first, 100 a page with "Older": what happened, to whom (a member by name, anything else by id), when, and who did it. A personal workspace's page also shows its owner's account rows (sign-ins, password and two-step changes). IPs are kept but not shown. Members get 403; anyone else gets what `/orgs/<slug>` gives them.

Use **MCP settings** (`?kind=mcp`) for permission and client rule edits. Accounts selects these entries in the database before paging. Receipt exports and access key events are under **Keys and data**.

## Autonomy
The gateway's autonomy meters for one workspace (`specs/mcp-gateway.md`, "Autonomy meters"; `apps/accounts/src/autonomy.ts`), over the last 30 days, or 7 or 90 (`?days=`; anything else is 30), UTC days, today included. Owners and admins only; members get 403, anyone else what `/orgs/<slug>` gives them.

- Summary: agent calls (and how many were changes); decisions asked of people per 1,000 agent calls; the share of calls that named their record; the share of changes that can be undone; the median time to answer an approval, as its bucket, with how many were answered and lapsed; calls a default budget would have held.
- Decisions: allowed, held for approval, denied, refused for want of a decision.
- Agents: busiest first. Each row reads name, then records touched, then one secondary line: calls, sends, deletes, its busiest day and the days it passed a default budget. An agent bound to the workspace (`agentPrincipal`) is shown by name; any other has been removed and reads "Removed agent", its id first on the secondary line.
- The default budgets, stated as counted and not enforced.

Accounts asks the gateway's `AutonomyReports` entrypoint over a service binding (`GATEWAY_METERS`, RPC; it has no URL), for the viewer's workspace only, and keeps an answer only if it parses as that workspace's report. Without the binding the page says the meters are not connected; when the gateway cannot answer, "The report is unavailable right now". With no agent calls in the period it says so instead of showing zeros.

## Cards
The card vault's pages (ADR 0036, `specs/cards.md`; `apps/accounts/src/cards.ts`). Shown only with the `CARDS` binding.

- Each card by brand, last four and expiry, then the agents that may pay with it, each with its limits, what it used this period and its end, and Stop.
- "Let an agent pay with this card" opens the grant form: agent, currency, most per payment, most per period, period, sites (optional), until. Agents are the live ones bound in a workspace the viewer can grant in; on `/cards`, every workspace the person is in, each agent marked with its workspace.
- "Remove card", "Add a card" (to the provider's hosted page, https only), and the latest payments.
- A personal workspace's `/orgs/<slug>/cards` redirects to `/cards`. Members get 403. When the vault cannot be read the page says "Cards are unavailable right now. Try again." with 503.

No field on these pages takes a card number.

## Messaging
A person's handles for texting their agents (ADR 0037, `specs/messaging.md`; `apps/accounts/src/messaging.ts`). One page for the account, because handles are the person's in every workspace.

- Your numbers and accounts: each handle by app and masked address. A pending one shows the code to send from it and where to send it, and a field for the code that comes back ("Link"). A verified one says Primary or Stopped, and offers Make primary, Allow or Stop approval requests, and Remove. "Add one" takes the app and the number or address.
- Where messages go: every workspace you are a member of, personal first, with its active agents to choose from ("Nobody" clears it) and "Approval requests". With more than one routed, one is the Default and the others offer Make default. Only an active agent of that workspace can be chosen; the service is called with a token for that workspace.
- Quiet hours: from, to and a time zone; Turn off when set.

Accounts reads and changes all of it through the messaging service with its own server-only token (`messaging:manage`); the browser never holds one. The service's refusals are shown in the page's own words. When it cannot be read the page says "Messaging is unavailable right now" (503). Every post goes through the rule below.

## Your data (ADR 0020)
Code: `apps/accounts/src/rights.ts`; routes in `app.ts`.

- Download. "Download your data" posts to `/account/export` (same origin, a verified session with a name) and answers a JSON file, `admetos-account-<date>.json`, `cache-control: no-store`: `format` `admetos.account-export`, `version` 1, then `profile` (id, name, email, verified, image, two-step on or off, dates), `signIn` (whether a password is set; linked providers such as Google, with their account id), `memberships` (each workspace with your role), `ownedWorkspaces` (workspaces you own: member count and installed apps, never the members), `sessions` (unexpired, with browser, IP, workspace and which is this one), `connectedApps` (consents and live refresh grants by app and workspace, with scopes and dates), `mcpKeys` (your own key metadata without material, hashes or hints), `mcpPermissions` ([your own saved limits](mcp-permissions.md#your-account-download)) and `audit` (rows about you or done by you, oldest first, at most 10,000, `truncated` past that). Never a password hash, token, token hash, code, secret or backup code; never another person's name or address; the IP of an audit row only when you were its actor. 5 downloads an hour; each writes `account.exported`.
- Delete. "Delete account" opens to "Email me a code", or, while you are the only owner of a workspace with other members, to "First make someone else an owner of <workspace>, or delete it." (each one linked), and posting anyway is refused with "You're the only owner of <workspace>. Make someone else an owner, or delete it, first." The code step is in `specs/sign-in.md` ("Deleting an account"); its page says "Your account and personal workspace are deleted, and you leave every other workspace. This can't be undone." Then, in order:
  1. In every workspace: `member.removed` (reason `left`, by the person) and `person.erased` are published, the person's refresh tokens and consents there end and the membership goes, audited as `member.left`. A workspace nobody is left in (their personal one, or a team only they were in) also publishes `organization.deleted`; its invitations go, and a personal one is renamed "Personal workspace" (on its outbox rows too), so it no longer carries their name. It stays, with its installations, until its events are sent, so its apps receive them, then the retention job deletes it (below).
  2. Every session ends through the session hook, so each app that had tokens in one gets a back-channel logout. Every refresh token is revoked and then deleted with the access token rows, consents, device codes, the two-step secret and backup codes, session-to-app records, invitations they sent or that were addressed to them, pending codes for their address and rate-limit counters keyed on their address or id. Apps an operator registered stay (the client's user id is cleared).
  3. `account.erased` is written, and every audit row about them or done by them loses its IP (the only update the audit log allows). Rows stay, by user id; they never held an address. Then the sign-in methods and the user row are deleted. The id is never reused.
- A person who is the only owner of a workspace with others in it hands it over (Owners can make another member an owner) or deletes it first. Erasing through the server endpoint refuses the same way.

## Retention (ADR 0020)
The cron (every five minutes, `src/retention.ts`) deletes, at most 500 rows per step per run, oldest first, so it is bounded and running it again deletes nothing twice:

| What | Kept until |
|---|---|
| Verification rows (codes, two-step challenges, OAuth state) | they expire |
| Sessions, and their session-to-app records | they expire (no back-channel logout: apps saw the session's own expiry) |
| Rate-limit counters | they expire |
| Sent outbox rows | `OUTBOX_RETENTION_DAYS` after the bus took them (default 7). Unsent rows stay. |
| Audit rows | `AUDIT_RETENTION_DAYS` (default 400). A trigger refuses to delete a row younger than 365 days, whatever is configured, and a smaller setting is raised to 365. |
| A workspace nobody is in (only erasing an account leaves one) | its events are sent, or 7 days have passed. Deleted as an owner's delete deletes one (grants, consents, installations, agent principals, invitations), audited as `organization.deleted` by Admetos. |
| A rotated-out signing key | 10 hours 30 seconds after its rotation (`KEY_RETENTION_SECONDS`); the JWKS already leaves it out by then (ADR 0028). |
| A finished signing-key retirement (`signingKeyRetirement`) | 30 days after it finished; its audit row stays. |

## Operators
Operators are the user ids in `OPERATOR_USER_IDS`, the same list the provider allows to manage OAuth clients. `/operator/apps` is how an app gets registered in production (`specs/app-manifest.md`, "Registering an app"). Code: `apps/accounts/src/operator.ts`, routes in `app.ts`.

- Who. Signed out goes to `/login` and back. Anyone signed in who is not an operator gets exactly what an unknown path gets (404), on every method, so the page is not revealed. An operator with an unverified address goes to `/verify`.
- Fetch or paste. "Origin" fetches `<origin>/.well-known/admetos-app.json`; "Paste a manifest" takes the JSON as is. The fetch is guarded like a webhook delivery (`@admetos/sdk/ssrf`): https on the default port, no credentials, a public name or public IP literal, every A and AAAA address public, no redirects (a 3xx is refused, not followed), at most 64 KB, 5 seconds.
- Review. The manifest is checked as `admetos-conformance` checks it offline (`checkManifest`: the schema and `manifestProblems`, which include reserved ids); every problem is listed and nothing is registered. A valid one shows id, first party, homepage, redirect URIs, native redirect URIs, back-channel logout, scopes, agent scopes, MCP URL, published types and subscriptions, then Register, or Update when the id exists, with "Rotate secret".
- Confirm. `POST /operator/apps` checks the manifest again and calls `registerAppFromManifest` with the operator's session. A new app's page shows its client id and secret (and the native client id when declared) once; the secret is stored hashed and never logged. Updating keeps the client id and secret; with "Rotate secret" the web client gets a new one, shown once, and the old one stops working at once.
- Agents. `/operator/agents` takes an agent id and Revoke or Reactivate. Revoking stops new agent tokens for that id in every workspace at once (`agentPrincipal.status`; issued tokens live until they expire), publishes `com.admetos.accounts.agent.revoked` in the agent's workspace so apps that cached it stop it too, and writes `agent.revoked`; reactivating writes `agent.reactivated` and publishes nothing. An unknown id reads "No agent with that id" (404). Agents are still added, suspended and deleted in Govern; this is Accounts' own stop.
- Signing keys. `/operator/keys` lists the keys the JWKS publishes (kid, when it was added, and for a rotated-out key when it leaves) and has one action, Rotate (ADR 0028). Rotating adds an ES256 key and makes it current; the old key stops signing at once and stays published for the longest signed token's lifetime plus the verifiers' clock tolerance (10 hours 30 seconds: ID tokens live 10 hours), so every token it signed verifies until it expires. Then the JWKS leaves it out and the cron deletes the row. Each rotation writes `signing_key.rotated` naming the operator and both kids. Nothing else changes keys: the jwt plugin has no rotation interval and mints a key only when none is live (a fresh deployment). Code: `apps/accounts/src/keys.ts`.
- Retiring a key at once. A key that is no longer current (rotate first) has "Retire immediately", which asks for a reason on a confirmation page that says: "Everyone who was signed in while this key was current is signed out, you included, and their apps must ask them to sign in again." Posting it deletes the key, so the JWKS stops publishing it on the next request, counts the sessions alive at any time while the key was current, and writes `signing_key.retired` with the kid as target, the reason and that count; the answer reads "Retired <kid>. Signing out n sessions". The rest runs after the answer and from the cron, in steps of at most 50 rows that resume where they stopped (`signingKeyRetirement`, migration 0011; keys.ts `driveRetirements`), each run stopping once the invocation has made 500 D1 queries (ADR 0028): publish `com.admetos.accounts.signing_key.retired` in every workspace (specs/events.md), revoke every refresh token issued while the key was current (refresh tokens record whole seconds, so the seconds the key was created and rotated in count as its time), then end each of those sessions: revoke its refresh tokens, send its back-channel logout signed with the current key, and delete it. A step that runs twice repeats nothing: the announcement has a fixed id per workspace, and a logout is sent at most once. While it runs, and for a day after, `/operator/keys` shows "Retiring <kid>: n of m signed out" ("Retired" once done). For a key that may be stolen.
- Results. Every operator action (`/operator/keys`, `/operator/keys/retire`, `/operator/agents`) answers 303 to its page, which shows the result once (from a `__Host-operator_done` cookie, 60 seconds, cleared when shown), so reloading never repeats the action. A refused post (a missing field, an unknown agent) answers the page with the error and changes nothing.
- Trail. Each registration writes an `operator.app_registered` audit row (above) with the operator, the app, the client id and whether it was created or its secret rotated, never a secret.

## Every post
Same origin (`Origin` equals the issuer), a verified session with a name, membership and role in the org named in the path, and ids (member, invitation) that belong to that org. Operator posts: same origin, a session, the operator check, a verified address. Ending a session revokes it through Better Auth, which sends back-channel logout (`specs/tokens.md`).
