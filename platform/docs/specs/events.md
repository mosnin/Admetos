# Event spec

Envelope: CloudEvents 1.0 JSON, validated by `EventEnvelope` in `@admetos/contracts`.

| attribute | rule |
|---|---|
| id | time-sortable (`eventId()`), unique per org; publish is idempotent on it |
| source | `adm://<app>` or `adm://<app>/<instance>` |
| type | `com.admetos.<app>.<entity>.<verb>` and `<app>` must equal the publisher |
| time | RFC 3339 |
| subject | the resource id the event is about; for a record a manifest declares in `objects`, its URN `urn:admetos:<app>:<kind>:<id>` (`specs/shared-model.md`) |
| data | JSON object, at most 64 KiB; larger goes to R2 and travels as `dataref` |
| orgid | the org the event belongs to; must equal the publisher token's org unless `consentid` names an active grant |
| actortype, actorid | who caused it: user, agent or system; must be the publisher token's acting principal (see Actor) |
| traceparent | W3C trace context; the SDK's `createEvent` and `objectEvent` set it from the current trace unless given, and the bus sets it to the publish request's span (its `traceparent` header continued) when the envelope arrives without one |
| causationid | id of the event that caused this one |
| hopcount | derived hops since the origin event, 0 or absent at the origin; the bus recomputes it from the cause and refuses one over the org's hop limit (see Hops, cycles and idempotency) |
| correlationid | id of the origin event of the causal chain; the bus sets it from the cause |
| originchain | the chain's ancestors, oldest first, `<actortype>:<actorid>#<fingerprint>` per hop, space separated, at most 16; the bus sets it from the cause |
| idempotencykey | 1 to 200 printable ASCII characters; one stored event per (org, publishing app, key) |
| subjectseq | set by the bus: the event's position among its subject's events in the org, from 1; a publisher's value is replaced |

