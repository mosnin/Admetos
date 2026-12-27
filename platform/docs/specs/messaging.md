# Account messaging

Why: ADR 0037, ADR 0063, ADR 0066, ADR 0070. Types: `@admetos/contracts` `messaging.ts`. Service: `apps/messaging` (`messaging.admetos.org`). Providers: Photon 2.0 (`src/photon.ts`: iMessage, WhatsApp, Telegram, SMS, email), Slack (`src/slack.ts`, app manifest `slack-app-manifest.yaml`), Bird (`src/bird.ts`: SMS, WhatsApp); the fake is `fakeMessagingProvider` in `@admetos/conformance`.

## Who calls what

| caller | token | routes |
|---|---|---|
| Accounts' Messaging page | `urn:admetos:messaging`, `app` accounts, scope `messaging:manage`, the person in one workspace | `/v1/manage/*` |
| Accounts' outbox | same audience, scope `messaging:lifecycle` | `POST /v1/lifecycle` |
| an installed product | its machine token at `urn:admetos:messaging`, `messaging:read` and or `messaging:send` | `POST /v1/messages`, `GET /v1/inbox`, `POST /v1/inbox/ack` |
| the agent layer, for its residents (ADR 0071, ADR 0076) | its machine token at `urn:admetos:messaging`, `app` agents, scope `messaging:send` | `/v1/questions`, and a resident's home conversation: `PUT /v1/agents/:agent`, `GET /v1/agents/:agent/inbox`, `POST /v1/agents/:agent/inbox/ack`, `POST /v1/agents/:agent/messages` |
| an agent through the gateway | messaging's app audience | [`POST /mcp`](mcp-products.md#messaging) offers `messaging_peek` for a read, `messaging_inbox` to consume and `messaging_send` for an external action |
| a provider | its own signature (below) | `POST /v1/inbound/<provider>`; `POST /v1/inbound` is the first provider's |
| a Slack workspace admin, sent back by Slack | the install's state | `GET /v1/installs/slack/callback` |

Agent tokens are refused on the REST routes: agents send through the gateway, where policy runs. A person's own token at the gateway lists no tools.

[Gateway permissions](mcp-permissions.md) can allow only `messaging_peek`. Both peek and inbox require `messaging:read`, so a scope alone cannot distinguish them. Consuming or sending requires an operation key, fresh delegation and the product's command claim. The service enforces consent, deferral and agent ownership on the actual operation.

Rate limits (ADR 0062): a token that fails verification (the REST routes and `/mcp`) and a delivery to `/v1/inbound` whose signature fails count against the caller's address, 60 a minute; past that a failure is answered 429 instead of 401 (`/mcp` as JSON-RPC -32029), and a valid token or signed delivery is never refused for its address. Every request to the install callback counts, 30 a minute per address, because it carries no credential until its state is read. A limiter that cannot answer refuses with 503. Counters live in the `RATE_LIMITER` Durable Object (`RateLimitCounter`, `wrangler.toml`); without the binding each isolate counts alone. `GET /v1/faces/*` is not counted: it answers one of a fixed set of pictures (one per palette colour, rendered once per isolate), immutable and cacheable, and Slack fetches it from a few addresses for every workspace.

## Manage

| route | body | answer |
|---|---|---|
| `GET /v1/manage/state` | | `{channels, handles: HandleView[], quietHours, defaultOrg, routes: [{org, destination, approvals}], grants: [{org, sender}]}` |
| `POST /v1/manage/handles` | `{channel, address?}` (Telegram and Slack omit it: the first message says who it is) | 201 `{handle}` with `verify: {code, to, expiresAt}` |
| `POST /v1/manage/handles/:id/confirm` | `{code}` | `{handle}` verified; first verified handle is primary |
| `PATCH /v1/manage/handles/:id` | `{primary?: true, approvals?: boolean}` | `{handle}` |
| `DELETE /v1/manage/handles/:id` | | 204; the line is released |
| `PUT` or `DELETE /v1/manage/quiet-hours` | `{start "HH:MM", end, timeZone}` | 204 |
| `PUT` or `DELETE /v1/manage/route` | `{destination: {kind: agent or app, id}, approvals}` | 204, for the token's workspace |
| `PUT /v1/manage/default` | | 204; the token's workspace, which must have a route |
| `PUT` or `DELETE /v1/manage/grants/:sender` | sender `agent:<id>` or `app:<id>` | 204 |
| `GET /v1/manage/installs` | | `{providers, installs: [{provider, id, name, installedAt}]}` for the token's workspace; never a credential |
| `POST /v1/manage/installs/:provider` | owner or admin | 201 `{url}`: send them there to add the app (Slack OAuth v2, eleven bot scopes) |
| `DELETE /v1/manage/installs/:provider/:id` | owner or admin | 204; the token is revoked at the provider |

