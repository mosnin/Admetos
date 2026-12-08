# Account messaging

Why: ADR 0037. Types: `@admetos/contracts` `messaging.ts`. Service: `apps/messaging` (`messaging.admetos.org`). Provider: Photon 2.0 (`src/photon.ts`); the fake is `fakeMessagingProvider` in `@admetos/conformance`.

## Who calls what

| caller | token | routes |
|---|---|---|
| Accounts' Messaging page | `urn:admetos:messaging`, `app` accounts, scope `messaging:manage`, the person in one workspace | `/v1/manage/*` |
| Accounts' outbox | same audience, scope `messaging:lifecycle` | `POST /v1/lifecycle` |
| an installed product | its machine token at `urn:admetos:messaging`, `messaging:read` and or `messaging:send` | `POST /v1/messages`, `GET /v1/inbox`, `POST /v1/inbox/ack` |
| an agent through the gateway | messaging's app audience | `POST /mcp`: `inbox`, `send` (federated as `messaging_inbox`, `messaging_send`) |
| the provider | Standard Webhooks signature | `POST /v1/inbound` |

Agent tokens are refused on the REST routes: agents send through the gateway, where policy runs. A person's own token at the gateway lists no tools.

## Manage

| route | body | answer |
|---|---|---|
| `GET /v1/manage/state` | | `{channels, handles: HandleView[], quietHours, defaultOrg, routes: [{org, destination, approvals}], grants: [{org, sender}]}` |
| `POST /v1/manage/handles` | `{channel, address?}` (Telegram may omit it) | 201 `{handle}` with `verify: {code, to, expiresAt}` |
| `POST /v1/manage/handles/:id/confirm` | `{code}` | `{handle}` verified; first verified handle is primary |
| `PATCH /v1/manage/handles/:id` | `{primary?: true, approvals?: boolean}` | `{handle}` |
| `DELETE /v1/manage/handles/:id` | | 204; the line is released |
| `PUT` or `DELETE /v1/manage/quiet-hours` | `{start "HH:MM", end, timeZone}` | 204 |
| `PUT` or `DELETE /v1/manage/route` | `{destination: {kind: agent or app, id}, approvals}` | 204, for the token's workspace |
| `PUT /v1/manage/default` | | 204; the token's workspace, which must have a route |
| `PUT` or `DELETE /v1/manage/grants/:sender` | sender `agent:<id>` or `app:<id>` | 204 |

Refusal codes: `invalid_address`, `already_linked`, `too_many_handles`, `channel_unavailable`, `not_ready`, `code_expired`, `too_many_attempts`, `wrong_code`, `handle_taken`, `not_verified`, `invalid_time_zone`, `not_routed`, `not_found`, `provider_unavailable`.

## Send and read

`POST /v1/messages` `{person, text (1..1600), idempotencyKey, replyTo?}` answers `{message: {id, status, reason?, sendAfter?}}`: `sent` or `deferred` (202), `refused` with `not_permitted`, `no_handle`, `opted_out` or `rate_limited`, or `failed` with `provider_unavailable`. The same key returns the same result. `GET /v1/inbox?limit=` returns unread `[{id, person, channel, senderProof, text, receivedAt}]`; `POST /v1/inbox/ack {ids}` marks them read. The MCP `inbox` tool marks what it returns as read.

## Inbound order

1. Only `human` senders; a delivery id is handled once.
2. A verification code from the address being linked: answer with the second code.
3. Anything else from an address that is not a verified handle: ignored.
4. STOP, START, HELP.
5. `YES` or `NO` with a nonce: an approval answer for a prompt sent to this handle.
6. Email: nothing more. Otherwise route it (ADR 0037 decision 6).

## Events

| type | subject | data |
|---|---|---|
| `com.admetos.messaging.message.received` | `urn:admetos:messaging:message:msg_…` | `{org, person, message, channel, destination}` |
| `com.admetos.messaging.message.sent` | same | `{org, person, message, sender, status, channel?, reason?}` |
| `com.admetos.messaging.approval.answered` | `urn:admetos:govern:call_approval:apr_…` | `{org, person, decision, channel, handleVerifiedAt}` |

Read: Govern's `com.admetos.govern.call_approval.*` through the pull consumer `messaging-approvals`, for workspaces where someone asked for approval requests.

## Provider port

`MessagingProvider`: `channels()`, `prepare({channel, address?, key}) -> {to, line?}`, `release({channel, line})`, `send({channel, to, text, key, conversation?, line?, replyTo?}) -> {providerMessageId, conversation?}`, `receive({headers, body, now}) -> InboundMessage[] | null` (null: not from the provider). `checkMessagingProvider` in the conformance kit checks that an adapter reads a signed delivery, keeps its id across a retry, and refuses unsigned, forged, altered and stale ones.