## Bus API (`events.admetos.org`)
- `POST /v1/events` `{events: [...]}` (scope `events:publish`) → `{accepted: [ids]}`, plus `deduplicated: {<id>: <first id>}` when an idempotency key repeats and `unlinked: {<id>: <suspected cause id>}` for unlinked follow-ups; `422 {error, code, index}` with `code` `hop_limit` or `cycle`, or `429 {error, code: "unlinked_budget", index, retryAfter}`, refuses the whole request (see Hops, cycles and idempotency, and Unlinked follow-ups). An app's machine token may add the header `admetos-agent-token` (`AGENT_TOKEN_HEADER`) to publish as an agent (see Actor).
- `GET /v1/events?after=&type=&limit=` (scope `events:subscribe`) cursor read, own org only, bounded by the app's grant (see Installations): `type` must lie inside it, and without `type` only granted types are returned
- `GET /v1/activity?limit=` (scope `events:read`) the token's org's newest events, newest first, `limit` 1 to 100 (default 50): `{activity: [{id, type, subject, source, time, actortype, traceId}]}` (`ActivityItem`); `traceId` is the trace id of the envelope's `traceparent` (null without one), the trace every webhook delivery of the event continues (ADR 0029). Cut out in SQL, so `data`, `dataref` and `actorid` never leave the store on this route; `subject` is null when the event has none.
- `GET /v1/objects/<urn>` (scope `events:read`) the workspace's newest card for a record: `{urn, app, kind, card, eventId, time}`; 404 when unknown or deleted. See Shared graph.
- `GET /v1/links?urn=&direction=&limit=&after=` (scope `events:read`) a record's links: `{urn, outgoing, incoming, next: {outgoing, incoming}}`. See Shared graph.
- `POST|GET|DELETE /v1/subscriptions` webhook subscriptions (https only, SSRF-guarded, filter inside the app's grant); secret returned once. `POST {filter, endpoint, quiet?}`, where `quiet` `{after_seconds, match?}` declares a quiet watch (see Quiet watches). `GET` lists active, paused and turned-off ones, each with `status` (`active`, `paused`, `disabled`), `disabledReason`, `consecutiveFailures`, `pausedUntil` and `lag: {held, oldestHeldAt, inFlight}`.
- `POST /v1/subscriptions/<id>/enable` (scope `events:subscribe`) turns on a subscription the bus turned off, the only way back on, and resumes a paused one at once. See Failed deliveries.
- `PUT|GET|DELETE /v1/consumers/<name>`, `GET /v1/consumers`, `POST /v1/consumers/<name>/pull|ack|nack|extend`, `GET /v1/consumers/<name>/dead-letters?after=&limit=` (scope `events:subscribe`) pull consumers. See Pull consumers.
- `POST /v1/consumers/<name>/dead-letters/<id>/redeliver`, `POST /v1/consumers/<name>/redeliver` (scope `events:subscribe`) put a consumer's dead letters back, one (with its subject's earlier ones) or up to 100; `202 {redelivered: [ids]}`. See Pull consumers.
- `GET /v1/failed-deliveries?subscription=&after=&limit=` (scope `events:subscribe`) the dead letters of the calling app's subscriptions in the token's org: `{failures: [{id, subscriptionId, eventId, type, attempts, status, error, failedAt, redeliveredAt}], next}`.
- `POST /v1/failed-deliveries/<id>/redeliver`, `POST /v1/subscriptions/<id>/redeliver` (scope `events:subscribe`) enqueue a fresh delivery, one dead letter or up to 100 of a subscription's not yet redelivered; `202 {redelivered: [ids]}`.
- `POST|GET /v1/consents`, `DELETE /v1/consents/<id>` (scope `org:admin`, and the token's `org.role` owner or admin) the token's workspace grants another workspace's app the right to publish into it: `POST {granteeOrgId, granteeApp, filter, expiresAt?}` → `201` with the grant (`cns_…`), which that app names as `consentid`; `GET` lists them, revoked ones included; `DELETE` revokes one (`204`, 404 when unknown or already revoked).
- `POST /v1/realtime/token` (scope `realtime:subscribe`) subscribe-only token for own-org channels

## Rate limits

Decision and reasons: ADR 0023. Per app in an org (every client and machine token of that app) and per org across its apps, as token buckets refilled each minute, in a Durable Object per org.

| class | routes | per app | per org |
|---|---|---|---|
| `publish` | `POST /v1/events` | 600 / min | 1200 / min |
| `manage` | every `/v1/subscriptions` and `/v1/failed-deliveries` route, creating, listing and deleting consumers, and redelivering a consumer's dead letters | 60 / min | 120 / min |
| `consume` | `GET /v1/consumers/<name>`, `pull`, `ack`, `nack`, `extend`, `dead-letters` | 1200 / min | 3000 / min |

A refusal is `429` with `Retry-After` and `{error: "rate limited", retryAfter}`, logged as `events.rate_limited` with the trace id. Only verified callers are counted (a bad token is 401 first). Deliveries and their retries are never counted. `RATE_LIMITS` (a var, JSON) changes one org's caps: `{"<org id>": {"publish": {"principal": 1200, "org": 3000}}}`. When the limiter cannot answer, the request goes on, logged as `events.ratelimit_unavailable` (fails open).

## Tokens
Every route takes a bus token: audience `urn:admetos:events` (`EVENTS_AUDIENCE`), never an app's audience, obtained from the app's refresh token (`specs/tokens.md`, "Event bus tokens"; SDK `busToken`) or, for an app's backend with no user, a machine token from an installation (`specs/tokens.md`, "Machine tokens"; SDK `appToken` with `resource: EVENTS_AUDIENCE`). The bus knows the publishing or subscribing app by the token's `app` claim (manifest id), which an app's web and native clients share; a token without `app` is refused with 401.

## Installations
Accounts owns installations (ADR 0010): a workspace admin installs an app, granting the machine scopes its manifest declares and the event types its manifest `events.subscribes`. The bus does not keep a copy. It asks Accounts, over a service binding to Accounts' `InstallationDirectory` entrypoint (RPC, no URL, so nothing on the internet can call it), for the app's `InstallationGrant` in the org: `{scopes, subscribes}`, or null when it is not installed. `subscribes` is the filters granted at install that the manifest still declares, so a manifest that narrows takes effect at once and one that widens needs the workspace to install again. Installations from before grants were recorded grant what the manifest declares now.

Why ask rather than be told: a pushed copy can miss a removal (a failed call, a deploy ordering) and keep delivering to an app that was removed, which fails open. A question asked at the moment of use cannot drift, and when Accounts cannot answer the bus fails closed.

The bus asks:
- **Delivery:** at fan-out, before anything is enqueued, and again on every delivery attempt, so a delivery already queued when the app is removed is dropped, not sent. Answers are kept for one queue batch at most.
- **Subscribing, enabling and redelivering:** every token, people's included. The filter must lie inside the grant (`filterCovers` in `@admetos/contracts`), first-party apps included; otherwise 403 naming the filter and what was granted.

A filter (`TypeFilter`) is an exact type, a prefix ending in `.*` (`com.admetos.operate.*`, `com.admetos.operate.task.*`, `com.admetos.*`), or an app wildcard: `com.admetos.*.<entity>.<verb>` or `com.admetos.*.<entity>.*`, one entity's events from every app, such as every product's `claim.graded`. A type always has five segments, so the `*` stands for exactly one app, including apps registered after the subscription. An app wildcard is covered only by `com.admetos.*` or a wildcard at least as wide; no one app's prefix covers it, and it covers an app's prefix only for its own entity (`com.admetos.*.claim.*` covers `com.admetos.operate.claim.*`). A granted wildcard delivers every app's events of that entity in the workspace, so granting one is a decision about apps not yet installed.
- **Cursor read** (`GET /v1/events`): every token, bounded by the same grant.
- **Publishing with a machine token** (client credentials, `org.role` `app`): the installation must be live and grant `events:publish`. A person's or an agent's token publishes as before; installations govern what an app's backend may do on its own.

When the app is not installed, the call is refused with 403 (`<app> is not installed in this workspace`) and every active subscription it holds in the org is turned off with `disabledReason: "uninstalled"`; when a subscription's filter is no longer granted, that subscription is turned off with `not_granted`. Neither comes back by itself: after reinstalling, the app enables each one. When Accounts cannot be asked, routes answer 503 and deliveries retry. A removed app's machine tokens still verify until they expire (5 minutes), but every bus route that acts on the installation refuses them at once. Activity, objects and links (`events:read`) are read paths for any workspace member and do not ask.

Delivery stops for a removed app on the next check. Turning its subscriptions off is recorded the first time the bus meets one of them afterwards: the next event that would match, or the app's next call.

**The app's own removal is the one exception.** Accounts removes the installation first and then publishes `installation.removed`, so the app's tokens and subscriptions stop for everything else at the moment of removal. The bus then delivers that one event to the app it removed, once, so the app can end access on its side: to each of the app's webhook subscriptions in that workspace whose filter the removed installation granted and that was on at the removal, or was turned off since only because the app was gone. To know what was granted, the bus asks Accounts about that installation id alone (`removedGrant` on the `InstallationDirectory` binding); Accounts answers only while that very installation is the app's in that workspace and is still removed. Only an event Accounts published, of type `installation.removed`, in the workspace its `data.org` names, whose subject is the installation `data.installationId` and whose `data.appId` is the app, takes this path: no other type, and no other workspace's removal, ever reaches a removed app. It is one attempt plus the normal retries (five in all, with backoff), outside the subscription's pause and in-flight cap. When it ends, delivered or not, the subscription is deleted with its sealed secret and anything waiting for it; it is not dead-lettered, since nobody is left to redeliver it. A redelivered fan-out or delivery finds the subscription gone and sends nothing. The app's other subscriptions are turned off as above. An app installed again before the delivery goes out gets nothing on this path, and its subscriptions stay. Pull consumers do not get it: pulling needs a live installation.

## Platform publishers
Accounts, billing, research, connections, the card vault and Drive are platform services, not installed apps (`PLATFORM_PUBLISHERS` in `@admetos/contracts`). Each publishes its own namespace in every workspace without an installation: Accounts answers the bus's installation question for them with `{scopes: ["events:publish"], subscribes: []}`, which lets them publish and nothing else. Billing, the card vault (`specs/cards.md`) and Drive (`specs/drive.md`) must be registered as first-party apps with ids `billing`, `cards` and `drive` (a manifest that is not first party cannot take the id); each gets its bus token by client credentials on its web client (`specs/tokens.md`, "Machine tokens"), and without an installation that token can be only `events:publish` at the bus. Accounts signs its own bus token per workspace (auth.ts `platformBusToken`, server-only, 2 minutes): `sub`, `client_id` and `app` `accounts`, the workspace with role `app`, scope `events:publish`. Both publish as `actortype: system` with `actorid` their own id, like any machine token.

### Accounts events
Accounts publishes when someone or something gains a different footing in a workspace or loses access to it, so every product can end or narrow it on its side as well, at once, instead of when its tokens expire. The contract is `ACCOUNTS_EVENT_TYPES` and `ACCOUNTS_EVENT_DATA` (one payload schema per type) in `@admetos/contracts`. Every payload about a workspace's people, apps or agents names it in `data.org` (`signing_key.retired` is about the issuer, and carries the kid alone; its workspace is the envelope's `orgid`); payloads are ids and roles only, never names or addresses. Who did it is `data.by` (a user id, or an operator's).

| Type | Subject | `data` | When |
|---|---|---|---|
| `com.admetos.accounts.member.removed` | the person, `urn:admetos:accounts:person:<userId>` | `org, memberId, userId, role, reason (removed or left), by, membershipVersion` | A member was removed, or left. By then Accounts has revoked their refresh tokens and consents in the workspace, ended their sessions there (back-channel logout to each app) and refuses the gateway's exchange for them. |
| `com.admetos.accounts.member.role_changed` | the person | `org, memberId, userId, role, previousRole, by, membershipVersion` | An owner or admin changed a member's role. |
| `com.admetos.accounts.organization.deleted` | the workspace, `urn:admetos:accounts:organization:<orgId>` | `org, by` | An owner deleted the workspace, or its only member deleted their account (after their `person.erased`; the workspace goes once its events are sent). |
| `com.admetos.accounts.installation.removed` | `urn:admetos:accounts:installation:<id>` | `org, appId, installationId, by` | An owner or admin removed an app. |
| `com.admetos.accounts.agent.revoked` | `urn:admetos:accounts:agent:<agentId>` | `org, agentId, by` | An operator revoked an agent principal (ADR 0011). Govern publishes its own agent events. |
| `com.admetos.accounts.person.erased` | the person | `org, userId, by` (the person), `membershipVersion` | The person deleted their account (ADR 0020). Published in every workspace they were in, right after `member.removed` with reason `left` there. Erase what you hold about `userId` in that workspace. The id is never reused. |
| `com.admetos.accounts.signing_key.retired` | `urn:admetos:accounts:signing_key:<kid>` | `kid` | An operator retired a signing key at once because it may be stolen (ADR 0028). Published in every workspace, after the key has left the JWKS. Refuse the kid now: `forgetRetiredKey(event, verifier)` from `@admetos/sdk/auth` (verifiers built without an injected key set are reached without naming them). Without it, the SDK refetches the JWKS within 2 minutes. |

Subscribing: a product declares the filter in its manifest (`events.subscribes`, for example `com.admetos.accounts.member.*`), the workspace grants it at install, and the product subscribes through `POST /v1/subscriptions` like any other type. A product should treat `member.removed` as the end of that person's access to the workspace: end their sessions, drop cached memberships and stop delivering to them.

Events about a membership can arrive in any order, more than once, and after a sign-in with a token minted before them. Each carries `membershipVersion`: Accounts' counter for that person in that workspace, which grows with every add, invitation accepted, role change, removal and erasure, and is never reset when the membership ends. Person tokens carry the same number as `org.membershipVersion`. Keep the newest version applied per (workspace, person) in a row that outlives the membership, and apply an event or a token's role only when `membershipChangeApplies(mark, version)` from `@admetos/contracts` is true. Events from before this field carry none; once a stamped change was applied, an unstamped one is older and is ignored.

A product should treat `person.erased` as a request to erase: delete or anonymise its copy of the person (profile, membership, anything keyed on `userId`) in the workspace named in `data.org`, keeping only what it must keep by law, by id. The person's other workspaces get their own `person.erased`. Events in one workspace from one request are sent in the order they were written.

Delivery to every app of a deleted workspace is not possible: the grant is gone when the event fans out. The event stays in the log and in the workspace's activity. The app that `installation.removed` removed does get that event, once ("Installations").

Accounts writes each event to its outbox (`eventOutbox`, migration 0008) in the request that made the change, sends it after the response, and a cron every five minutes sends what is left with backoff. The event id is the outbox id, so a resend is a duplicate the bus ignores.

## Actor
A publisher cannot name someone else as the actor. The bus compares the envelope with the publishing access token (`specs/tokens.md`, ADR 0003):

| token | allowed actor |
|---|---|
| carries `act` (an agent acting, RFC 8693) | `actortype: agent`, `actorid` = the outermost `act.sub` (the most recent actor). Not `user`, not `system`: the agent that acted is the actor, and `sub` stays the accountable principal in the token. |
| no `act`, `sub` is `usr_…` | `actortype: user`, `actorid` = `sub` |
| no `act`, `sub` is `agt_…` | `actortype: agent`, `actorid` = `sub` |
| no `act` | `actortype: system`, `actorid` = the token's `app`: the publishing app itself, never another app |
| machine token (client credentials: `org.role` is `app`, `sub` is the client id, no `act`) | `actortype: system`, `actorid` = the token's `app`. Its `sub` is neither `usr_…` nor `agt_…`, so it is never a user or agent actor on its own. |
| machine token with an agent token attached (header `admetos-agent-token`) | `actortype: agent`, `actorid` = the attached token's agent id, and `system` as above. Never `user`. |

Anything else is refused with 403, and the whole batch is refused. Under a consent grant the same rule applies to the publisher's token.

### An agent's action, reported by the app's backend
When an agent acts in a product with its agent token (`specs/tokens.md`, "Agent tokens"), the product's backend can say on the bus that the agent did it, with the agent's own token as the proof (ADR 0019). It publishes with its machine token and attaches the agent token it received, unchanged, in the `admetos-agent-token` request header. The token is never part of the envelope: it is read for the request and is not stored in the log, delivered to subscribers or shown in activity.

The bus verifies the attached token offline against the issuer's JWKS, as an app would (`verifyAgentToken`): signature, `iss`, `typ: at+jwt`, the agent shape (`sub` = `agent:<agent id>`, read with `agentIdFromSubject`; `org.role` `agent`), a lifetime of at most 5 minutes, and expiry with 30 seconds of clock skew. Its one audience must be the publishing app's own (`urn:admetos:app:<the machine token's app>`): an agent token for another app, or for the bus or the gateway, is refused. Its org must be the machine token's org, and every agent event in the request must be in that org (no agent events under a consent grant) with `actorid` equal to the token's agent id. Events in the same request may still be `system`.

| refusal | status |
|---|---|
| the header with a person's or delegated token, which already names its actor | 400 |
| the header and no event with `actortype: agent` | 400 |
| the token does not verify (signature, issuer, `typ`, audience, expired, too long-lived, not an agent token) | 401 `invalid agent token: …` |
| the token is for another workspace than the machine token | 403 |
| an agent event from a machine token without the header, with another agent's id, or in another org | 403, naming the event |
| the bus cannot verify agent tokens | 503 |

Nothing is downgraded: a request that fails any check stores nothing. One agent per request; a product reporting several agents publishes once per agent. Publish while the token is valid (5 minutes); work that runs later publishes as `system` and names the agent in `data`, as before. The proof is that the agent presented this token to this app in that window, which is what an app can prove; it does not prove which action inside that window the agent took.

## Publish durability
The event row and an outbox row commit in one D1 batch, so an accepted event always has its fan-out on record. The publishing request leases its rows, sends them to the queue and marks them sent. If the queue send fails, publish still answers 200 (the event is durable) and a cron (every minute) leases and re-sends outbox rows whose lease (60 s) has lapsed. A duplicate publish inserts no outbox row and enqueues nothing. The one remaining duplicate is a crash between the queue send and marking the row sent; consumers dedupe on `id`. `events` and `deliveries` stay append-only; only `outbox` rows are updated, and the same cron deletes rows sent more than seven days ago. A publish writes an outbox row only for an event it newly stored, so republishing an old event after its row was pruned still enqueues nothing.

## Hops, cycles and idempotency
Decision and reasons: ADR 0024. An event with a `causationid` is derived. When the bus holds the cause (in the org's log, in the publisher's org for a consented event, or earlier in the same request), it sets `hopcount` to at least the cause's + 1, `originchain` to the cause's chain plus the cause, and `correlationid` to the cause's (or the cause's id). A publisher's values can raise the hop, never lower it. A cause the bus does not hold makes the event at least one hop, and the chain is checked as sent. An origin event is stored as sent.

