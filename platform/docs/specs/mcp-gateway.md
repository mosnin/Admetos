# MCP gateway

One MCP address per org: `https://mcp.admetos.org/<org slug>`. Every app installed in the org that declares `mcp.url` contributes its tools; people and agents sign in once, at Accounts. Decision and reasons: ADR 0012. Code: `apps/mcp` (the gateway), `apps/accounts/src/mcp.ts` (registration, catalog, token exchange). Constants: `@admetos/contracts` `mcp.ts`.

## Address and discovery

| Request | Answer |
|---|---|
| `POST /<slug>` | Streamable HTTP MCP, JSON-RPC 2.0, answered with `application/json`. Lists the five core tools (see Tools) |
| `POST /<slug>/all` | The same, listing every federated tool as well, paginated (see Tools) |
| `GET /<slug>` | 405 (no server-initiated stream in v1) |
| `GET /.well-known/oauth-protected-resource/<slug>[/all]` | RFC 9728 metadata: `resource` = the address, `authorization_servers` = [Accounts' issuer], `scopes_supported` = `MCP_CLIENT_SCOPES`, `bearer_methods_supported` = `["header"]` |

Without a bearer token the gateway answers `401` with `WWW-Authenticate: Bearer resource_metadata="https://mcp.admetos.org/.well-known/oauth-protected-resource/<slug>", scope="…"`. A token that fails verification gets `401` with `error="invalid_token"`; a valid token for another org gets `403`.

Methods: `initialize`, `ping`, `tools/list`, `tools/call`. Notifications get `202`. Batches are refused (`-32600`), anything else is `-32601`. The gateway keeps no session.

## Gateway tokens

`aud` = `urn:admetos:mcp` (`MCP_AUDIENCE`). Never an app's audience; no app accepts one (conformance check `mcp.gateway-token-refused`).

**People.** The MCP client registers at `POST /oauth2/register` (RFC 7591, advertised as `registration_endpoint`). Accounts keeps only `client_name` (default "MCP client", at most 100 characters) and `redirect_uris` (1 to 10) and forces the rest: public client (`token_endpoint_auth_method: none`), `authorization_code` and `refresh_token` grants, linked to `MCP_AUDIENCE` alone, scopes `MCP_CLIENT_SCOPES`, never first party. At most 20 registrations an hour per IP. The client then runs the code flow with PKCE S256 and `resource=https://mcp.admetos.org/<slug>`: Accounts maps the resource to `MCP_AUDIENCE` and the slug to `org_hint`. The consent page names the client and the host it returns to. A refresh keeps the gateway audience; an MCP client can ask for no other.

**Agents.** Govern uses the agent grant (`specs/tokens.md`, "Agent tokens") with `resource=urn:admetos:mcp`. Every ADR 0011 check applies. Scopes: the union, over the org's installed apps, of each app's `auth.agents.scopes` ∩ its installation, narrowed by `scope`; nothing left is `invalid_scope`.

## Catalog

`GET /mcp/apps` at Accounts, `Authorization: Bearer <gateway token>`. Answers `{ org: { id, slug, name }, apps: [{ id, name, mcp, scopes, tools }] }`: the org's active installations whose manifest declares `mcp.url`, with the scopes the caller's downstream token would carry (apps where that is nothing are left out, so an agent sees only apps that accept agents). `401 invalid_token` for anything but a live gateway token of a current member or active agent.

## Token exchange

```
POST /oauth2/token            (HTTP Basic: the gateway's web client id and secret)
grant_type=urn:ietf:params:oauth:grant-type:token-exchange
&subject_token=<gateway token>&subject_token_type=urn:ietf:params:oauth:token-type:access_token
&resource=urn:admetos:app:<id>[&scope=…]
```

`resource=urn:admetos:events` instead asks for the gateway's graph token: the same client and subject checks, then `events:read` only, and only when the subject holds it (`invalid_scope` otherwise, or when `scope` asks for anything else). The token is `sub`, `client_id` and `app` `mcp`, `org` the subject's org with role `app`, `exp` no later than the subject's and at most 300 s.

| refusal | when |
|---|---|
| `invalid_client` | wrong secret |
| `unauthorized_client` | any client but the first-party `mcp` web client |
| `invalid_request` | no subject token, another subject token type, an `actor_token`, or a `requested_token_type` other than an access token |
| `invalid_grant` | subject token invalid, expired, not `MCP_AUDIENCE`, or its person is no longer a verified member (its agent no longer active, bound to the org, or Govern no longer installed with `agents:act`) |
| `invalid_target` | `resource` neither one app audience nor `urn:admetos:events`, the app not installed in the org, or (agents) the app declares no `auth.agents` |
| `invalid_scope` | `scope` asks for more than is left, or nothing is left |

The answer: `access_token`, `issued_token_type` (access token), `token_type: Bearer`, `expires_in`, `scope`. The token has the one app audience, `exp` no later than the subject's and at most 300 s, no `sid`, no refresh token. Scopes: the subject's ∩ the installation's grant (∩ the app's agent scopes for an agent).

