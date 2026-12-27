# Connections: apps connected once, for the account

Decision: [ADR 0035](../adr/0035-account-level-connections.md). Contracts: `packages/contracts/src/connections.ts`. Service: `apps/connections` (Workers, D1, a one-minute cron). SDK: `@admetos/sdk/connections`. Conformance: `fakeConnectionsProvider` and `checkConnectionsProvider` in `@admetos/conformance`.

A person or a workspace connects Gmail, Slack, GitHub and the rest once, in Accounts. Every product and agent on that account then uses the connection as far as its grants allow, under Govern's policy. No product holds a provider key or a connected account.

## The model

| Thing | What it is |
|---|---|
| Connection | `con_…`. One connected account at the provider for one toolkit. Owned by one person in the org (`{ kind: "person", id }`) or by the org (`{ kind: "org" }`). Status `pending`, `active`, `failed` or `revoked`. |
| Grant | Who else may use it: `members` (everyone in the org), `person:<id>`, `agent:<id>` or `app:<id>`. A person's own connection may be granted only to an app or an agent, never to other people. |
| Catalog | `CONNECTIONS_CATALOG`: the toolkits, and for each its declared tools. `kind: "connect"` toolkits need a connection; `kind: "instant"` toolkits run on the provider's own account and are paid from the wallet. |
| Receipt | One row per call: who, which tool, which connection or Instant, outcome, trace id, credits. Arguments are kept only as a SHA-256 hash. |

The provider's user id for a connection is `adm:<org>:<user>` or `adm:<org>:org`, so one person's connections in two workspaces are separate accounts at the provider. Tokens and credentials never leave the provider; connected-account ids are not secret.

## Who may use what (`mayUse`)

Only an active connection is usable.