The bus then refuses the request with `422 {error, code, index}`, storing nothing, when an event's hop is over the org's limit (`hop_limit`; 8 by default, 1 to 16 per org through the `HOP_LIMITS` var, JSON `{"<org id>": n}`) or when its own step, the hash of (actor type, actor id, subject, type), is already in its chain (`cycle`: that actor already did this to this record earlier in the chain). Logged as `events.chain_refused`. `deriveEvent` in `@admetos/sdk/safety` stamps the attributes and refuses the same events before they are sent.

An `idempotencykey` stores one event per (org, publishing app, key). A repeat, in a later request or the same one, is answered 200 with the first event's id in `accepted` and `deduplicated: {<new id>: <first id>}`, and is neither stored nor fanned out. A key is the publisher's; `deriveEvent` derives one from the trigger and the reaction, so reacting twice to a redelivered trigger stores one event.

Dropping `causationid` altogether starts a new chain; reaction budgets, the loop breaker and the publish rate limits bound that, not the hop limit, and the bus flags and budgets what it can see of it (Unlinked follow-ups).

## Unlinked follow-ups
Decision and reasons: ADR 0024, amendment. When the bus hands an app an event about a record (a pull lease, or a webhook the endpoint accepted with 2xx), it keeps a receipt: the newest per (org, app, `subject`, actor of the event). An event the app publishes is an unlinked follow-up when its actor is an agent, it names no `causationid`, it has a `subject`, and the app holds a receipt for that subject from another actor within the last 2 minutes. It is stored exactly as sent (its hop, chain and correlation are not touched), with the receipt's event id kept beside it as `suspected_cause`, and the answer carries `unlinked: {<id>: <suspected cause id>}`. Logged as `events.unlinked_followup`.

