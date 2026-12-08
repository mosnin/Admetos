# 0046 Developer platform webhooks reach products as bus events

Status: accepted (2026-12-08). Companion to ADR 0045. Builds on ADR 0013 (the event bus and subscriptions), 0035 (connections service, outbox), 0020 (lifecycle) and 0021 (traces).

## Context

A product that reacts to software shipping needs to know when a deploy is ready, a push lands, a workflow run ends or an alert fires. Symbolic's ShipTruth verifies a release the moment Vercel says it is live. Today each product would register its own GitHub webhook, its own Vercel integration and its own Cloudflare destination, hold the signing secrets, and parse three payload formats. Those payloads are full of personal data (commit messages, author names and emails, pull request titles).

ADR 0045 already gives the connections service a GitHub App, a Vercel integration and a Cloudflare connection per account. The platforms can send their webhooks to that service once. The bus (ADR 0013) can then carry what products need to every subscriber in the org, and only that.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **The connections service receives the webhooks**: `POST /v1/webhooks/github` and `/v1/webhooks/vercel` (one per platform registration), and `POST /v1/webhooks/cloudflare/<connection>` (one per connection, since a Cloudflare destination is set up in each account). Bodies are capped at 5 MB. An unconfigured platform answers 404 and a bad signature 401. Nothing is read before the signature holds. | One verified entry per platform, in the service that already holds the connection. |
| 2 | **Verification, per the platforms' docs.** GitHub: `X-Hub-Signature-256`, `sha256=` HMAC-SHA256 of the raw body with the App's webhook secret. Vercel: `x-vercel-signature`, hex HMAC-SHA1 of the raw body with the integration's client secret. Cloudflare: the destination's secret, sent as is in `cf-webhook-auth`. Each connection's secret is derived (`HMAC-SHA256(CLOUDFLARE_WEBHOOK_KEY, "cloudflare-webhook/<id>")`) so none is stored, and it is shown only to the org's admins in Accounts. The account in the alert must be the connection's account. Every comparison runs in constant time. | Each platform's own mechanism, no shared secret across tenants, and nothing new to store. |
| 3 | **Ten event types, ids only**, `com.admetos.connections.<noun>.<verb>` (the bus pattern allows three segments, hence `vercel_deployment.ready`): `github.push`, `github_pull_request.changed`, `github_workflow_run.completed`, `vercel_deployment.created`, `.ready`, `.error`, `.canceled`, `.promoted`, `cloudflare_alert.fired`, `.resolved`. The data is a strict schema per type in the contracts (`DEVELOPER_EVENT_DATA`): repository id and full name, refs, commit shas, pull request number and action, run id and conclusion, deployment and project ids, target and host, Cloudflare account id, alert type and correlation id, the platform's delivery id, and `connection` (the connection's URN). Never a commit message, a title, a body, an author, a login, an email or a name. | Payload-free events (ADR 0013): a product that wants more reads it through the connection, under its grant and Govern's policy. |
| 4 | **Subjects are platform records as Admetos URNs**: `urn:admetos:connections:<toolkit>_<kind>:<id>` (`github_repository`, `vercel_deployment`, `cloudflare_alert`). | Subscribers and the shared graph name the record without knowing the platform's URL scheme. |
| 5 | **Routing.** A GitHub delivery finds its connection by installation (`github:<installation id>`), a Vercel delivery by team or user (`external_scope`), and a Cloudflare delivery by the connection in its URL. One delivery can reach several orgs (a Vercel team connected in two workspaces), and each gets its own event. | Exactly the connections that installed the platform. |
| 6 | **Only org-owned, active connections publish.** A person's own connection publishes nothing. | The bus has no audience narrower than the org; a person's repositories are not their workspace's business. |
| 7 | **Exactly once.** `provider_deliveries (provider, delivery_id)` records each delivery (GitHub's `X-GitHub-Delivery`, Vercel's event id, the SHA-256 of a Cloudflare body). Each event's id is deterministic: `evt_` plus 26 hex characters of `sha256(provider, delivery, connection)`. Both are written in one batch with `ON CONFLICT DO NOTHING`. A redelivery or a concurrent duplicate is acknowledged and publishes nothing. The service's existing outbox sends to the bus with its retries. Deliveries are kept 30 days, pruned by the service's cron. | Platforms redeliver; the bus also deduplicates on event id, so a duplicate is harmless end to end. |
| 8 | **Uninstalling at the platform ends the connection.** GitHub's `installation` `deleted` and Vercel's `integration-configuration.removed` revoke the matching connections and publish `connection.disconnected` with reason `provider_uninstalled`. | The account's view stays true when someone removes access on the platform's side. |
| 9 | **Vercel's `deployment.ready` is the "live" signal**; `deployment.succeeded` is ignored. A deployment with no target is a `preview`. | One event per fact; `ready` is when the URL serves. |
| 10 | **The manifest publishes all ten types** with descriptions, and the conformance kit's `checkDeveloperEvent(type, data)` checks the schema, the forbidden keys (message, author, email, name, title, body, login, token, secret and the like) and the connection URN. The service's tests run it on what it actually wrote. | A product's tests can hold its producer or its consumer to the same rule. |
| 11 | **First consumer: Symbolic.** It subscribes to `vercel_deployment.ready` and `.error` through its existing Admetos inbound route. `ready` records the deployment as the project's deploy target and environment. For a production deployment, it also queues one ShipTruth verification run keyed by the deployment (`admetos:vercel:<deployment>:verify`), so a redelivery or a second `ready` for the same deployment queues nothing new. `error` marks the target failed. | ShipTruth verifies the shipped product (Symbolic's loop step 7); this is the trigger it lacked. |