- A person uses their own connection, and an org connection granted to `members` or to them.
- An agent uses only a connection granted to it by id.
- A product uses a connection granted to it. A person's connection is used only on that person's behalf: the product names them as the actor (a person's own token does this by itself).

Instant toolkits are usable by everyone in the org once an owner or admin turns Instant on, and by no one before.

Slack content becomes knowledge (search, memory, Stored, the Graph) only through a person's own active Slack link, from the channels they chose and can still read, and is readable only through that link's grants; revoking or deselecting removes it. The one rule is `slackKnowledgeRefusal`, `slackKnowledgeToForget` and `mayReadSlackKnowledge` in `@admetos/contracts` (ADR 0069).

## Managing: the Accounts screen

`/orgs/<slug>/connections` in Accounts is the one place connections are made and granted. Products link to it and keep only UI that shows and launches connections:

```
https://accounts.admetos.org/orgs/<slug>/connections?toolkit=gmail&return_to=<url>
```

(`connectUrl({ org, toolkit, returnTo })` in the SDK.) `return_to` is honoured only when it is an https URL on a registered host (homepage or redirect URI) of an app installed in that workspace; anything else is dropped. Members connect for themselves; owners and admins also connect for the workspace, grant and disconnect anyone's, and turn Instant on and off.

Accounts calls the service as itself, with a five-minute token it signs (`connectionsToken`): audience `urn:admetos:connections`, `app` = `accounts`, the person as `sub`, their role in `org.role`, scope `connections:manage`. That scope is internal: it is not in `SCOPES`, so no product can be granted it, and the service refuses it on any token whose `app` is not `accounts`.

| Route (service) | |
|---|---|
| `GET /v1/manage/state` | Connections the person may see (the org's, and their own; an admin sees everyone's), and whether Instant is on. Pending ones are checked with the provider. |
| `POST /v1/manage/connections` | `{ toolkit, owner: "person" \| "org", callbackUrl }`: starts the provider's connect flow and answers its `redirectUrl`. `org` needs an owner or admin. |
| `POST /v1/manage/connections/:id/refresh` | Checks a pending connection with the provider. |
| `DELETE /v1/manage/connections/:id` | Its owner or an admin: revoked at once, removed at the provider, grants deleted. |
| `PUT`, `DELETE /v1/manage/connections/:id/grants/:grantee` | Its owner or an admin grants or revokes. A connection holds at most `CONNECTION_GRANT_CAP` (100) grants; a new one past it is 409 `too_many_grants` and changes nothing. |
| `PUT /v1/manage/instant` | `{ enabled }`, owners and admins. |
| `GET /v1/manage/connections/:id/slack/channels[?cursor=]` | The owner of an active Slack link only (anyone else: `not_found`): a page of channels they can read, asked of Slack with their own link (pages with none of theirs are read past, up to ten), with `selected`, `readable`, `revision` and `next`. A link Slack calls dead is `not_connected` (409), Slack failing `provider_unavailable` (503), never a partial list (ADR 0069). |
| `PUT /v1/manage/connections/:id/slack/channels` | The owner only: `{ channels, revision }` replaces the choice. Dropping a channel is always allowed and a kept one keeps its readability; only an added channel must be readable now. Refused: over 200 (`too_many_channels`), an added channel they cannot read (`not_readable`), an older revision (`stale_revision`, 409), a dead link (`not_connected`, 409). Nothing is chosen by default. |

A pending connection the person abandons fails after an hour (`expirePending`, the cron).

### The Admetos app

The app's Connections screen (`apps/web`) is live through Accounts, never the service: its Worker calls these Accounts routes with the person's own accounts token (`urn:admetos:accounts`, `org:read`; ADR 0051), and Accounts calls the manage API above with its own token for the person that token names. The person always comes from the token; an agent's token and a product's are refused, and so is a workspace the token is not for.

| Route (Accounts) | |
|---|---|
| `GET /v1/orgs/:org/connections` | The rows the Accounts page shows that person (`PersonConnections`): their own, the workspace's, and for an owner or admin the members' own, each with names and whether they may manage it. |
| `DELETE /v1/orgs/:org/connections/:id` | Disconnect, as the page does: its owner or an admin. |
| `GET`, `PUT /v1/orgs/:org/connections/:id/slack/channels` | The person's own Slack link only, relayed (`SlackChannelsPageView`, `SlackChoiceView`); the revision goes through unchanged, so an older one is `stale_revision` (409). |

A refusal from the service comes through with its code and its words scrubbed (`scrubText`); the service down, an unreadable answer or one over 1 MiB is `unavailable` (503). Bodies are read up to 256 KiB. The screen lists the viewer's own and the workspace's connections; a member's own connection, which an owner or admin sees on the Accounts page, is not on it, since the screen names no other owner.

## Using: products

Products call the service with a token at `urn:admetos:connections` and scopes `connections:read` and `connections:use` from their manifest (see specs/tokens.md, "Connections tokens"): a machine token by client credentials, or a person's token from a refresh token. Agent tokens are refused here; agents use the gateway.

| Route | Scope | |
|---|---|---|
| `GET /v1/toolkits[?actor=person:<id>\|agent:<id>]` | `connections:read` | Every catalog toolkit with `usable` for this caller. |
| `GET /v1/tools?toolkits=gmail,slack` | `connections:read` | The provider's tool schemas for usable toolkits (Instant toolkits: catalog tools only). |
| `GET /v1/slack/links[?actor=person:<id>][&cursor=][&limit=]` | `connections:read` | Person-owned active Slack links granted to the product, each with its channel choice, as `SlackKnowledgeLinkView` (ADR 0069), a page at a time (`SlackKnowledgeLinksPage`: `{ links, next }`). With an actor, or a person's own token, only the links the product may use for that person; an agent actor has none. With the product's own token and no actor, every such link in the token's org. Oldest link first; `limit` 1 to 50 (default 50); `next` is opaque and null on the last page. Never a link not granted to the product, never another org's; agent tokens are refused. |
| `POST /v1/execute` | `connections:use` | `{ tool, arguments, actor?, connection? }` answers `{ ok, data?, error?: { code, message }, receipt, source, connection?, credits?, traceId? }`. |

### Reading a Slack channel's history

`SLACK_FETCH_CONVERSATION_HISTORY` has a pinned shape in the contracts (ADR 0069), whoever calls it, through `/v1/execute` or the gateway, and is advertised with exactly that schema in `/v1/tools` and `tools/list`:

| | |
|---|---|
| Arguments (`SlackHistoryArguments`) | `channel` (a `C…`, `G…` or `D…` id, required), `oldest` (a Slack ts), `inclusive` (boolean), `limit` (1 to 200), `cursor` (the previous page's `next_cursor`). Any other key, or a value outside these, is `invalid_arguments` and nothing reaches Slack. |
| Answer (`SlackHistoryPage`, in `data`) | `messages`: at most 200, newest first, each `{ ts, user?, bot_id?, text, subtype?, thread_ts? }` and nothing else; `has_more`; `next_cursor` (null on the last page). The provider's envelope is read away (`parseSlackHistoryPage`); a message without a ts is left out, a malformed optional field dropped. An answer that is not a page, holds more than 200, or says there is more without a usable cursor is `provider_error`, never a short page. |

A product reading through a person's Slack link reads only a channel that person chose and can still read: `slackKnowledgeRefusal` runs before Slack is asked, and anything else is `not_permitted` (a receipt is still written). A person or an agent reading through the gateway is not held to the choice: that is use under their grants and Govern's policy, not knowledge.

Error codes are a closed set a product can branch on (`EXECUTE_ERRORS`): `unknown_tool`, `not_connected`, `not_permitted`, `instant_off`, `wallet_unavailable`, `payment_required`, `invalid_arguments`, `provider_error`, `provider_unavailable`. Provider text never reaches a client. A product may call any tool of a toolkit it may use (its own policy applies); only the gateway restricts callers to the declared catalog tools.

```ts
import { connectionsClient, connectionsTokens } from "@admetos/sdk/connections";
const tokens = connectionsTokens({ clientId, clientSecret });
const connections = connectionsClient({ token: () => tokens.forOrg(orgId) });
const r = await connections.execute({ tool: "GMAIL_SEND_EMAIL", arguments: { to, subject, body }, actor: { kind: "person", id: userId } });
```

## Using: agents and people through the gateway

The [tool inventory](mcp-products.md#connections) is a union. For each caller, the [schema adapter](../../apps/connections/src/mcp-schemas.ts) narrows provider shapes into portable closed schemas. A provider tool missing a usable shape stays out of discovery. Permissions, the current link and allowed parameters are checked again at execution. A grant to a toolkit does not permit arbitrary provider requests. Delegated mutations use the [operation protocol](../adr/0081-mcp-execution.md).

The service is an app with an MCP endpoint (`/mcp`, Streamable HTTP, JSON answers). Install Connections in a workspace and the org's gateway federates its tools as `connections_<tool>` (specs/mcp-gateway.md). `tools/list` holds only the declared catalog tools of toolkits the caller may use now; `tools/call` runs one, answering the result with `_meta["com.admetos/receipt"]` and, for Instant, `_meta["com.admetos/credits"]`.

Every catalog tool is declared in the service's manifest (`mcp.tools`, from `connectionsToolDeclarations()`) with its effect, output trust and compensation (ADR 0025, 0026, 0030, 0032), so Govern's policy and held calls apply as to any app. A tool whose declaration changes waits for the org's admin like any other.

A tool's answer is scrubbed before the caller sees it (ADR 0075): the connection's own credential, any credential renewed for the call, the service's own keys and every credential shape become `[redacted]`. The count, never the value, is logged and set as `admetos.scrubbed` on the span. No catalog tool returns a credential, so none is exempt.

## Instant

Instant toolkits (first Exa, Firecrawl and Tavily) run on the provider's own accounts and are charged per call. Each catalog tool carries `maxCredits`, a trusted upper bound. A call:

1. places a billing hold for the bound (`meter: connections.instant`, naming the calling agent, so Govern's budgets apply); a 402 answers `payment_required`;
2. runs the tool on the provider's Instant account;
3. captures the reported charge in micro-dollars, capped at the hold; the whole bound when the call ran but reported no charge; nothing (the hold is released) when the call failed.

The hold is the atomic reservation the provider's own balance lacks.

## Events

Published as the platform publisher `connections` through an outbox, ids only (never arguments or results):

| Type | Subject | Data |
|---|---|---|
| `com.admetos.connections.connection.connected` | the connection's URN | `toolkit`, `owner` |
| `com.admetos.connections.connection.disconnected` | the connection's URN | `toolkit`, `owner`, `reason` |
| `com.admetos.connections.tool.called` | the call's URN | `toolkit`, `tool`, `outcome`, `source`, `principal`, `credits?` |
| `com.admetos.connections.connection.channels_changed` | the connection's URN | A person's Slack link's whole knowledge state at a new `revision` (`SlackChannelsChanged`): `toolkit`, `owner`, `revision`, `selected`, `readable`, `apps` (the products granted), `status`, `reason` (`selected`, `readability`, `grants` or `status`). Ids only, never names. `selected` and `readable` are bounded by `SLACK_CHANNEL_CAP` and `apps` by `CONNECTION_GRANT_CAP`, the same limits the service enforces when it writes them. Published once per change: the owner's choice, the recheck, a product granted or withdrawn (by the owner, an admin or `installation.removed`), and the link finishing connecting or failing. Ending the link is `connection.disconnected`. |

Each carries the W3C `traceparent` of the request that caused it.

### Developer platform events (ADR 0046)

Webhooks from GitHub, Vercel and Cloudflare arrive at `POST /v1/webhooks/github`, `/v1/webhooks/vercel` and `/v1/webhooks/cloudflare/<connection>`, are verified, and are published once per org-owned active connection they belong to. Data holds ids, refs and hosts, never people or free text (`DEVELOPER_EVENT_DATA` in the contracts; `checkDeveloperEvent` in the conformance kit).

| Type | Subject |
|---|---|
| `com.admetos.connections.github.push` | `urn:admetos:connections:github_repository:<id>` |
| `com.admetos.connections.github_pull_request.changed` | the repository |
| `com.admetos.connections.github_workflow_run.completed` | the repository |
| `com.admetos.connections.vercel_deployment.{created,ready,error,canceled,promoted}` | `urn:admetos:connections:vercel_deployment:<dpl id>` |
| `com.admetos.connections.cloudflare_alert.{fired,resolved}` | `urn:admetos:connections:cloudflare_alert:<correlation id>` |

An uninstall at the platform revokes the connection (`connection.disconnected`, reason `provider_uninstalled`).

## Developer platforms (ADR 0045)

GitHub, Vercel and Cloudflare connect directly, not through the provider, when their connector is configured: a GitHub App (an installation token minted per call, narrowed to one repository), a Vercel integration (a sealed per-installation token, activated only after the installer signs in with Vercel as themselves) and Cloudflare OAuth with PKCE (sealed tokens renewed before expiry). Accounts' link route `/connections/link/<toolkit>` carries each return to the service with the state its `__Host-adm_link` cookie holds. Tools have JSON Schemas the service enforces, and deploy-shaped tools declare their environment, so the floor's production deny and two-approval rule apply. Unconfigured, the toolkit falls back to the provider.

## Lifecycle

Accounts sends its lifecycle events to `POST /v1/lifecycle` from its outbox, alongside the bus, with a token it signs (`connectionsLifecycleToken`, scope `connections:lifecycle`). Each event is applied once (deduplicated by id).

| Event | Effect |
|---|---|
| `member.removed` | The person's own connections in the org are revoked; grants to them are deleted. |
| `person.erased` | As above, and the person's id is scrubbed from what they created and from receipts. |
| `agent.revoked` | Grants to the agent are deleted. |
| `installation.removed` | Grants to the app are deleted; removing Connections itself revokes every connection in the org and turns Instant off. |
| `organization.deleted` | Every connection in the org is revoked and Instant turned off. |

Revoked connections are removed at the provider by the cron (`removeRevoked`), then deleted with their grants. A revoke deletes a Slack link's channel choice in the same batch; consumers forget what it brought in on `connection.disconnected` (`slackKnowledgeToForgetOnEvent`). `installation.removed` for a product publishes `channels_changed` (reason `grants`) for every person's Slack link it held, in the same batch, so the product forgets them (`slackKnowledgeToForgetOnEvent(items, event, { app })`).

The cron also asks Slack again, with each owner's link, which chosen channels they can still read (`recheckSlackChoices`: every six hours a link, a new choice at once, five links a run; only the recheck records the check, so a save never postpones it, and a choice saved while Slack was being asked stays due) and publishes `channels_changed` when that moved. A dead link makes every chosen channel unreadable; a walk that ran out of pages changes only what it found; Slack failing changes nothing.

## Rate limits (ADR 0062)

`/v1/execute` counts 120 calls a minute per product principal and 600 per org; `/mcp` 120 per agent or person and 600 per org. A token that fails verification, and a webhook whose signature fails, count against the caller's address, 60 a minute; past that a failure is answered 429 instead of 401, and a valid token or signature is never refused for its address. Every refusal is the ADR 0062 shape (`/mcp` as JSON-RPC -32029 with the request's id). Counters live in the `RATE_LIMITER` Durable Object; without the binding each isolate counts alone. `/mcp` reads no body over 1 MiB; webhooks keep their 5 MiB cap, since a GitHub delivery can pass 1 MiB.

## Configuration (owner steps)

| Name | Where | |
|---|---|---|
| `COMPOSIO_API_KEY` | connections, secret | The only place the provider key lives. Without it nothing connects and calls answer `provider_unavailable`. |
| `COMPOSIO_AUTH_CONFIGS` | connections, var | JSON, toolkit slug to the provider's auth config id. A toolkit without one cannot be connected. |
| `COMPOSIO_BASE_URL` | connections, var | Optional; defaults to `https://backend.composio.dev/api/v3.1`. |
| `CONNECTIONS_CLIENT_ID`, `CONNECTIONS_CLIENT_SECRET` | connections, secrets | The service's own client, for billing holds and the bus. |
| `BILLING_URL`, `EVENTS_URL` | connections, vars | Without them Instant answers `wallet_unavailable` and events wait in the outbox. |
| `CONNECTIONS_URL` | accounts, var | With it the console shows Connections and lifecycle events reach the service. |
| `CONNECTIONS_SEAL_KEY` | connections, secret | 32 bytes, base64. Seals Vercel and Cloudflare credentials. |
| `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID` | connections, vars | The GitHub App (ADR 0045 owner steps). |
| `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_WEBHOOK_SECRET` | connections, secrets | |
| `VERCEL_INTEGRATION_INSTALL_URL`, `VERCEL_CLIENT_ID` | connections, vars | The Vercel integration. |
| `VERCEL_CLIENT_SECRET` | connections, secret | Also verifies Vercel's webhooks. |
| `VERCEL_SIGNIN_CLIENT_ID` | connections, vars | The Sign in with Vercel app that proves who installed (ADR 0045). |
| `VERCEL_SIGNIN_CLIENT_SECRET` | connections, secret | Its client secret. Without both, Vercel is not offered. |
| `CLOUDFLARE_CLIENT_ID`, `CLOUDFLARE_SCOPES` | connections, vars | The Cloudflare OAuth client and its scopes, space separated. |
| `CLOUDFLARE_CLIENT_SECRET`, `CLOUDFLARE_WEBHOOK_KEY` | connections, secrets | The key derives each connection's alert secret. |
| `RATE_LIMITER` | connections, Durable Object binding | `RateLimitCounter`, in `wrangler.toml`. Without it limits count per isolate. |

Hosts: `backend.composio.dev`, `api.github.com`, `github.com`, `api.vercel.com`, `api.cloudflare.com` and `dash.cloudflare.com` (outbound, from the service only), and `connections.admetos.org`.
