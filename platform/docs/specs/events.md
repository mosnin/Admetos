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
| traceparent | W3C trace context |
| causationid | id of the event that caused this one |

## Bus API (`events.admetos.org`)
- `POST /v1/events` `{events: [...]}` (scope `events:publish`) → `{accepted: [ids]}`
- `GET /v1/events?after=&type=&limit=` (scope `events:subscribe`) cursor read, own org only
- `GET /v1/activity?limit=` (scope `events:read`) the token's org's newest events, newest first, `limit` 1 to 100 (default 50): `{activity: [{id, type, subject, source, time, actortype}]}` (`ActivityItem`). Cut out in SQL, so `data`, `dataref` and `actorid` never leave the store on this route; `subject` is null when the event has none.
- `GET /v1/objects/<urn>` (scope `events:read`) the workspace's newest card for a record: `{urn, app, kind, card, eventId, time}`; 404 when unknown or deleted. See Shared graph.
- `GET /v1/links?urn=&direction=&limit=&after=` (scope `events:read`) a record's links: `{urn, outgoing, incoming, next: {outgoing, incoming}}`. See Shared graph.
- `POST|GET|DELETE /v1/subscriptions` webhook subscriptions (https only, SSRF-guarded); secret returned once
- `POST /v1/realtime/token` (scope `realtime:subscribe`) subscribe-only token for own-org channels

## Tokens
Every route takes a bus token: audience `urn:admetos:events` (`EVENTS_AUDIENCE`), never an app's audience, obtained from the app's refresh token (`specs/tokens.md`, "Event bus tokens"; SDK `busToken`) or, for an app's backend with no user, a machine token from an installation (`specs/tokens.md`, "Machine tokens"; SDK `appToken` with `resource: EVENTS_AUDIENCE`). The bus knows the publishing or subscribing app by the token's `app` claim (manifest id), which an app's web and native clients share; a token without `app` is refused with 401.

## Actor
A publisher cannot name someone else as the actor. The bus compares the envelope with the publishing access token (`specs/tokens.md`, ADR 0003):

| token | allowed actor |
|---|---|
| carries `act` (an agent acting, RFC 8693) | `actortype: agent`, `actorid` = the outermost `act.sub` (the most recent actor). Not `user`, not `system`: the agent that acted is the actor, and `sub` stays the accountable principal in the token. |
| no `act`, `sub` is `usr_…` | `actortype: user`, `actorid` = `sub` |
| no `act`, `sub` is `agt_…` | `actortype: agent`, `actorid` = `sub` |
| no `act` | `actortype: system`, `actorid` = the token's `app`: the publishing app itself, never another app |
| machine token (client credentials: `org.role` is `app`, `sub` is the client id, no `act`) | only `actortype: system`, `actorid` = the token's `app`. Its `sub` is neither `usr_…` nor `agt_…`, so it is never a user or agent actor. |

Anything else is refused with 403, and the whole batch is refused. Under a consent grant the same rule applies to the publisher's token.

## Publish durability
The event row and an outbox row commit in one D1 batch, so an accepted event always has its fan-out on record. The publishing request leases its rows, sends them to the queue and marks them sent. If the queue send fails, publish still answers 200 (the event is durable) and a cron (every minute) leases and re-sends outbox rows whose lease (60 s) has lapsed. A duplicate publish inserts no outbox row and enqueues nothing. The one remaining duplicate is a crash between the queue send and marking the row sent; consumers dedupe on `id`. `events` and `deliveries` stay append-only; only `outbox` rows are updated, and the same cron deletes rows sent more than seven days ago. A publish writes an outbox row only for an event it newly stored, so republishing an old event after its row was pruned still enqueues nothing.

## Delivery
Webhook `POST` of the envelope with `admetos-signature: t=<unix>,v1=<hex HMAC-SHA256(secret, t + "." + body)>`. Receivers verify (`verifyWebhook`), refuse signatures older than 5 minutes, and dedupe on `id`. Retries back off up to 5 attempts, then dead-letter.

Every attempt re-checks the endpoint: https, no credentials, public name, then every A and AAAA address of the hostname (DNS-over-HTTPS, `cloudflare-dns.com/dns-query` JSON API). Any private, loopback, link-local, CGNAT, unique-local, multicast, documentation, NAT64/6to4/Teredo-embedded or metadata address refuses the attempt, recorded as a failed delivery with `refused: …`, not retried. A failed or empty lookup is recorded and retried. Redirects are not followed: a 3xx is recorded as `refused` and not retried; receivers register the final URL. The lookup and fetch's own resolution can still differ; Workers' fetch does not reach private networks, which is the second line.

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