Each one counts against the agent's unlinked budget: 30 an hour per agent and 300 per org, on the rate limiter. Past it the bus refuses the request with `429 {error, code: "unlinked_budget", index, retryAfter}` and `Retry-After`, storing nothing (`events.unlinked_refused`). When the limiter cannot answer, the event goes on (fails open). Events without such a receipt are never flagged or counted, so a first event is never refused for being one; naming the cause, as `deriveEvent` does, removes the flag. A repeat of a stored event is not counted again. Not seen: an agent following its own events, events read through the cursor read, and reactions that move to another record.

## Per-subject order
The bus numbers each subject's events in an org from 1 at publish and stores the number as `subjectseq` in the envelope; a publisher's value is replaced. Events without a subject have none. Pull consumers hand a subject's events out in that order, one at a time. Webhooks can arrive out of order (retries, parallel deliveries); a receiver that needs order puts them through `SubjectSequencer` (`@admetos/sdk/safety`), which holds an event ahead of a gap until the gap fills or a timeout passes and drops one it has already released.

## Pull consumers
For workers that ask for work instead of receiving webhooks. `PUT /v1/consumers/<name>` `{filter, maxAttempts? (1 to 20, default 5), leaseSeconds? (5 to 3600, default 60), start? ("now" or "beginning")}` creates a named, durable position in the org's log for the calling app (201; the same body again answers 200, another filter 409; at most 20 per app per org). The filter must lie inside the installation's grant, which every pull checks again.