- A person's token: `sub` the user, `client_id` the MCP client, `org` the current membership and role, `app` the app.
- An agent's token: exactly the ADR 0011 agent token (`sub` `agent:<id>`, `client_id` and `app` Govern's, `org.role` `agent`, `agent` `{ id, name }`).

SDK: `exchangeToken()` in `@admetos/sdk/auth`.

## Tools

Every installed product together offers hundreds of tools, more than any model chooses well from in one list. So one connection gets five tools that work with every product, whatever is installed:

| tool | what |
|---|---|
| `admetos_search` `{query?, app?, limit?}` | Tools of every installed app ranked by the intent in `query` (words matched against name, title, description, argument names and app, with stemming and a few verb synonyms), up to `limit` (1 to 25, default 8): `{tools: [{name, app, title?, description, arguments, readOnly?}], matches, unavailable?}`. `arguments` lists argument names, `?` marking optional ones. `app` alone lists that app's tools; neither lists the installed apps. |
| `admetos_describe` `{name}` | One tool's full definition (description, `inputSchema`, annotations) under its federated name. |
| `admetos_call` `{name, arguments}` | Calls `<app>_<tool>` exactly as a direct `tools/call` does (same permitted-list check, exchange and app), and returns that tool's result. Refusals and an app's JSON-RPC errors come back as `isError` results. |
| `admetos_object` `{urn}` | The record's card from the shared graph: `{urn, app, kind, card, url, updated}`, `url` = `<issuer>/l/<urn>`. |
| `admetos_related` `{urn, direction?, limit?, cursor?}` | The record's outgoing and incoming links, each `{rel, urn, card or is/title, url}`, with `next` cursors (`o.…`, `i.…`) that continue one direction. |

Results carry `structuredContent` and the same JSON as text. `initialize` returns `instructions` saying how the five fit together. A client that wants everything connects to `/<slug>/all`: its `tools/list` is the five core tools then every federated tool, 100 per page with `nextCursor` (MCP pagination). At either address `tools/call` takes a core tool or any `<app>_<tool>`. The same token works at both: Accounts maps any resource on the gateway's origin to `MCP_AUDIENCE` and the first path segment to the org.

**The graph.** `admetos_object` and `admetos_related` read the event bus's shared graph (`specs/events.md`, "Shared graph"), configured by `EVENTS_URL`. For each call the gateway exchanges the caller's token at Accounts with `resource=urn:admetos:events` (see Token exchange) for a 5-minute token that speaks for the gateway (`sub` and `app` `mcp`, `org.role` `app`) with `events:read` alone, issued only when the caller's own token holds `events:read`. A person's MCP client normally does; an agent does when an installed app grants agents `events:read`. Without it the tools answer that the connection may not read the graph. The caller's token still goes only to Accounts.

## Federation

For a listing (`tools/list` at `/<slug>/all`, `admetos_search`, `admetos_describe`) the gateway reads the catalog, then for each app exchanges the caller's token, initializes an MCP session at `mcp.url` with the exchanged token, and lists its tools (at most 10 pages). Tool names become `<app>_<tool>`; a tool whose name does not fit `[A-Za-z0-9_-]` is dropped. A tool that names required scopes in `_meta["com.admetos/scopes"]` is kept only if the downstream token carries all of them. Lists are cached 30 s per org, caller, app and scopes.

For a call (`tools/call` with `<app>_<tool>`, or `admetos_call`) the gateway splits the name at the first `_`, checks the tool is in the caller's permitted list, exchanges a fresh token and calls the app. An app's JSON-RPC error is passed through; an app that cannot be reached answers a tool result with `isError: true`. Results are never cached.

Rules: the inbound token goes only to Accounts. Redirects from apps and the bus are never followed. Deadlines: 5 s for Accounts, 8 s per app listing, 30 s per call, 5 s per graph read. A failed graph read is logged as `mcp.graph_unavailable`. Bodies over 4 MB are refused. An app that fails is logged (`mcp.app_unavailable`, with org, app and reason) and left out; the rest are listed.

## Rate limits

Decision and reasons: ADR 0023. Each limit is a token bucket: the number below at once, refilled at that number a minute. Counters are shared by every isolate (a Durable Object per org, and per address for unauthenticated requests).

| class | what counts | per principal | per org |
|---|---|---|---|
| `call` | `tools/call`, the core tools included | 120 / min | 600 / min |
| `list` | `initialize`, `tools/list`, `ping`, notifications, any other method, a malformed body, a valid token at another org's address | 60 / min | 300 / min |
| unauthenticated | any request without a valid token: no token, one that fails verification, the protected resource metadata, a wrong method, an unknown path | 30 / min per address (IPv4, or IPv6 /64) | |

A principal is a person's `sub` or an agent's, within its org. A request is counted under its principal and its org together, or not at all. `RATE_LIMITS` (a var, JSON) changes one org's caps: `{"<org id>": {"call": {"principal": 300, "org": 2000}, "list": {"org": 1000}}}`; what it does not name keeps the default.

