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
| `PUT`, `DELETE /v1/manage/connections/:id/grants/:grantee` | Its owner or an admin grants or revokes. |
| `PUT /v1/manage/instant` | `{ enabled }`, owners and admins. |

A pending connection the person abandons fails after an hour (`expirePending`, the cron).

## Using: products

Products call the service with a token at `urn:admetos:connections` and scopes `connections:read` and `connections:use` from their manifest (see specs/tokens.md, "Connections tokens"): a machine token by client credentials, or a person's token from a refresh token. Agent tokens are refused here; agents use the gateway.

| Route | Scope | |
|---|---|---|
| `GET /v1/toolkits[?actor=person:<id>\|agent:<id>]` | `connections:read` | Every catalog toolkit with `usable` for this caller. |
| `GET /v1/tools?toolkits=gmail,slack` | `connections:read` | The provider's tool schemas for usable toolkits (Instant toolkits: catalog tools only). |
| `POST /v1/execute` | `connections:use` | `{ tool, arguments, actor?, connection? }` answers `{ ok, data?, error?: { code, message }, receipt, source, connection?, credits?, traceId? }`. |

Error codes are a closed set a product can branch on (`EXECUTE_ERRORS`): `unknown_tool`, `not_connected`, `not_permitted`, `instant_off`, `wallet_unavailable`, `payment_required`, `invalid_arguments`, `provider_error`, `provider_unavailable`. Provider text never reaches a client. A product may call any tool of a toolkit it may use (its own policy applies); only the gateway restricts callers to the declared catalog tools.

```ts
import { connectionsClient, connectionsTokens } from "@admetos/sdk/connections";
const tokens = connectionsTokens({ clientId, clientSecret });
const connections = connectionsClient({ token: () => tokens.forOrg(orgId) });
const r = await connections.execute({ tool: "GMAIL_SEND_EMAIL", arguments: { to, subject, body }, actor: { kind: "person", id: userId } });
```

## Using: agents and people through the gateway

The service is an app with an MCP endpoint (`/mcp`, Streamable HTTP, JSON answers). Install Connections in a workspace and the org's gateway federates its tools as `connections_<tool>` (specs/mcp-gateway.md). `tools/list` holds only the declared catalog tools of toolkits the caller may use now; `tools/call` runs one, answering the result with `_meta["com.admetos/receipt"]` and, for Instant, `_meta["com.admetos/credits"]`.

Every catalog tool is declared in the service's manifest (`mcp.tools`, from `connectionsToolDeclarations()`) with its effect, output trust and compensation (ADR 0025, 0026, 0030, 0032), so Govern's policy and held calls apply as to any app. A tool whose declaration changes waits for the org's admin like any other.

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

Each carries the W3C `traceparent` of the request that caused it.

## Lifecycle

Accounts sends its lifecycle events to `POST /v1/lifecycle` from its outbox, alongside the bus, with a token it signs (`connectionsLifecycleToken`, scope `connections:lifecycle`). Each event is applied once (deduplicated by id).

| Event | Effect |
|---|---|
| `member.removed` | The person's own connections in the org are revoked; grants to them are deleted. |
| `person.erased` | As above, and the person's id is scrubbed from what they created and from receipts. |
| `agent.revoked` | Grants to the agent are deleted. |
| `installation.removed` | Grants to the app are deleted; removing Connections itself revokes every connection in the org and turns Instant off. |
| `organization.deleted` | Every connection in the org is revoked and Instant turned off. |

Revoked connections are removed at the provider by the cron (`removeRevoked`), then deleted with their grants.

## Configuration (owner steps)

| Name | Where | |
|---|---|---|
| `COMPOSIO_API_KEY` | connections, secret | The only place the provider key lives. Without it nothing connects and calls answer `provider_unavailable`. |
| `COMPOSIO_AUTH_CONFIGS` | connections, var | JSON, toolkit slug to the provider's auth config id. A toolkit without one cannot be connected. |
| `COMPOSIO_BASE_URL` | connections, var | Optional; defaults to `https://backend.composio.dev/api/v3.1`. |
| `CONNECTIONS_CLIENT_ID`, `CONNECTIONS_CLIENT_SECRET` | connections, secrets | The service's own client, for billing holds and the bus. |
| `BILLING_URL`, `EVENTS_URL` | connections, vars | Without them Instant answers `wallet_unavailable` and events wait in the outbox. |
| `CONNECTIONS_URL` | accounts, var | With it the console shows Connections and lifecycle events reach the service. |

Hosts: `backend.composio.dev` (outbound, from the service only) and `connections.admetos.org`.
