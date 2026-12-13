# Admetos Events

The event backbone. Every product publishes one envelope (CloudEvents 1.0 +
Admetos extensions, `@admetos/contracts` `EventEnvelope`); the bus stores it in
an append-only D1 log, fans it out to signed webhooks, and nudges realtime
channels. A Cloudflare Worker with D1 and Queues.

## Endpoints

All routes take `Authorization: Bearer <Admetos access token>` with audience
`urn:admetos:events` (`EVENTS_AUDIENCE` in `@admetos/contracts`); an app's own
token (`urn:admetos:app:<id>`) is refused. Apps get one from their refresh
token with `busToken` from `@admetos/sdk` (spec: `specs/tokens.md`, "Event bus
tokens"); Accounts issues it only to apps whose manifest requests an events or
realtime scope. The publishing/subscribing app is the token's `app` claim
(manifest id, shared by the app's web and native clients), and a token without
it is refused; the org is the token's `org.id`. Nothing reads or delivers
across orgs.

Accounts owns installations; the bus asks it, over a service binding, what an
app's installation in the org grants (`src/installations.ts`; spec:
`docs/specs/events.md`, "Installations"). Subscribing, enabling, redelivering
and the cursor read need a live installation whose grant covers the filter,
for every app including first-party ones; publishing with a machine token
needs a live installation that grants `events:publish`. Fan-out and every
delivery attempt ask again, so a removed app gets nothing more, queued or not,
and its subscriptions are turned off. The one exception is Accounts'
`installation.removed` about that app: it goes to the removed app once, to
each subscription the removed installation granted it, which is then deleted
(`removedGrant`, `removalOf` in `src/installations.ts`). When Accounts cannot
be asked, routes answer 503 and deliveries retry.

| Route | Scope | |
|---|---|---|
| `POST /v1/events` `{events: [1..100]}` | `events:publish` | Validate, enforce type/source ownership, the actor (spec: Actor; an app's machine token publishes `agent` only with the agent's token in `admetos-agent-token`, verified offline) and org (or an active consent via `consentid`), recompute hop, chain and correlation from the cause and refuse a hop over the limit or a cycle (`422`, ADR 0024), store idempotently on (org, id) and on (org, app, `idempotencykey`) with an outbox row in the same batch, number the subject's events, enqueue. An agent event about a record the app was just handed, naming no cause, is flagged (`unlinked`) and counted against the agent's unlinked budget (`429 unlinked_budget` past it; ADR 0024 amendment). Returns `{accepted: ids}` (and `deduplicated` for repeated keys, `unlinked` for flagged events). |
| `GET /v1/events?after=&type=&limit=` | `events:subscribe` | Cursor read of the org's log in arrival order, bounded by the app's grant. Returns `{events, next}`. |
| `GET /v1/activity?limit=` | `events:read` | The org's newest events (1 to 100, default 50), newest first, as summaries `{id, type, subject, source, time, actortype}`: never `data`, `dataref` or `actorid`. Returns `{activity}`. |
| `GET /v1/objects/:urn` | `events:read` | The org's newest card for a record `{urn, app, kind, card, eventId, time}`, 404 when unknown or deleted. |
| `GET /v1/links?urn=&direction=&limit=&after=` | `events:read` | The record's links `{urn, outgoing, incoming, next}`, each with the other record's card when known; keyset-paginated per direction. |
| `GET /v1/graph/nodes/:urn` | `events:read` | The Graph (ADR 0067): the node the record belongs to (records joined by `same_as`), its live cards, its 10 newest events as summaries and the open claims about it. |
| `GET /v1/graph/neighbours?urn=&depth=&limit=` | `events:read` | The nodes within `depth` (1 to 3) links, breadth first, at most `limit` (1 to 200) nodes, with the edges between them. |
| `GET /v1/graph/search?is=&app=&q=&limit=` | `events:read` | Live records by universal kind, app and title words, newest first, one per node. |
| `POST /v1/subscriptions` `{filter, endpoint}` | `events:subscribe` | https-only, SSRF-checked webhook; the filter must lie inside the installation's grant (403 names what was granted). The signing secret is returned once and stored AES-GCM sealed. |
| `GET /v1/subscriptions`, `DELETE /v1/subscriptions/:id` | `events:subscribe` | The calling app's subscriptions in its org: active, paused and turned off, with `status`, `disabledReason` (`uninstalled`, `not_granted`), `consecutiveFailures`, `pausedUntil` and `lag: {held, oldestHeldAt, inFlight}`. |
| `POST /v1/subscriptions/:id/enable` | `events:subscribe` | Turn on a subscription the bus turned off (the only way back on), or resume a paused one at once. |
| `PUT /v1/consumers/:name` `{filter, maxAttempts?, leaseSeconds?, start?}`, `GET /v1/consumers[/:name]`, `DELETE /v1/consumers/:name` | `events:subscribe` | Pull consumers: a named position in the org's log for the app, with its `lag`. |
| `POST /v1/consumers/:name/pull` `{max?, leaseSeconds?}`, `.../ack`, `.../nack`, `.../extend` `{ids}`, `GET .../dead-letters` | `events:subscribe` | Leased events, one per subject at a time in order; ack, nack with a delay, extend; dead-lettered after `maxAttempts`. |
| `POST /v1/consumers/:name/dead-letters/:id/redeliver`, `POST /v1/consumers/:name/redeliver` | `events:subscribe` | Put one dead letter back (with the earlier dead letters of its subject), or up to 100, oldest first. Pending again with fresh attempts, at its place in subject order; audited in `redelivery_audit`. Returns `202 {redelivered}`. |
| `GET /v1/failed-deliveries?subscription=&after=&limit=` | `events:subscribe` | The calling app's dead letters in its org: `{failures: [{id, subscriptionId, eventId, type, attempts, status, error, failedAt, redeliveredAt}], next}`. |
| `POST /v1/failed-deliveries/:id/redeliver`, `POST /v1/subscriptions/:id/redeliver` | `events:subscribe` | Enqueue a fresh delivery (five attempts) for one dead letter, or up to 100 of a subscription's. The subscription must be active. Joins the subscription's delivery queue; audited in `redelivery_audit`. Returns `202 {redelivered}`. |
| `POST /v1/consents` `{granteeOrgId, granteeApp, filter, expiresAt?}` | `org:admin` + owner/admin role | Let another org's app publish matching events into this org. |
| `GET /v1/consents`, `DELETE /v1/consents/:id` | `org:admin` + owner/admin role | List / revoke. |
| `POST /v1/realtime/token` `{channels}` | `realtime:subscribe` | Subscribe-only token for the caller's own org channels. |

Webhooks are `POST`ed with the envelope as the body and
`admetos-signature: t=..,v1=..` (verify with `verifyWebhook` from
`@admetos/sdk`). Delivery is at-least-once: 10s timeout, retried with
exponential backoff, 5 attempts. A delivery that fails for good (attempts
exhausted, or a failure retrying cannot fix) becomes a dead letter the app can
list and redeliver (`src/failures.ts`); a message that throws every time
reaches `admetos-events-dlq`, whose consumer records it the same way. After 10
dead letters in a row, or 24 hours of failure, the subscription is paused and
the bus publishes `com.admetos.events.subscription.paused` into the org; its
deliveries are held, a probe goes out when the pause lapses (1 minute, doubling
to 1 hour), and a delivered probe resumes it and releases the backlog in order
(`src/backpressure.ts`). Past 10 000 held or 7 days, held deliveries become
dead letters. A subscription has at most 10 deliveries in flight (var
`INFLIGHT_LIMITS`, JSON `{"<org id>": n}`, 1 to 100); the rest wait in the same
queue and go out oldest first as slots free up.
Every attempt is recorded in `deliveries`. Every attempt re-resolves the endpoint (DNS-over-HTTPS)
and refuses non-public addresses and redirects. A cron (every minute) re-drains
outbox rows whose queue send failed at publish. Realtime publishes a summary to
`org:<org>:events` and `org:<org>:app:<app>`; its failure never fails delivery.

## Shared graph

`src/graph.ts`. In the same batch as an event's insert, an event whose `subject`
is a URN of the publishing app updates `objects` (newest card per org and URN,
by event time, with tombstones for `.deleted`) and `links` (one row per org,
from, rel, to). Another app's URN, or `data` that fails `EventObjectData`,
indexes nothing and the event is still accepted. Rules: `docs/specs/events.md`,
"Shared graph".

## Bindings and secrets

- `DB` (D1, migrations in `migrations/`), `EVENTS_QUEUE` (producer and consumer of `admetos-events`, DLQ `admetos-events-dlq`, also consumed), var `ISSUER`.
- `ACCOUNTS` (required): service binding to the `admetos-accounts` Worker's `InstallationDirectory` entrypoint. Without it every installation check fails closed: subscribing, cursor reads and machine-token publishing answer 503, and deliveries retry.
- Secret `WEBHOOK_SECRET_KEY` (required): base64 of 32 random bytes. Without it, creating a subscription answers 503 and deliveries fail and retry. For `wrangler dev`, put it in `.dev.vars`.
- Secret `ABLY_API_KEY` (optional). Without it realtime publishing is a no-op and `/v1/realtime/token` answers 503.
- Var `HOP_LIMITS` (optional): one org's hop limit for derived events, JSON `{"<org id>": 4}` (default 8, 1 to 16; ADR 0024).
- Var `INFLIGHT_LIMITS` (optional): one org's cap on webhook deliveries in flight per subscription, JSON `{"<org id>": 20}` (default 10, 1 to 100; ADR 0024 amendment).
- `RATE_LIMITER` (Durable Object `RateLimitCounter`): the rate limit counters, one object per org. Unset, each isolate counts alone. Var `RATE_LIMITS` (optional) changes one org's caps, JSON `{"<org id>": {"publish": {"principal": 1200, "org": 3000}}}`. Publishing, subscription management and pull consumers are limited per app and per org; deliveries never are (`docs/specs/events.md`, "Rate limits"; ADR 0023).

## Local dev

```sh
pnpm --filter @admetos/events typecheck
pnpm --filter @admetos/events test          # offline: node:sqlite D1 adapter, local JWKS, fake queue/fetch/DNS, fixed key and clock
npx wrangler d1 migrations apply admetos-events --local
pnpm --filter @admetos/events dev
```