A refusal is `429` with `Retry-After` (seconds until the request would fit) and a JSON-RPC error:

```json
{ "jsonrpc": "2.0", "id": 7, "error": { "code": -32029, "message": "Too many requests. Retry after 20 seconds.", "data": { "retryAfter": 20 } } }
```

`id` is the request's, or null when it has none (unauthenticated). Each refusal logs `mcp.rate_limited` with the trace id, class, limit (`principal`, `org`, `address`), org and, for an agent, its id; never a token, arguments, an address or a person's id. When the limiter cannot answer within 1 s, an unauthenticated request gets `503` with `Retry-After: 5` (fails closed); a verified caller's request goes on, logged as `mcp.ratelimit_unavailable` (fails open).

## Policy

Decision and reasons: ADR 0025. Before a federated call (`tools/call` with `<app>_<tool>`, or `admetos_call`) is forwarded, after the permitted-list check and before any token exchange, the gateway asks the policy decision point and runs the call only on `allow`. The core tools are not asked about.

The request is `PolicyRequest` (`@admetos/contracts`): the principal from the verified token (a person's `sub` or the agent's id, org, role, sorted scopes, and the delegation chain: for a person the MCP client then each `act` hop), the action from the installed manifest's `mcp.tools` declaration for that tool (`specs/app-manifest.md`), and the trace id. The arguments are sent only as `argumentsHash`, `sha256:` of their canonical JSON. A tool the manifest does not declare is `destructive`, irreversible, `declared: false`. An environment taken from an argument that is missing or unknown is `production`; a target that is not a URN of this app is dropped.

Floor rules, applied by the decision point whatever the org's policies say: an agent-driven call (the principal or any hop is an agent) that changes something in `production` is denied (`floor.agent_production_write`); an agent-driven irreversible call needs two approvals (`floor.irreversible_two_agents`); a change to `auth`, `billing` or `secrets` needs one admin person's approval (`floor.sensitive_human_approval`).

| answer | what the client gets |
|---|---|
| `allow` | the app's result |
| `deny` | JSON-RPC error `-32030`, `Refused by policy (<codes>). Nothing was run.`, `data` `{decision, reasons, receipt, traceId}` |
| `require_approval` | a tool result, `isError: true`, `structuredContent` a `PendingApproval` `{status: "pending_approval", tool, reasons, obligations, argumentsHash, receipt, traceId}`, `_meta["com.admetos/pending"]: true`; nothing runs |
| no answer | JSON-RPC error `-32031`, reason `policy.unavailable`: the decision point was not configured, took over 1.5 s, answered anything but a 200 decision for this trace |

```json
{ "jsonrpc": "2.0", "id": 9, "error": { "code": -32030, "message": "Refused by policy (floor.agent_production_write). Nothing was run.", "data": { "decision": "deny", "reasons": [{ "code": "floor.agent_production_write" }], "receipt": { "id": "pdr_...", "at": "2026-12-07T10:00:00.000Z" }, "traceId": "4bf92f3577b34da6a3ce929d0e0e4736" } } }
```

Decisions are reused for an identical request (principal, scopes, chain, tool, facts and arguments hash) for at most the decision's `maxAgeSeconds` and at most 10 s for `allow`, 5 s for `deny`, never for `require_approval`. Each answer logs `mcp.policy_decision` (org, app, tool, principal kind, agent id, decision, reason codes, receipt, whether cached); each failure logs `mcp.policy_unavailable` with `failed: "closed"`.

The decision point is Govern, `POST <POLICY_URL>/api/v2/enforce` with `Authorization: Bearer <POLICY_SECRET>`, the request as JSON and the request's `traceparent`; redirects are not followed. Govern evaluates the floor in Cedar, then the bound workspace's own policies, records a signed receipt, and answers `PolicyDecision`. Tests and the offline demo use `memoryPolicy` (the floor in process).

## Registering the gateway

The gateway is an app with id `mcp`, first party, whose web client gets the token-exchange grant on registration. An operator registers it at `/operator/apps` like any app; `mcp` is a reserved id, and this first-party client is the only one that may hold it:

```json
{
  "manifestVersion": 1,
  "id": "mcp",
  "name": "Admetos MCP",
  "description": "One MCP address per organization.",
  "homepage": "https://mcp.admetos.org",
  "publisher": { "name": "Admetos", "url": "https://admetos.org", "firstParty": true },
  "auth": { "redirectUris": ["https://mcp.admetos.org/callback"], "scopes": ["openid"] }
}
```

Its client id and secret go to the Worker as `MCP_CLIENT_ID` and the `MCP_CLIENT_SECRET` secret.

## For apps

Declare `"mcp": { "url": "https://<app>/mcp" }` and verify the bearer token on that endpoint as on any API: `admetosVerifier({ audience: "urn:admetos:app:<id>" })` for people, `verifyAgentToken()` where agents may call. Refuse `urn:admetos:mcp`. Put `_meta: { "com.admetos/scopes": [...] }` on a tool that needs more than the endpoint does.