The install callback sends the admin to `<accounts>/messaging?slack=<outcome>`: `installed`, `taken` (that Slack workspace belongs to another Admetos workspace), `expired` (the state is unknown, used or older than ten minutes), `cancelled`, `failed`, `unsupported` (Enterprise Grid org-wide).

Refusal codes: `invalid_address`, `already_linked`, `too_many_handles`, `channel_unavailable`, `not_ready`, `code_expired`, `too_many_attempts`, `wrong_code`, `handle_taken`, `not_verified`, `invalid_time_zone`, `not_routed`, `not_found`, `provider_unavailable`.

## Send and read

`POST /v1/messages` `{person, text (1..1600), idempotencyKey, replyTo?}` answers `{message: {id, status, reason?, sendAfter?}}`: `sent` or `deferred` (202), `refused` with `not_permitted`, `no_handle`, `opted_out` or `rate_limited`, or `failed` with `provider_unavailable`. The same key returns the same result. `GET /v1/inbox?limit=` returns unread `[{id, person, channel, senderProof, text, receivedAt}]`; `POST /v1/inbox/ack {ids}` marks them read. The MCP `inbox` tool marks what it returns as read.

The text an agent or resident sends is scrubbed before it reaches a provider (ADR 0075): the org's installed channel secrets and the service's own keys (as they are, base64 and URL-encoded) and every credential shape become `[redacted]`, and the message still goes out. The count, never the value, is logged and set as `admetos.scrubbed` on the span. A message a person types is never scrubbed.

## A resident's home conversation

