# Console spec

The signed-in pages of Accounts (`apps/accounts`): the account and the orgs it belongs to. Roles are the platform's `owner | admin | member` (ADR 0002). Rules: `apps/accounts/src/members.ts`.

## Pages
- `/`: name (the heading), email; Workspaces: each org with your role ("Personal" for your own), your personal workspace first, then "Create a workspace" (name and handle; the handle is the token's `org.slug` and does not change); Password: "Set password" or "Change password" (`specs/sign-in.md`); Two-step verification: On or Off, with Turn on or Turn off; your unexpired sessions, named by browser and system ("Chrome on Mac", the full user agent as the row's title). Any session but the current one can be ended; the current one signs out.
- `/two-step/setup`, `/two-step/confirm`: the key and setup link, then the backup codes, shown once (`specs/sign-in.md`, "Two-step verification").
- `/orgs/<slug>`: the org's members, installed apps and agents, to everyone in it, and Leave for everyone but the last owner. Owners and admins also see pending invitations, the invite form (not in a personal workspace), app removal and the name (rename). Anyone else gets 403, whether or not the org exists. Agents are the ones Govern has bound to the org (`agentPrincipal`, ADR 0011), by name, revoked ones marked; the section is left out until there is one. The list is read-only: agents are added, suspended and deleted in Govern.
- `/orgs/<slug>/activity`: the org's newest 50 events, newest first, live. Same membership check as `/orgs/<slug>` (403 whether or not the org exists; signed out goes to `/login` and back). Linked from `/orgs/<slug>`. Details below.
- `/operator/apps`: register or update an app from its manifest. Operators only (below).
- `/invite/<id>`: join. Requires a signed-in user whose verified email is the invited address; signed out goes to `/login` (where the code verifies the address), unverified to `/verify`, both returning here. A used invitation opens the org; an expired or withdrawn one says so.

## Personal workspace
"Workspace" is the product word for an org (ADR 0015); code, claims and tables keep `org`. Every account has a personal workspace, made with the account (ADR 0014): an org named "<Name>'s workspace" ("Personal workspace" until the name is given; migration 0006 renamed those made as "<Name>'s space"), a generated handle (`p-` and 12 characters), the person as its only owner, and `metadata` `{"personal":true}`. It is an ordinary org everywhere else: tokens, apps installed in it, activity. It has no other members: its page has no invite form, and the organization plugin refuses invitations and new members for it. Other workspaces are created beside it from `/` or `/select-org`. Wherever Accounts lists workspaces (`/`, `/select-org`, `/device`, `/install`) the personal one comes first and is marked "Personal".

## Roles
- Only owners and admins invite, change roles, remove members, withdraw invitations, remove apps and rename.
- Nobody invites or assigns a role above their own; only an owner changes or removes an owner.
- The last owner can be neither demoted, removed nor leave.
- Removing or leaving revokes the person's refresh tokens for the org and deletes their consents there, so app access ends at the next refresh at the latest (access tokens are not revocable and last 15 minutes). The plugin's JSON leave and remove do the same.
- Deleting an org is disabled (`/organization/delete` answers 404) until a delete that also removes installations, consents and refresh tokens exists.

## Invitations
Organization plugin invitations, 48 hours, `inv_` ids. Mail goes through the `Mailer` port (`specs/sign-in.md`, "Email delivery"); if sending fails the invitation is withdrawn and the page says so. Inviting the same address again resends. At most 20 invitations per sender per hour.

## Activity
What a row shows is the event's summary and nothing else: time, the publishing app (its installed name, else the id from `source`), the type without `com.admetos.<app>.` (e.g. `task.completed`), the subject, and who acted as a kind: Person, Agent or App (`actortype` user, agent, system). Never `data`, `dataref` or `actorid`.

- Reading. Accounts signs its own bus token per request (`activity.ts`, auth.ts `consoleBusToken`, a server-only endpoint with no HTTP route): audience `urn:admetos:events`, `sub`, `client_id` and `app` all `accounts`, `org` the viewer's org with role `app`, scope `events:read realtime:subscribe`, 60 seconds. It never reaches the browser. With it Accounts calls `GET /v1/activity?limit=50` (`specs/events.md`) and keeps only the summary fields of each item, whatever the bus sends. That token cannot read payloads (`GET /v1/events` needs `events:subscribe`), publish or subscribe webhooks.
- Live. With realtime on, the same token asks `POST /v1/realtime/token` for `org:<orgId>:events` alone, and a browser feed adapter (`RealtimeBrowserFeed` in `@admetos/sdk/realtime`; Ably's SSE endpoint today) turns the subscribe token into one URL, put on the list as `data-live`. The page's one script (`/assets/activity.js`, served by Accounts; CSP `script-src 'self'`, `connect-src 'self'` plus that URL's origin) opens it with `EventSource`; no vendor SDK. Every message is a nudge: 250 ms later the script refetches `/orgs/<slug>/activity/feed` (the rows as HTML, membership checked again) and prepends the rows it has not shown, keeping 50. It also refetches when the stream opens. Nothing animates.
- Fallback. When realtime is not configured (`REALTIME_FEED` unset in Accounts), the bus will not mint a token, or the stream closes (an expired token included), the script refetches every 15 seconds instead. A 401 or 403 from the feed stops it; a redirect (signed out) or a network error is retried on the next nudge or poll. When the bus cannot be read (or `EVENTS_URL` is unset) the page still renders and says "Activity is unavailable right now", and the feed answers 503.

## Operators
Operators are the user ids in `OPERATOR_USER_IDS`, the same list the provider allows to manage OAuth clients. `/operator/apps` is how an app gets registered in production (`specs/app-manifest.md`, "Registering an app"). Code: `apps/accounts/src/operator.ts`, routes in `app.ts`.

- Who. Signed out goes to `/login` and back. Anyone signed in who is not an operator gets exactly what an unknown path gets (404), on every method, so the page is not revealed. An operator with an unverified address goes to `/verify`.
- Fetch or paste. "Origin" fetches `<origin>/.well-known/admetos-app.json`; "Paste a manifest" takes the JSON as is. The fetch is guarded like a webhook delivery (`@admetos/sdk/ssrf`): https on the default port, no credentials, a public name or public IP literal, every A and AAAA address public, no redirects (a 3xx is refused, not followed), at most 64 KB, 5 seconds.
- Review. The manifest is checked as `admetos-conformance` checks it offline (`checkManifest`: the schema and `manifestProblems`, which include reserved ids); every problem is listed and nothing is registered. A valid one shows id, first party, homepage, redirect URIs, native redirect URIs, back-channel logout, scopes, agent scopes, MCP URL, published types and subscriptions, then Register, or Update when the id exists, with "Rotate secret".
- Confirm. `POST /operator/apps` checks the manifest again and calls `registerAppFromManifest` with the operator's session. A new app's page shows its client id and secret (and the native client id when declared) once; the secret is stored hashed and never logged. Updating keeps the client id and secret; with "Rotate secret" the web client gets a new one, shown once, and the old one stops working at once.
- Trail. Accounts has no audit table; each registration logs one line, `{"event":"operator.app_registered","operator","app","client","created","rotated"}`, never a secret.

## Every post
Same origin (`Origin` equals the issuer), a verified session with a name, membership and role in the org named in the path, and ids (member, invitation) that belong to that org. Operator posts: same origin, a session, the operator check, a verified address. Ending a session revokes it through Better Auth, which sends back-channel logout (`specs/tokens.md`).