`POST .../pull` `{max? (1 to 100), leaseSeconds?}` → `{events: [{id, attempt, event}], full, lag}`. Each event is leased; `id` is the handle (`<seq>.<lease>`). At most one event per subject is out at a time, and a subject's events come in log order. `POST .../ack` `{ids}` → `{acked, stale}` finishes them and moves the consumer's floor; `nack` `{ids, delaySeconds?}` gives the lease back and holds the event (and its subject) until the delay passes; `extend` `{ids, leaseSeconds?}` keeps a lease longer. A handle that is acknowledged or whose lease went to another pull is `stale`. An event not acknowledged before its lease lapses is handed out again; once it has had `maxAttempts`, the next pull dead-letters it (`GET .../dead-letters`) and its subject flows on. A consumer holds at most 1000 events out (leased, or nacked and waiting out the delay; a lapsed lease is not out); past that `pull` answers `full: true` and nothing.

`GET .../dead-letters?after=&limit=` → `{failures: [{id, eventId, type, subject, attempts, error, failedAt, redeliveredAt}], next}`, oldest first, `limit` 1 to 100. `POST .../dead-letters/<id>/redeliver` puts that dead letter back together with the earlier dead letters of its subject; `POST .../redeliver` puts back up to 100, oldest event first. Both answer `202 {redelivered: [ids]}` with what this request put back, need the installation to still grant the consumer's filter (403 otherwise), are counted in the `manage` class, and write a row to the append-only `redelivery_audit` (org, app, consumer, the token's subject, the acting agent, the ids, the trace id). A dead letter put back is pending again with fresh attempts and rejoins its subject at its place in log order: the subject's later events not yet handed out wait for it. Asking again for one already put back changes nothing; acknowledging it removes the dead letter; running out of attempts again makes it a dead letter again, and it can be put back again.

