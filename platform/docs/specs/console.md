# Console spec

The signed-in pages of Accounts (`apps/accounts`): the account and the orgs it belongs to. Roles are the platform's `owner | admin | member` (ADR 0002). Rules: `apps/accounts/src/members.ts`.

## Pages
- `/`: name, email, each org with your role, "Create organization" (name and handle; the handle is the token's `org.slug` and does not change), your unexpired sessions. Any session but the current one can be ended; the current one signs out.
- `/orgs/<slug>`: the org's members and installed apps, to everyone in it, and Leave for everyone but the last owner. Owners and admins also see pending invitations, the invite form, app removal and the name (rename). Anyone else gets 403, whether or not the org exists.
- `/orgs/<slug>/activity`: the org's newest 50 events, newest first, live. Same membership check as `/orgs/<slug>` (403 whether or not the org exists; signed out goes to `/login` and back). Linked from `/orgs/<slug>`. Details below.
- `/invite/<id>`: join. Requires a signed-in user whose verified email is the invited address; signed out goes to `/login`, unverified to `/verify`, both returning here. A used invitation opens the org; an expired or withdrawn one says so.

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

## Every post
Same origin (`Origin` equals the issuer), a verified session, membership and role in the org named in the path, and ids (member, invitation) that belong to that org. Ending a session revokes it through Better Auth, which sends back-channel logout (`specs/tokens.md`).