ADR 0076. A person messages a resident on a handle they connected and the resident answers there. Messages reach it the way any message reaches an agent (inbound order step 6: `@Name`, the thread owner or the person's route) and are published as `message.received`, ids only.

| route | body | answer |
|---|---|---|
| `PUT /v1/agents/:agent` | `{name}` | 204; the agent is known by that name in the token's org, so `@Name` reaches it; 409 `name_taken` when another agent in the org already has the name (any case) |
| `GET /v1/agents/:agent/inbox?limit=&name=` | | unread messages for `agent:<agent>` in the token's org, oldest first; `name` introduces it first |
| `POST /v1/agents/:agent/inbox/ack` | `{ids}` | 204 |
| `POST /v1/agents/:agent/messages` | `HomeReplyRequest`: `{agent, name, person, text (1..1600), idempotencyKey, replyTo?, untrusted}`; `agent` must match the path | the same `{message}` as `POST /v1/messages`, sent as `agent:<agent>` with consent, limits, quiet hours (a reply inside the conversation window is not held) and scrubbing (ADR 0075) |

Only the agent layer's machine token is accepted; an agent's own token, another product's and a token without `messaging:send` are refused.

These routes and `/v1/questions` serve only an agent the agents app hosts (`src/hosted.ts`): the shared graph (`GET /v1/links`, `events:read`) holds a `same_as` link from the agents app's resident card to `urn:admetos:govern:agent:<agent>`, and the card is not `stopped`. Any other agent is 404 `not_found`; when Messaging cannot read the graph (no bus token or `EVENTS_URL`, or the read fails) they answer 503 `unavailable`.

A home reply goes only into a direct conversation with the person it answers. When the message it answers came in a shared conversation (a channel thread, a group), the reply goes to a direct conversation with that person instead (the provider's `isDirect`; the person's last direct conversation on that handle, or a new one the provider opens), whatever the caller asked. When the turn was `untrusted: false`, one pointer without content ("Answered you in a direct message.") goes into the shared conversation; when it was untrusted, nothing does. The reply's `home` column (migration `0007`) records which it was, so a retried delivery decides the same way.

`@Name` is deterministic: two agents never take the same name through these routes, and names already noted from tokens resolve to the smaller agent id.

## Inbound order

1. Only `human` senders; a delivery id is handled once.
2. A verification code from the address being linked: answer with the second code.
3. Anything else from an address that is not a verified handle: ignored.
4. STOP, START, HELP.
5. `YES` or `NO` with a nonce: an approval answer for a prompt sent to this handle. A Slack button is the same reply.
6. Email: nothing more. Otherwise route it: a line installed for a workspace (a Slack workspace) goes to the person's route there or nowhere (ADR 0063 decision 5); any other line by ADR 0037 decision 6. Within that workspace it goes to the agent it names as `@Name`, else, on a provider with threads, to whoever started the thread it is in, else to the person's chosen destination (ADR 0066).

A message marked `ambient` (a Slack channel message that does not mention the bot) skips steps 1 to 5: it is kept only from a linked person routed in the workspace when it names an agent or is in a known thread, and otherwise dropped without a record or an answer.

Nothing the Slack bot receives becomes knowledge: Slack reaches search and memory only through a person's own Connections link (ADR 0069).

## Slack surfaces

ADR 0070. Served from `src/slack-surfaces.ts` on `POST /v1/inbound/slack`, after the same signature check as every Slack request; anything that is not one of them goes to the adapter. Each acts for one member: the Slack workspace's install picks the Admetos workspace, the member's verified Slack handle picks the person, and the person's route in that workspace proves membership.

| surface | Slack sends | unlinked member | linked, no route there | linked and routed |
|---|---|---|---|---|
| `/admetos help` (or nothing, or anything unknown) | a command | the help lines | same | same |
| `/admetos ask <agent> <question>`, `/admetos @Agent question` | a command | the link prompt | the unrouted line | recorded as a mention of that agent (inbound order step 6), answered in the member's direct message; `No agent here goes by that name.` otherwise |
| `/admetos brief <urn or admetos.org /l/ link>` | a command | the link prompt | the unrouted line | an empty acknowledgement, then the card through `response_url` (`hooks.slack.com` only); missing, another workspace's and unreadable records all answer `Nothing to show for that.` |
| `/admetos approvals` | a command | the link prompt | the unrouted line | the open prompts for the person there, each with a fresh nonce bound to this handle |
| Home tab | `app_home_opened` (tab `home`) | the link prompt | the unrouted line | what waits on them, and the workspace's agents with status |
| unfurl | `link_shared` | nothing | nothing | each admetos.org record link whose record has a card in the workspace, through `chat.unfurl` |

Home and unfurl deliveries are acknowledged at once and handled once per `event_id` (`delivery` id `surface:<event_id>`). Briefs and unfurls read the Graph (`/v1/graph/nodes/:urn`, `/v1/graph/search?is=agent`) with the installation token's `events:read`, bound to the install's workspace. A button press in the Home tab or on a command's private answer is a reply like any other, answered in the member's direct message. Nothing a surface reads is stored.

Receipts in the same delivery are applied once each, never backwards, and published as `message.delivered`.

## Events

| type | subject | data |
|---|---|---|
| `com.admetos.messaging.message.received` | `urn:admetos:messaging:message:msg_…` | `{org, person, message, channel, destination}` |
| `com.admetos.messaging.message.sent` | same | `{org, person, message, sender, status, channel?, reason?}` |
| `com.admetos.messaging.approval.answered` | `urn:admetos:govern:call_approval:apr_…` | `{org, person, decision, channel, handleVerifiedAt}` |
| `com.admetos.messaging.message.delivered` | `urn:admetos:messaging:message:msg_…` | `{org, person, message, sender, channel, status}`; status `delivered`, `read` or `failed` |

Read: Govern's `com.admetos.govern.call_approval.*` through the pull consumer `messaging-approvals`, for workspaces where someone asked for approval requests.

## Provider port

`MessagingProvider`: `channels()`, `prepare({channel, address?, key}) -> {to, line?}`, `release({channel, line})`, `send({channel, to, text, key, conversation?, line?, replyTo?, actions?, speaker?}) -> {providerMessageId, conversation?}`, `receive({headers, body, now}) -> InboundMessage[] | null` (null: not from the provider), and optionally `accept(...) -> {messages, receipts, answer?} | null`. `actions` are choices drawn where the channel can (Slack buttons); each is a reply the provider hands back as an inbound message. `speaker` (`{name, iconUrl?}`) is who the message shows as where the channel can (Slack `username` and `icon_url`), optional `isThread(conversation)` says a conversation is a thread that belongs to whoever started it (ADR 0066), and optional `isDirect(conversation)` says a conversation is between the person and the agent alone (absent: every conversation is direct; Slack: a `D` channel) (ADR 0076). An agent's face is served at `GET /v1/faces/<agent>.png` (or `.svg`), `?color=` for a chosen palette colour: public, deterministic, cacheable. `checkMessagingProvider` in the conformance kit checks that an adapter reads a signed delivery, keeps its id across a retry, and refuses unsigned, forged, altered and stale ones; `apps/messaging/test/conformance.test.ts` runs one scenario through every adapter.

The service holds several providers in order (`MESSAGING_PROVIDERS`, default `photon,bird,slack`). A channel goes to the first that carries it; a handle stays on the provider it last wrote through.

| provider | channels | signature | delivery id | conversation | line |
|---|---|---|---|---|---|
| Photon 2.0 | iMessage, WhatsApp, Telegram, SMS, email | Standard Webhooks (`webhook-id`, `webhook-timestamp`, `webhook-signature`) | `webhook-id` | space `pho_spc_…` | `receivedBy`, else the space's other participant |
| Slack | Slack | `x-slack-signature: v0=` hex HMAC-SHA256 of `v0:<ts>:<body>`, `x-slack-request-timestamp` | `event_id`; a button's `action_ts` | `D…`, `D…:<thread>`, `C…:<thread>` | team `T…` (picks the sealed bot token) |
| Bird | SMS, WhatsApp | Standard Webhooks, or `messagebird-signature` over timestamp, URL and body SHA-256 | `webhook-id`, or the body's SHA-256 | `<channel id>:<number>` | the Bird channel id |

Every signature is compared in constant time and refused outside five minutes. Slack's URL check is answered with its challenge after the signature is verified.