`lag`, on every read: `{pending, capped, inFlight, delayed, oldestPendingAgeMs, deadLettered}`. `pending` counts matching events after the floor not yet acknowledged, up to 10 000 (`capped` past that), plus dead letters put back; `deadLettered` counts the dead letters not put back.

## Delivery
Webhook `POST` of the envelope with `admetos-signature: t=<unix>,v1=<hex HMAC-SHA256(secret, t + "." + body)>`. Receivers verify (`verifyWebhook`), refuse signatures older than 5 minutes, and dedupe on `id`. The `POST` carries a `traceparent` header, a child span of the envelope's `traceparent`; a receiver continues it (new span, same trace id) on its own calls back to Admetos, so one trace id follows the event from publisher to subscriber and back. Retries back off up to 5 attempts, then dead-letter (see Failed deliveries).

Every attempt re-checks the endpoint: https, no credentials, public name, then every A and AAAA address of the hostname (DNS-over-HTTPS, `cloudflare-dns.com/dns-query` JSON API). Any private, loopback, link-local, CGNAT, unique-local, multicast, documentation, NAT64/6to4/Teredo-embedded or metadata address refuses the attempt, recorded as a failed delivery with `refused: …`, not retried. A failed or empty lookup is recorded and retried. Redirects are not followed: a 3xx is recorded as `refused` and not retried; receivers register the final URL. The lookup and fetch's own resolution can still differ; Workers' fetch does not reach private networks, which is the second line.

