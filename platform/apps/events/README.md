# Admetos Events

The event backbone. Every product publishes one envelope (CloudEvents 1.0 +
Admetos extensions, `@admetos/contracts` `EventEnvelope`); the bus stores it in
an append-only D1 log, fans it out to signed webhooks, and nudges realtime
channels. A Cloudflare Worker with D1 and Queues.

## Endpoints

All routes take `Authorization: Bearer <Admetos access token>` (audience
`events`). The publishing/subscribing app is the token's `client_id`; the org
is the token's `org.id`. Nothing reads or delivers across orgs.

| Route | Scope | |
|---|---|---|
| `POST /v1/events` `{events: [1..100]}` | `events:publish` | Validate, enforce type/source ownership and org (or an active consent via `consentid`), store idempotently on (org, id), enqueue. Returns `{accepted: ids}`. |
| `GET /v1/events?after=&type=&limit=` | `events:subscribe` | Cursor read of the org's log in arrival order. Returns `{events, next}`. |
| `POST /v1/subscriptions` `{filter, endpoint}` | `events:subscribe` | https-only, SSRF-checked webhook. The signing secret is returned once. |
| `GET /v1/subscriptions`, `DELETE /v1/subscriptions/:id` | `events:subscribe` | The calling app's subscriptions in its org. |
| `POST /v1/consents` `{granteeOrgId, granteeApp, filter, expiresAt?}` | `org:admin` + owner/admin role | Let another org's app publish matching events into this org. |
| `GET /v1/consents`, `DELETE /v1/consents/:id` | `org:admin` + owner/admin role | List / revoke. |
| `POST /v1/realtime/token` `{channels}` | `realtime:subscribe` | Subscribe-only token for the caller's own org channels. |

Webhooks are `POST`ed with the envelope as the body and
`admetos-signature: t=..,v1=..` (verify with `verifyWebhook` from
`@admetos/sdk`). Delivery is at-least-once: 10s timeout, retried with
exponential backoff, 5 attempts, then `admetos-events-dlq`. Every attempt is
recorded in `deliveries`. Realtime publishes a summary to
`org:<org>:events` and `org:<org>:app:<app>`; its failure never fails delivery.

## Bindings and secrets

- `DB` (D1, migrations in `migrations/`), `EVENTS_QUEUE` (producer and consumer of `admetos-events`, DLQ `admetos-events-dlq`), var `ISSUER`.
- Secret `ABLY_API_KEY` (optional). Without it realtime publishing is a no-op and `/v1/realtime/token` answers 503.

## Local dev

```sh
pnpm --filter @admetos/events typecheck
pnpm --filter @admetos/events test          # offline: node:sqlite D1 adapter, local JWKS, fake queue/fetch
npx wrangler d1 migrations apply admetos-events --local
pnpm --filter @admetos/events dev
```