## Invariants, as tests

`apps/connections/test/devplatforms.test.ts`, `packages/conformance/test/developer-events.test.ts`, and Symbolic's `admetos` tests:

- A signed GitHub push publishes once: ids, refs and the connection, passing `checkDeveloperEvent`. Its redelivery publishes nothing.
- A bad signature is 401 and publishes nothing. A person-owned connection publishes nothing.
- An `installation` `deleted` revokes the connection and says why.
- A Vercel `deployment.ready` for a team reaches the org with that team connected.
- A Cloudflare alert needs its connection's derived secret and the same account.
- Every event type's data schema refuses free text and people.
- Symbolic queues one verification per production deployment however often its `ready` is delivered, and records a failed target for `error`.

## Security boundary

- Webhook secrets and the Cloudflare derivation key live only in the connections service. Accounts shows a Cloudflare connection's address and secret to that org's admins, fetched on demand and never stored.
- What crosses the bus is ids, refs and hosts. A subscriber needs a grant on the connection and Govern's policy to read anything more.
- Routing never crosses orgs. An event is written for each connection's own org, with that connection's URN, and the bus delivers by org (ADR 0013).

## Solo account

A person on their own account connects GitHub for themselves. Their pushes stay private, because a person's connection publishes nothing. To have products react, they connect it for their personal workspace instead (they are its owner), which is the same two clicks. Nothing else is set up: the App and the integration send to the service already.

## How products adopt it

1. Declare the types in the manifest's `events.subscribes`, and subscribe as in ADR 0013.
2. Validate each `data` with the contracts' `developerEventData(type, data)` (or `checkDeveloperEvent` in tests), and deduplicate on the envelope id.
3. Use `data.connection` to act back through the gateway or `@admetos/sdk/connections` when more is needed.

## Migration

New types only; nothing existing changes. The owner points the platforms' webhooks at the service (ADR 0045 owner steps). Until then nothing is received, and Symbolic's intake simply sees no events.

## Rejected

- **Each product registers its own webhooks.** N secrets per platform, N parsers, personal data in every product, and no single place where an uninstall ends access.
- **Forward the platform's payload on the bus.** Simple, but commit messages and author emails would reach every subscriber in the org, against ADR 0013's payload-free rule.
- **A delivery queue separate from the outbox.** The outbox already gives at-least-once delivery with retries. A deterministic id makes it exactly once in effect.
- **One Cloudflare secret for every account.** Any account that knew it could post alerts as any other. A derived secret per connection costs nothing to store.
- **Publishing a person's own connection to their org.** It leaks a person's private activity to their workspace.

## Consequences

- GitHub has no PR merged event, only `closed` with `merged: true`; the service reports it as action `merged`.
- Cloudflare sends no delivery id, and the payload has no field that names one notification: `alert_correlation_id` groups related alerts (a start and its end share it), so keying on it would drop the end. A delivery is therefore the SHA-256 of its body, which includes `ts` (when the notification was generated, in seconds). A redelivery of one notification is one delivery; two distinct notifications collide only if every field, `ts` included, is the same.
- Vercel's integration events need the scopes noted in ADR 0045's owner steps. Missing scopes surface as no events, not errors.