## Failed deliveries
A delivery fails for good when its fifth attempt fails, or at once when retrying cannot help (a 4xx other than 408 and 429, a redirect, a refused endpoint). The consumer then records a dead letter, one per (subscription, event), with the attempts, last HTTP status and error. A message that throws on every attempt lands in `admetos-events-dlq`, and that queue's consumer records it the same way. `deliveries` stays the append-only log of attempts; dead letters are a work list: a redelivery request marks one, a later success deletes it, a later failure updates it.

The subscribing app lists its dead letters (`GET /v1/failed-deliveries`), only its own and only in the token's org, and asks for any of them again. A redelivery is a new delivery with the full five attempts, and only for an active subscription that is still granted (409 while it is off). It joins the subscription's delivery queue (below) like any delivery, and writes a row to the append-only `redelivery_audit`.

A subscription has at most 10 deliveries in flight (sent and not yet delivered, dead-lettered or dropped; a delivery waiting out a retry counts), 1 to 100 per org through the `INFLIGHT_LIMITS` var (JSON `{"<org id>": n}`; malformed is logged and the default holds). Every delivery is admitted to the subscription's queue (`held_deliveries`) and sent while the subscription is flowing and under its cap, oldest first; past the cap it waits. A delivery that ends sends the next one; the cron also releases waiting deliveries every minute, at most 100 per subscription. A delivery in flight for an hour is taken as lost and goes back to waiting in its place, to be sent again. `lag.held` counts waiting deliveries, `lag.inFlight` the ones in flight.

A subscription that keeps failing is paused, not turned off (ADR 0024): 10 dead letters in a row, or 24 hours since the first failed attempt with no success since. A success resets both. One conditional update decides, so the bus pauses it and announces it once: it publishes `com.admetos.events.subscription.paused` into the org (source `adm://events`, actor `system`/`events`, subject the subscription id, `data` `{subscriptionId, app, reason: "failing", consecutiveFailures, failingSince, probeAt}`, never the endpoint). The notice goes through the outbox like any event, so it fans out, shows in activity and reaches realtime.

While paused, deliveries for the subscription wait in its queue, not attempted; one in flight when the pause begins goes back to waiting in its place. When the pause lapses (1 minute the first time, doubling to at most 1 hour), the cron sends the oldest held delivery as a probe, one attempt. A delivered probe resumes the subscription, announces `com.admetos.events.subscription.resumed` (`data` `{subscriptionId, app, held}`) and releases the backlog oldest first, within the in-flight cap. A failed probe pauses it again for longer; the held delivery stays first. A subscription with nothing held when its pause lapses simply resumes. Past 10 000 held deliveries, a new one becomes a dead letter at once (`shed: ...`, 0 attempts), and so does one held longer than seven days; the app can redeliver them. `POST /v1/subscriptions/<id>/enable` resumes a paused subscription at once. A redelivery for a paused subscription joins its backlog.

