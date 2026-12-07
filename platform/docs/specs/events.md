# Event spec

Envelope: CloudEvents 1.0 JSON, validated by `EventEnvelope` in `@admetos/contracts`.

| attribute | rule |
|---|---|
| id | time-sortable (`eventId()`), unique per org; publish is idempotent on it |
| source | `adm://<app>` or `adm://<app>/<instance>` |
| type | `com.admetos.<app>.<entity>.<verb>` and `<app>` must equal the publisher |
| time | RFC 3339 |
| subject | the resource id the event is about |
| data | JSON object, at most 64 KiB; larger goes to R2 and travels as `dataref` |
| orgid | the org the event belongs to; must equal the publisher token's org unless `consentid` names an active grant |
| actortype, actorid | who caused it: user, agent or system |
| traceparent | W3C trace context |
| causationid | id of the event that caused this one |

## Bus API (`events.admetos.com`)
- `POST /v1/events` `{events: [...]}` (scope `events:publish`) → `{accepted: [ids]}`
- `GET /v1/events?after=&type=&limit=` (scope `events:subscribe`) cursor read, own org only
- `POST|GET|DELETE /v1/subscriptions` webhook subscriptions (https only, SSRF-guarded); secret returned once
- `POST /v1/realtime/token` (scope `realtime:subscribe`) subscribe-only token for own-org channels

## Delivery
Webhook `POST` of the envelope with `admetos-signature: t=<unix>,v1=<hex HMAC-SHA256(secret, t + "." + body)>`. Receivers verify (`verifyWebhook`), refuse signatures older than 5 minutes, and dedupe on `id`. Retries back off up to 5 attempts, then dead-letter.

## Naming
Verbs are past tense facts: `created`, `updated`, `completed`, `deleted`, `failed`. Entities are singular nouns. Example: `com.admetos.operate.task.completed`.