Uninstalling the app, or losing the grant for a subscription's filter, still turns the subscription off (see Installations): nothing is owed there, and held deliveries for it are dropped. A turned-off subscription receives nothing until the app calls `POST /v1/subscriptions/<id>/enable`, which checks the installation and grant as creating one does and resets the counters. A subscription the app deleted cannot be enabled.

## Quiet watches
A subscription may declare `quiet: {after_seconds, match}` (`QuietWatch` in `@admetos/contracts`, ADR 0039), in `POST /v1/subscriptions` and in its manifest entry. `after_seconds` is 60 to 2 592 000 (thirty days). `match` narrows what counts as activity: `subject` and `correlationid`, each optional and exact; empty, any event the subscription's filter matches counts. When a window passes with no such event, the bus publishes `com.admetos.events.subscription.quiet` into the org: source `adm://events`, actor `system`/`events`, subject the subscription id, `data` `QuietNotice` `{subscriptionId, app, window: {from, to, afterSeconds}, match}`. It carries nothing from any event, and never the endpoint. The notice goes through the outbox like `subscription.paused`, so it reaches whichever subscriptions receive that type, under their grants; a manifest that declares a watch must also subscribe to the notice (`manifestProblems`).

Each watching subscription has one timer, a Durable Object (`QuietTimer`, binding `QUIET_TIMERS`) named for the org and subscription, holding the latest match and one alarm at the end of its window. Creating the subscription arms it from its creation, enabling a turned-off one arms it from then, and fan-out arms it for every event that reaches the subscription and fits `match`, with the time the bus stored the event. The timer keeps the latest time it has seen, so fan-out that runs twice or late arms nothing new. The alarm publishes once per window, with an id derived from the subscription and the window's start (`quietNoticeId`), so an alarm that fires again or retries publishes nothing new; then it waits for the next match. A notice never counts as activity, so a watch on `com.admetos.events.*` stays quiet. A subscription deleted, turned off or without a watch when the alarm fires ends its timer. Paused subscriptions keep their watch: events still reach them, held. Without the binding, creating or enabling a watching subscription answers 503.

## Webhook secrets at rest
The signing secret is returned once at creation and stored sealed: `v1:` + base64(12-byte IV ‖ AES-256-GCM ciphertext), additional data `<orgid>/<subscription id>` so a ciphertext cannot be moved to another row. The key is the Worker secret `WEBHOOK_SECRET_KEY` (base64, 32 bytes). Only the delivery consumer unseals. Values without the `v1:` prefix are legacy plaintext and still work. Without the key the bus fails closed: subscription creation answers 503 and deliveries (plaintext rows included) retry and dead-letter rather than send.

## Shared graph
The bus keeps the workspace's graph of records (`specs/shared-model.md`), derived from the log in the same batch that stores each event, so it never shows an event the log lacks.

- **Indexed:** an event whose `subject` is an object URN in the publisher's own namespace (`urn:admetos:<publishing app>:…`). An app describes its own records only: a card or link about another app's URN is not indexed, and the event is still accepted. `data` must pass `EventObjectData`; when it does not, nothing is indexed and the event is still accepted.
- **Cards:** one per (org, URN), from `data.object`. A write lands only when its event `time` is at least as new as the row's (an equal time goes to the later arrival). Arrival order does not matter.
- **Links:** one per (org, from URN, rel, to URN), from `data.links`, with the publisher's `is`/`title` hint, event id and time; a newer statement replaces the hint. Links accumulate; an event that omits a link does not remove it.
- **Deletes:** a type ending `.deleted` with a URN subject drops the card, leaving a tombstone, and drops the record's outgoing links. Incoming links stay: they are other products' statements. An event older than the delete that arrives later writes nothing; a newer one brings the record back.
- **Reads:** scoped exactly like `/v1/activity`: `events:read`, the token's org only. Every link carries the other record's current card (`object`) when the graph has one. `/v1/links` takes `direction` `both` (default), `outgoing` or `incoming` and `limit` 1 to 200 (default 50) per direction; `next.<direction>` is a cursor for `after`, which needs that one direction. Outgoing is ordered by (rel, to), incoming by (from, rel).
- **Visibility:** a card is readable by anyone in the workspace with `events:read`, as activity is. Put in a card only what every member may see.

## Naming
Verbs are past tense facts: `created`, `updated`, `completed`, `deleted`, `failed`. Entities are singular nouns. Example: `com.admetos.operate.task.completed`.
