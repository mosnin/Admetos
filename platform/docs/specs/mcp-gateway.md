# MCP gateway

One MCP address per org: `https://mcp.admetos.org/<org slug>`. Every app installed in the org that declares `mcp.url` contributes its tools; people and agents sign in once, at Accounts. Decision and reasons: ADR 0012. Code: `apps/mcp` (the gateway), `apps/accounts/src/mcp.ts` (registration, catalog, token exchange). Constants: `@admetos/contracts` `mcp.ts`.

## Address and discovery

| Request | Answer |
|---|---|
| `GET /<slug>/approvals/<handle>/status` | Caller-bound approval observation v1. No app output or side effects on the held call. |
| `POST /<slug>` | Streamable HTTP MCP, JSON-RPC 2.0, answered with `application/json`. Lists the nine core tools (see Tools) |
| `POST /<slug>/all` | The same, listing every federated tool as well, paginated (see Tools) |
| `GET /<slug>` | 405 (no server-initiated stream in v1) |
| `GET /.well-known/oauth-protected-resource/<slug>[/all]` | RFC 9728 metadata: `resource` = the address, `authorization_servers` = [Accounts' issuer], `scopes_supported` = `MCP_CLIENT_SCOPES`, `bearer_methods_supported` = `["header"]` |
| `OPTIONS` any of the above | `204`, a CORS preflight answer for the asking origin (ADR 0058) |

Without a bearer token the gateway answers `401` with `WWW-Authenticate: Bearer resource_metadata="https://mcp.admetos.org/.well-known/oauth-protected-resource/<slug>", scope="…"`. A token that fails verification gets `401` with `error="invalid_token"`; a valid token for another org gets `403`.

Default methods: `initialize`, `ping`, `tools/list`, `tools/call`. Notifications get `202`. Batches are refused (`-32600`), anything else is `-32601`. The gateway keeps no session.

**Optional per-request tools profile (proposed ADR 0079).** `MCP_TOOL_REVISION=2026-07-28` on an isolated Worker, or `mcp: mcp20260728` in `createGateway`, additionally accepts `server/discover`, `tools/list` and `tools/call` with per-request metadata and mandatory header mirrors. All three handshake revisions keep the established behavior. CORS also permits `Mcp-Method` and `Mcp-Name` when enabled. The gateway translates its three reserved error numbers to positive values on this path and wraps forwarded application RPC errors in `32032`. See [MCP revisions](../sdk/v1/mcp.md) for exact fields, supported features and rollback. Production defaults are unchanged.

**Browsers and clients (ADR 0058).** A request with an `Origin` header that is not an http or https origin (`null`, a path, another scheme; `acceptableOrigin`) is refused with `403` before the token is read. Any web origin may call: every answer to one carries `Access-Control-Allow-Origin` with that origin, `Vary: Origin` and `Access-Control-Expose-Headers: www-authenticate, mcp-session-id, mcp-protocol-version`, and never `Access-Control-Allow-Credentials`, because a call is authorized by its bearer token alone and the gateway reads no cookie. `initialize` speaks `MCP_PROTOCOL_VERSIONS` (2025-11-25, 2025-06-18, 2025-03-26) and answers the version asked for when it is one of them. On the default endpoint a request whose `MCP-Protocol-Version` header names any other version gets `400` with `-32600` and a message naming the versions and `initialize`: deliberately not the handshake-free revision's `-32022`, so a client of that revision falls back to `initialize`. Accounts answers CORS the same way (any web origin, no credentials) on its two discovery documents, `/.well-known/jwks.json`, `/oauth2/register`, `/oauth2/token` and `/oauth2/revoke`, and on nothing that reads a cookie. Which clients this has been checked against, and how: `CLIENT_PROFILES` in the conformance kit and `e2e/test/mcp-clients.test.ts`.

## Gateway tokens

`aud` = `urn:admetos:mcp` (`MCP_AUDIENCE`). Never an app's audience; no app accepts one (conformance check `mcp.gateway-token-refused`).

**People.** The MCP client registers at `POST /oauth2/register` (RFC 7591, advertised as `registration_endpoint`). Accounts keeps only `client_name` (default "MCP client", at most 100 characters) and `redirect_uris` (1 to 10) and forces the rest: public client (`token_endpoint_auth_method: none`), `authorization_code` and `refresh_token` grants, linked to `MCP_AUDIENCE` alone, scopes `MCP_CLIENT_SCOPES`, never first party. At most 20 registrations an hour per IP. The client then runs the code flow with PKCE S256 and `resource=https://mcp.admetos.org/<slug>`: Accounts maps the resource to `MCP_AUDIENCE` and the slug to `org_hint`. The consent page names the client and the host it returns to. A self-registered client is never drawn as an app on Admetos, and a name that reads as Admetos, an app on Admetos or a registered first-party client (compared case-, width- and punctuation-blind) is shown as "MCP client". A refresh keeps the gateway audience; an MCP client can ask for no other.

**People, by a metadata document (ADR 0058).** A client may instead use an https URL with a path as its `client_id` (advertised as `client_id_metadata_document_supported`). Accounts fetches it through the guarded fetch (https, public addresses, no redirects), within 5 seconds and 5 KB, caches it by ETag for its `max-age` (5 minutes to a day, an hour without one) and revalidates with `If-None-Match`. The document's `client_id` must equal its URL; it may not ask for a secret; Accounts keeps `client_name` and 1 to 10 `redirect_uris` and forces the rest as for a registered client. A known client survives an unreadable document for a day after its last good read; a new one is `invalid_client`. Accounts advertises `authorization_response_iss_parameter_supported: true` and puts `iss` on every authorization response (RFC 9207), which is what gives ChatGPT its stable callback.

**People, by an access key (ADR 0059).** For a client that takes only a pasted Authorization header (Grok). A person mints a key at `/mcp-keys` for one workspace, with scopes from `MCP_ACCESS_KEY_SCOPES` and an expiry of at most 90 days; the key (`amk_` and 40 base62 characters, `isMcpAccessKey`) is shown once and stored as its SHA-256. The gateway trades a bearer of that shape on every request at `/oauth2/token` with `grant_type=urn:admetos:params:oauth:grant-type:mcp-access-key&access_key=<key>`, authenticated as its own client, for a gateway token with `client_id` `admetos-access-key`, `key` the key's id, the key's scopes and at most five minutes, never past the key, and uses only that token from there. A key is refused once revoked, expired, when the person is no longer a member, or when the membership's version differs from the one it was minted at; the catalog and the exchange check the key again for such a token. Every trade is audited (`mcp_key.used`, `mcp_key.refused`).

**The agent layer, as a person.** A specialist a person summoned reads as that person with a gateway token refreshed from the person's dock session: `client_id` and `app` `agents`, scope `context:read` alone (ADR 0027, decision 7; `specs/tokens.md`, "Agent layer tokens"). In place of the MCP client and consent checks, the catalog and exchange require the token's Accounts session to exist and the dock session's refresh token to be unrevoked and bound to the gateway.

**Agents.** Govern uses the agent grant (`specs/tokens.md`, "Agent tokens") with `resource=urn:admetos:mcp`. Every ADR 0011 check applies. Scopes: the union, over the org's installed apps, of each app's `auth.agents.scopes` ∩ its installation, narrowed by `scope`; nothing left is `invalid_scope`.

## Catalog

`GET /mcp/apps` at Accounts with `Authorization: Bearer <gateway token>` returns `{ org: { id, slug, name }, apps: [{ id, name, mcp, scopes, tools, catalogBinding, installationBinding }] }`. An active installation needs an MCP endpoint and at least one effective scope for this caller. An invalid subject or inactive membership or agent yields `401 invalid_token`. Treat both bindings as opaque equality checks. The installation binding covers the workspace, app, endpoint, installation lifetime and effective pinned declarations. The catalog binding also covers principal, client, role, membership version, teams and effective scopes. See [ADR 0080](../adr/0080-gateway-approval-continuity.md) for canonical inputs and rollout.

A caller that knows the product can add `?app=<id>` to `GET /mcp/apps`. A repeated or invalid id returns `400 invalid_request` after authentication. A valid selector returns the same org and at most that product, with an empty list when it is absent or inaccessible. The gateway checks the id again so an older directory that ignores the parameter cannot select another product. An unfiltered request reads installations in ordered chunks. Neither form grants access.

## Token exchange

```
POST /oauth2/token            (HTTP Basic: the gateway's web client id and secret)
grant_type=urn:ietf:params:oauth:grant-type:token-exchange
&subject_token=<gateway token>&subject_token_type=urn:ietf:params:oauth:token-type:access_token
&resource=urn:admetos:app:<id>[&scope=…]
&admetos_catalog_binding=<catalogBinding>
```

`resource=urn:admetos:events` instead asks for the gateway's graph token: the same client and subject checks, then `events:read` only, and only when the subject holds it (`invalid_scope` otherwise, or when `scope` asks for anything else). The token is `sub`, `client_id` and `app` `mcp`, `org` the subject's org with role `app`, `exp` no later than the subject's and at most 300 s.

| refusal | when |
|---|---|
| `invalid_client` | wrong secret |
| `unauthorized_client` | any client but the first-party `mcp` web client |
| `invalid_request` | no subject token, another subject token type, an `actor_token`, or a `requested_token_type` other than an access token |
| `invalid_grant` | subject token invalid, expired, not `MCP_AUDIENCE`, or its person is no longer a verified member (its agent no longer active, bound to the org, or Govern no longer installed with `agents:act`; from the agent layer, its dock session ended or carries more than `context:read`) |
| `invalid_target` | `resource` neither one app audience nor `urn:admetos:events`, the app not installed in the org, or (agents) the app declares no `auth.agents`, or the supplied catalog binding differs from Accounts' current grant |
| `invalid_scope` | `scope` asks for more than is left, or nothing is left |

Accounts returns `access_token`, `issued_token_type` (access token), `token_type: Bearer`, `expires_in` and `scope`. The token has one app audience, no `sid` or refresh token and a lifetime bounded by both the subject and 300 seconds. The subject's scopes intersect the installation grant and, for an agent, the app's agent scopes. The current gateway sends `admetos_catalog_binding` for a product and requires its echo and an exact scope-set match. Accounts accepts legacy exchanges without this precondition during the server-first upgrade. A binding alone gives no access.

- A person's token: `sub` the user, `client_id` the MCP client, `org` the current membership and role, `app` the app.
- An agent's token: exactly the ADR 0011 agent token (`sub` `agent:<id>`, `client_id` and `app` Govern's, `org.role` `agent`, `agent` `{ id, name }`).

SDK: `exchangeToken()` in `@admetos/sdk/auth`.

## Tools

Every installed product together offers hundreds of tools, more than any model chooses well from in one list. So one connection gets nine tools that work with every product, whatever is installed:

| tool | what |
|---|---|
| `admetos_search` `{query?, app?, limit?}` | Tools of every installed app ranked by the intent in `query` (words matched against name, title, description, argument names and app, with stemming and a few verb synonyms), up to `limit` (1 to 25, default 8): `{tools: [{name, app, title?, description, arguments, readOnly?}], matches, unavailable?}`. `arguments` lists argument names, `?` marking optional ones. `app` alone lists that app's tools; neither lists the installed apps. |
| `admetos_describe` `{name}` | One tool's full definition (description, `inputSchema`, annotations) under its federated name. |
| `admetos_call` `{name, arguments}` | Calls `<app>_<tool>` exactly as a direct `tools/call` does (same permitted-list check, exchange and app), and returns that tool's result. Refusals and an app's JSON-RPC errors come back as `isError` results. Annotated `destructiveHint: true` and `openWorldHint: true`: it can run any tool, so a client asks before it. |
| `admetos_object` `{urn}` | The record's card from the shared graph: `{urn, app, kind, card, url, updated}`, `url` = `<issuer>/l/<urn>`. |
| `admetos_related` `{urn, direction?, limit?, cursor?}` | The record's outgoing and incoming links, each `{rel, urn, card or is/title, url}`, with `next` cursors (`o.…`, `i.…`) that continue one direction. |
| `admetos_brief` `{urn}` | Everything the workspace knows about a record (ADR 0067), from the Graph: `{urn, id, url, card, alsoKnownAs, neighbours: [{urn, depth, card, url}], links: [[from, rel, to]], recent: [{type, time, actor}], openClaims: [{urn, title, due?}], truncated?}`. `id` is the record's node: the canonical URN of the records joined by `same_as`. Neighbours go two links out, at most 60. The answer is held under 16,000 characters of JSON by dropping the farthest neighbours first, then the oldest events; the record, its other names and its open claims always stay, and `truncated` says something was left out. Annotated read-only. |
| `admetos_fitness` `{urn?, days?, limit?}` | An agent's track record from the fitness ledger (ADR 0068). With `urn` (any record of the agent): the bus's `AgentFitness` entry plus `url`; not an agent answers so. Without: `{days, agents: [{id, title, url, score, state, graded, calibration, claims, verification, spend, costPerHeld}], truncated?}`, ranked, `limit` 1 to 50 (default 10). `days` 1 to 365 (default 30). Annotated read-only. |
| `admetos_approval` `{id}` | A call held for approval (see "Approvals"), followed by its handle: where it stands, and once it is approved, its one run and result. |
| `admetos_undo` `{call}` | Takes back a call by the journal id its result named (see "Journal and undo"): the caller's own, or an agent's for an org owner or admin or the agent's owner. Reads the record back first and refuses if it changed; otherwise runs the inverse once, through policy and approval, or says why a person must. |

Results carry `structuredContent` and the same JSON as text. `initialize` returns `instructions` saying how the nine fit together. A client that wants everything connects to `/<slug>/all`: its `tools/list` is the nine core tools then every federated tool, 100 per page with `nextCursor` (MCP pagination). At either address `tools/call` takes a core tool or any `<app>_<tool>`. The same token works at both: Accounts maps any resource on the gateway's origin to `MCP_AUDIENCE` and the first path segment to the org.

**The graph.** `admetos_object`, `admetos_related`, `admetos_brief` and `admetos_fitness` read the event bus's shared graph (`specs/events.md`, "Shared graph"), configured by `EVENTS_URL`. For each call the gateway exchanges the caller's token at Accounts with `resource=urn:admetos:events` (see Token exchange) for a 5-minute token that speaks for the gateway (`sub` and `app` `mcp`, `org.role` `app`) with `events:read` alone, issued only when the caller's own token holds `events:read`. A person's MCP client normally does; an agent does when an installed app grants agents `events:read`. Without it the tools answer that the connection may not read the graph. The caller's token still goes only to Accounts.

Accounts checks the agent's original scope **and** the current union of agent grants in that workspace at every Graph exchange. Removing the last such grant blocks a later exchange even if the gateway credential is still valid. Installing another app cannot add a scope missing from that credential. An exchange is a point-in-time check. The bus token already issued to the gateway may still work until its expiry. Use a fresh exchange on every read and discard that token afterwards.

The gateway requests the smaller `related` and `brief` views from Events when applicable. On the two brief reads it requires matching root names before combining the separate responses. A cut keeps the requested name, including when the display identity is different. Read budgets apply to actual streamed UTF-8 bytes. Each Graph answer is limited to 1 MiB and each downstream app reply to 4 MiB. An abort or unreadable response after an app call can still mean the app acted. See the [workspace Graph SDK](../sdk/v1/shared.md) for identity, labels and the independent host context allowance.

## Federation

The optional [catalog observation v1](../sdk/v1/discovery.md) uses `com.admetos/catalog` under `initialize.result.capabilities.experimental`, `params._meta` and `result._meta` for `admetos_describe`. The ordinary argument remains the first selected name, qualified by its app. Use the strict `CatalogSelection` and `CatalogObservation` schemas. The digest covers exactly the selected local descriptors on one scope-filtered downstream page. This page may be cached. There is no current authorization or policy assertion.

For a listing (`tools/list` at `/<slug>/all`, `admetos_search`, `admetos_describe`) the gateway reads the catalog, then for each app exchanges the caller's token, initializes an MCP session at `mcp.url` with the exchanged token, and lists its tools (at most 10 pages). Local names must fit `^[A-Za-z0-9_.-]{1,128}$`. Tool names become `<app>_<tool>`. A federated name longer than 64 characters, or with any character outside `[A-Za-z0-9_-]`, is left off `tools/list` at `/<slug>/all` (`CLIENT_TOOL_NAME`, logged as `mcp.tool_name_unlisted`), because Claude and ChatGPT refuse a whole list over one such name; `admetos_search` still finds it and `admetos_call` still runs it. A tool that names required scopes in `_meta["com.admetos/scopes"]` is kept only if the downstream token carries all of them. Filtered listings may be reused for 30 seconds within a caller and catalog binding. Sessions have a separate key including the subject token digest, endpoint and binding. Reuse lasts at most 30 seconds by default and stops at least 30 seconds before exchange expiry. A short-lived grant may still serve its initial request while live.

For `tools/call` with `<app>_<tool>` or `admetos_call` the gateway resolves the app from the current catalog, checks the permitted tool list and uses a matching live session or opens one with a bound exchange. It checks the grant lifetime before downstream requests. App JSON-RPC errors pass through validation and scrubbing. The session and listing caches retain no tool results. See Approvals for the separate, durable result policy.

**Scrub answers before disclosure.** The gateway removes known caller and downstream credentials in supported forms from product results and errors, and filters credential-shaped values (`scrubJson` in `@admetos/contracts`). The successful answer of an explicitly installed `credential: true` tool can carry a newly issued credential. It still loses known service and caller credentials. Failure replies never receive that exception. The gateway scrubs graph replies and reserves its control metadata. It can log `mcp.result_scrubbed` and a count, never the removed value. Do not log arbitrary error messages or assume these checks detect every secret. See ADRs 0075 and 0080.

**A call that left and got no answer is indeterminate, not unavailable (ADR 0038).** When the token exchange, the session or the listing fails, or the app turns the call away (a redirect, or a 4xx other than 408), the tool result is "`<App>` is unavailable right now. Nothing was run." When the `tools/call` was sent and no usable answer came back (the deadline passed, the connection dropped, a 5xx or 408, an unreadable reply), a read stays "`<App>` is unavailable right now." and any other effect (from the installed declaration; an undeclared tool counts as destructive) answers `isError: true`, `structuredContent` `IndeterminateCall` `{status: "indeterminate", tool, effect, argumentsHash, traceId}` and `_meta["com.admetos/indeterminate"]: true`, with one sentence telling the caller not to repeat the call until a read shows whether it took effect. The gateway never retries it. Logged as `mcp.call_indeterminate` with org, app, tool, effect, principal kind, arguments hash and trace id. Clients recognise it with `isIndeterminate` from `@admetos/contracts`.

**SDK error metadata.** For an installed tool with `outputSchema` and `_meta["com.admetos/tool-error"]` equal to `1`, the gateway puts tool error details in result `_meta["com.admetos/tool-error"]` and omits `structuredContent`. This includes `IndeterminateCall` and the `PendingApproval` below. The gateway keeps `isError`, text, pending and indeterminate markers. Use `toolErrorDetails` from `@admetos/contracts` for both forms and validate the payload. JSON-RPC errors are unchanged. See the [protocol](../sdk/v1/protocol.md) and [adoption order](../sdk/v1/versions.md).

The inbound token goes only to Accounts. Redirects from apps and the bus are refused. The gateway checks each product destination through `guardedFetch` (`@admetos/sdk/ssrf`, ADR 0028). Any private, loopback, link-local or metadata address makes that request unavailable. Enforce independent egress controls. Default deadlines include 5 seconds for Accounts, 8 per listing, 16 for the workspace traversal after Accounts, 30 per call and 5 per graph read. Invalid or ambiguous JSON or reply envelopes fail closed. Bound inbound messages and individual downstream responses at 4 MiB. A failed product listing can leave other products available. A traversal that crosses its aggregate budget fails explicitly. [Discovery limits](../sdk/v1/discovery.md) cover ten pages per product, six concurrent lookups, 512 products, 16,384 visible tools, 8 MiB of combined listings and the separate cache budgets.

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

The request is `PolicyRequest` (`@admetos/contracts`): the principal from the verified token (a person's `sub` or the agent's id, org, role, sorted scopes, and the delegation chain: for a person the MCP client then each `act` hop), the action from the tool's declaration as the org's installation pinned it (`specs/app-manifest.md`, `mcp.tools`; ADR 0026): for each pinned tool the stricter of the pin and the app's current declaration, and a tool the pin does not hold (added since install, or installed before pins) is undeclared, and the trace id. The arguments are sent as `argumentsHash`, `sha256:` of their canonical JSON, plus what the declaration lets the decision point read (ADR 0031 decision 2): `facts`, an array of `{name, type, value}`: each declared fact read from its top-level argument and kept only when it holds one value of the fact's type (`urn`, `id`, `domain` (also the domain of an email address), a declared `enum` value; `count` and `amount` a non-negative integer; at most 256 bytes); an argument holding a list gives a fact only when every item gives the same value, and `cardinality` `{records?, recipients?}`, read from the declared cardinality (a tool that changes something and declares no records changes 1; never on a read). A value that is missing, ill-typed or over its `max` is left out, never guessed; a policy that needs it fails closed. Facts go to the decision point and the org's own receipts and audit only, never onto an event (`callFacts`, `callCardinality`). A tool the manifest does not declare is `destructive`, irreversible, `declared: false`. An environment taken from an argument that is missing or unknown is `production`; a target that is not a URN of this app is dropped.

Floor rules, applied by the decision point whatever the org's policies say: an agent-driven call (the principal or any hop is an agent) that changes something in `production` is denied (`floor.agent_production_write`); an agent-driven irreversible call needs two approvals (`floor.irreversible_two_agents`); a change to `auth`, `billing` or `secrets` needs one admin person's approval (`floor.sensitive_human_approval`).

| answer | what the client gets |
|---|---|
| `allow` | the app's result |
| `deny` | JSON-RPC error `-32030`, `Refused by policy (<codes>). Nothing was run.`, `data` `{decision, reasons, receipt, traceId}` |
| `require_approval` | a tool result, `isError: true`, `structuredContent` a `PendingApproval` `{status: "pending_approval", tool, reasons, obligations, argumentsHash, receipt, traceId, approval: {id, url, expiresAt}}`, `_meta["com.admetos/pending"]: true`; the call is held, nothing runs (see "Approvals") |
| no answer | JSON-RPC error `-32031`, reason `policy.unavailable`: the decision point was not configured, took over 1.5 s, answered anything but a 200 decision for this trace; reason `approval.unavailable` when the call needed approval and could not be held (arguments over 64 KiB of canonical JSON, or Govern did not take the approval) |

```json
{ "jsonrpc": "2.0", "id": 9, "error": { "code": -32030, "message": "Refused by policy (floor.agent_production_write). Nothing was run.", "data": { "decision": "deny", "reasons": [{ "code": "floor.agent_production_write" }], "receipt": { "id": "pdr_...", "at": "2026-12-07T10:00:00.000Z" }, "traceId": "4bf92f3577b34da6a3ce929d0e0e4736" } } }
```

On a call it lets through (an `allow`, or a held call run after its re-check), the gateway sends the app the receipt id of the decision that allowed it, in the `admetos-receipt-id` header (`RECEIPT_ID_HEADER`) of that `tools/call` request only, never on the session's `initialize` or `tools/list`. Only an id of the `ReceiptId` shape (`[A-Za-z0-9._~:-]`, 1 to 100) is sent. It lets the app name the receipt on what it records about the call (a claim's `receiptId`, ADR 0030). It is a reference, not a credential: the app checks its shape, may record it, and never authorizes anything on it, since anyone who can call the app directly can set it.

Decisions are reused for an identical request (principal, scopes, chain, tool, facts and arguments hash, the mandate named, and whether a taint label is present) for at most the decision's `maxAgeSeconds` and at most 10 s for `allow`, 5 s for `deny`, never for `require_approval`. Each answer logs `mcp.policy_decision` (org, app, tool, principal kind, agent id, decision, reason codes, receipt, whether cached); each failure logs `mcp.policy_unavailable` with `failed: "closed"`.

### Taint labels and mandates

ADR 0040. Whenever an app answers a federated call (a result or the app's own JSON-RPC error, direct or a held call's run) for a tool whose effective declaration does not say `output: "trusted"` (an undeclared tool, or one that says nothing, counts as untrusted; `toolOutput`), the gateway labels the principal chain before the answer is returned: `{since, app, tool}`, `since` the time of that answer. The chain is the key, `[org, kind, id, delegation]` (`taintKey`), not an MCP session id, so a new session or a new token for the same principal does not shed it; a newer label replaces an older, never the reverse. Every later policy request from that chain carries the label as `context.taint`. Nothing the caller sends sets or clears it. The labels live in the `TaintLabelStore` Durable Object (binding `TAINT`), one per chain, deleted by an alarm 24 hours after the last label (the longest window an org may set); unbound, a bare local run keeps them per isolate. If the label cannot be read the call is refused as `policy.unavailable`; if it cannot be written the answer is withheld: the caller gets `isError: true` and "The call to <App> ran, but its answer was withheld…", a held call is recorded as run without its result, and `mcp.taint_unrecorded` is logged. An answer it labelled carries the label it recorded as `_meta["com.admetos/untrusted-output"]` (`UNTRUSTED_OUTPUT_META`, ADR 0077), so a caller that keeps state, such as a resident, can carry it too; an app's own JSON-RPC error from such a tool carries it in `error.data._meta` (data that is not an object is kept as `data.value`), and a held call's error result in its `_meta`. Any value an app put there is removed, a trusted answer carries none, and neither do the gateway's own refusals. Every app error goes through one helper (`appFailure`): opening the call's session, reopening it, the forwarded call and a held call's run all label, scrub and mark it the same way. Only an app's JSON-RPC reply makes such an error; Accounts' token exchange and the gateway's own refusals never do. A read of the workspace graph (`admetos_object`, `admetos_related`, `admetos_brief`, `admetos_fitness`, directly or through `admetos_call`) is labelled the same way, as `{since, app: "admetos", tool}`: the cards, titles and link hints it returns were written by products, often from text that came from outside the org. If that label cannot be written the graph's answer is withheld and `mcp.taint_unrecorded` is logged; a refusal the gateway makes itself (no scope, no record) is not labelled.

Compatibility: external MCP clients now see an app error's `error.data` as an object with `_meta` added (`{..., _meta: {"com.admetos/untrusted-output": {since, app, tool}}}`) whenever the tool is not declared trusted, including errors that had no `data` before. Data that was not an object is boxed as `{value, _meta}`. Results gain `_meta["com.admetos/untrusted-output"]` the same way. Clients that compare an answer exactly need to allow for it.

The decision point decides whether the label still counts: inside the org's window (default 15 minutes, `TAINT_DEFAULT_WINDOW_SECONDS`; 1 minute to 24 hours) the floor holds an agent-driven call that is `external` or `destructive`, or touches `auth` or `secrets` whatever its effect, for one person's approval (`taint.untrusted_input`), unless a mandate covers it.

An agent names a mandate in `params._meta["com.admetos/mandate"]` (`MANDATE_META`), or `mandate` in `admetos_call`'s arguments; the gateway checks only its shape (`mnd_` and 26 characters, else `-32602`) and sends it as `context.mandate`. Govern checks the grant, the grantee, the scope, the expiry and the budget; a mandate that does not cover the call changes nothing and the reason `mandate.unusable` names the limit that failed.

The decision point is Govern, `POST <POLICY_URL>/api/v2/enforce` with `Authorization: Bearer <service token>`, the request as JSON and the request's `traceparent`; redirects are not followed. Govern evaluates the floor in Cedar, then the bound workspace's own policies, records a signed receipt, and answers `PolicyDecision`. Tests and the offline demo use `memoryPolicy` (the floor in process).

The service token (ADR 0026; `specs/tokens.md`, "Policy service token") is a client credentials token of the gateway's own client (`MCP_CLIENT_ID`, `MCP_CLIENT_SECRET`) for `resource=urn:admetos:policy`, `scope=policy:decide`, cached until 30 s before it expires. `POLICY_SECRET`, a fixed bearer of at least 32 characters, is a development fallback only: the gateway logs a warning when it is set, and Govern does not accept it in production.

## Approvals

A `require_approval` decision never invokes the app directly. Approval permits a later attempt subject to current authority. See ADRs 0026 and 0080.

1. **Hold.** The gateway stores the caller, grant and descriptor bindings, selected tool, canonical input and its hash, request, receipt, obligations, trace id and optional operation key under a new `apr_` handle in `HELD_CALLS`. It opens `POST <POLICY_URL>/api/v2/approvals` with `{handle, request, obligations, receipt, expiresAt}` and the service token. The default hold lasts 24 hours. Missing waitpoint support, detected credential-like input or arguments over 64 KiB return `PendingApproval` without a handle. A refused storage or open operation can return `-32031` and `approval.unavailable`. Neither response authorizes dispatch. A successful hold includes `approval.url` under `/<slug>/approvals/<handle>`.
2. **Ask.** Govern publishes `com.admetos.govern.call_approval.requested`: a `work` card "Approve `<tool>` in `<app>`", due at the expiry, with `approvalsRequired`, the requester and the arguments hash, never the arguments. Operate turns it into a task in the workspace's Inbox that waits on that many different people's approval.
3. **Answer.** Govern counts Operate's `task.approved` (a yes) and `task.completed` (`done` a yes, `canceled` a no) from a person on a task linked `from` the call approval. The requester and its delegation chain never count, an agent never stands in for a person, an admin obligation needs an admin or owner, one refusal ends it. Govern publishes `call_approval.decided` (`approved`, `denied`, `expired`).
4. **Run.** Only an authorized follow (`admetos_approval {id}` or the associated undo) can claim the run. Require the same caller, workspace, delegation and live catalog binding even for a retained answer. Validate the recorded decision, expiry, votes, input and receipt context. Rerun policy with `context.approval` set to the handle and no cache. New obligations must be satisfied, and the actual tool descriptor in a fresh product session must still match. Claim the held state atomically. Settle against the same claim generation. A subsequent explicit follow can classify a stopped run after the call timeout plus five seconds as `interrupted`. Keep a possible effect out of automatic retries.
5. **Report.** Commit the terminal outcome together with its pending report, erase the input and operation key, and send `POST /api/v2/approvals/<handle>/outcome` to Govern. Govern must accept identical repeats. An authorized follow or a production SQLite alarm can retry this message without dispatching the business operation. Automatic delivery has ten attempts including the first, bounded by deletion seven days after hold expiry. The alarm requires production service authentication. See [operations](../sdk/v1/assurance.md) for reconciliation after the cap or retention deadline.

`GET /<slug>/approvals/<handle>/status` returns [approval observation v1](../../schemas/approval-observation.v1.schema.json). The older bare GET now gives the same projection. The `/record` suffix gives a narrower [record binding](../sdk/v1/approvals.md) for edit reconciliation. None dispatches, settles a stopped runner or retries a report. Missing and inaccessible handles share a 404. Explicit `admetos_approval` identifies gateway status with `_meta["com.admetos/approval-status"] = 1`. It may return an ordinary retained app result up to 256 KiB. Newly issued credentials are disclosed only to the successful first caller. Never infer completion or permission from arbitrary product output.

| status | meaning |
|---|---|
| `pending` | waiting for approval; nothing ran |
| `approved`, `running` | approved and not run yet, or running now |
| `executed`, `failed` | Terminal gateway outcome. A digest does not imply that the result is available. Reconcile the product receipt before another action. |
| `unavailable`, `ended` | Check the service or contact an operator before acting. |
| `denied`, `expired` | refused or lapsed; nothing ran (`isError`) |
| `policy_denied`, `policy_changed`, `mismatch`, `app_unavailable`, `unknown` | not run: the policy now refuses it or asks for approvals not given, the arguments no longer match, the app is gone, or Govern has no record (`isError`) |
| `interrupted` | the run started and never reported back; it is not run again (`isError`). A run that left and got no usable answer is recorded the same way, reported to Govern as `failed` with reason `interrupted`, and every later follow answers the `IndeterminateCall` result (ADR 0038). A run the app turned away (a redirect, or a 4xx other than 408) is released instead and stays `approved`, so the next follow may run it |

The three events carry ADR 0024 lineage: `correlationid` the requested event's id, `causationid` the event that led to each, `hopcount` 0, 1, 2, `idempotencykey`, and the call's trace in `traceparent`. Gateway log lines: `mcp.call_held`, `mcp.held_call_ran`, `mcp.held_call_ended`, and `mcp.hold_unavailable`, `mcp.waitpoint_unavailable`, `mcp.approvals_unavailable` for failures, each with the org, handle or receipt and trace id; never arguments.

## Journal and undo

Decision: ADR 0032. When an app answers a call whose tool declares a `compensation` (and the call is not an error), the gateway builds the inverse from the call's arguments and its `structuredContent` and puts it on the result under `_meta["com.admetos/compensation"]`. It is `"manual"` when the tool says so, when a pointer names nothing (`mcp.compensation_unresolved` logs the pointer), when the app's `tools/list` does not serve the inverse to this caller (it runs as the caller and no one else), or when it is over 16 KiB. When the tool also declares `observe`, the observing call is built the same way, with each field the call wrote (the declared `fields`, or else each argument under its own name) kept as the SHA-256 of its canonical JSON, never the value; an observe pointer that names nothing makes the entry `manual` (`unresolved`). The call is then journaled in the `JOURNAL` Durable Object (`JournalEntryStore`, one object per entry, deleted 30 days after the call): caller, app, tool, trace id, receipt id, the built inverse or why there is none, and the observe with its field hashes. Its id, `jrn_` and 26 characters, goes on the result under `_meta["com.admetos/journal"]`. A journal that cannot be written loses only the way back; the call's answer stands and `mcp.journal_unavailable` names the trace. Both keys are the gateway's; an app's own are removed.

`admetos_undo {call}` takes one entry back. The principal that made the call can. So can a person who is an org owner or admin, or who owns the agent, for an agent's call: the request carries `context.compensates` `{call, principal}` naming the entry and who made it, and the floor's `floor.undo_for_another` (`floorRules` in `@admetos/contracts`, evaluated by Govern in Cedar with its agent registry for ownership) denies anyone else, a person's call to anyone but that person, and any agent taking back another's. Another agent is told no such call exists. The inverse always runs as whoever asks, with their own token and reach; it is never run as the principal that made the call. A `manual` entry is refused with its reason (`declared_manual`, `not_served`, `unresolved`, `too_large`, `unchecked`) and status `cannot_be_taken_back`. Before the inverse is asked for (and before a held one is followed), the record is read back with the entry's observing call, as the asker, put to the decision point as a read (anything but `allow` refuses the undo, and nothing is held), and never shown to them, so it labels no one (ADR 0040). If any field the call wrote no longer hashes to what the call left, or the read is an error (the record is gone), undo answers `status: "changed_since"` with `fields`, the pointers that moved (never their values), logs `mcp.compensation_conflict`, and runs nothing; the entry stays as it was, so undo can be asked again once the record is put back. An app that cannot be reached for the read is "try again". When the tool's `observe` declares `precondition: "etag"`, the read's `com.admetos/etag` (a strong entity tag) is sent with the inverse as `_meta["com.admetos/if-match"]`; an app that finds the record moved runs nothing and answers `precondition_failed`, and undo answers `changed_since` with empty `fields`, the entry released as it was. Connections passes the tag to its direct connectors as `If-Match` on a write and maps HTTP 412. A tool with an inverse but no `observe` is journaled `manual` (`unchecked`) and refused, since nothing could see later work. A declared field the call's own result does not hold is journaled `manual` (`unresolved`, naming the pointer), so the check never compares less than its declaration. Otherwise the inverse goes to the decision point like any call (`admetos_undo` adds no authority): a denial changes nothing and undo may be asked again; `require_approval` holds the inverse as any call is held (see "Approvals"), the entry records the handle, and a later `admetos_undo` follows that approval, so asking again never opens a second one; `allow` claims the entry (`recorded` to `compensating`, once) and runs the inverse with the journal id as its idempotency key. An inverse that never reached the app is released for another try; one the app refused, or one that left with no usable answer, is `failed` and is not tried again; one that ran is `compensated`. Every later `admetos_undo` answers `structuredContent` `{call, status, tool, inverse?, manual?, approval?, reason?, by?, traceId, at}`, `by` naming who ran the inverse. The entry records it (`undoneBy`), the decision point's receipt names the request with `compensates`, and `mcp.call_compensated` logs `by` and `of`.

The current preview binds a journal entry to its installation. A direct claim must still find the recorded entry without a competing reservation. For a held inverse both the approval handle and the journal id lead through the same journal checks. Require the same approval, target, arguments, operation key and any mandatory strong ETag before dispatch. A missing validator cannot downgrade a conditional write. If the held call finished first, repair the journal from that terminal outcome. No repair can rerun the inverse. See [ADR 0080](../adr/0080-gateway-approval-continuity.md).

**`call.compensated`.** When an inverse has run (compensated or failed), the gateway publishes `com.admetos.mcp.call.compensated` on the bus as a platform publisher (source `adm://mcp`, `actortype: system`, `actorid: mcp`; its first-party client's machine token, `events:publish`, `EVENTS_URL`), subject `urn:admetos:mcp:call:<jrn>`, data `CallCompensatedData`: `org, call, app, tool, inverse, outcome, reason?, of, by, receipt?`, ids only. The event id is derived from the journal id and the idempotency key is the journal id, so a resend is the same event. A bus that cannot take it leaves the entry `eventPending`, logged `mcp.event_unpublished`. The entry's own Durable Object then retries from its alarm, 30 s after the inverse ended and doubling to at most an hour, up to 10 tries (about four and a half hours) and never past the entry's expiry; it logs `mcp.event_abandoned` when it stops, and the next `admetos_undo` of that entry still tries once more. Both senders build the same event, so the bus keeps one.

Not yet built: undo by trace or by agent and time range, the `compensate` effect (ADR 0032 decision 2), and undo started by an org policy on a breach.

## Autonomy meters

What agents ask of the gateway and what that asks of people, counted per org per UTC day (`apps/mcp/src/autonomy.ts`; frontier F5's baseline). The meters only observe: no count is read on a call's path, nothing they count holds or refuses a call, and a gateway without them (`METERS` unset) behaves the same.

Only calls by agents are counted. For each federated call put to the policy decision point:

| counted | how |
|---|---|
| calls, changes | every agent call; changes are those whose declared effect is not `read` (an undeclared tool is `destructive`) |
| named their record | the tool declares `target` and the argument held a URN of this app (the `target` the policy request carries) |
| can be undone | a change whose tool declares `compensation` as an inverse tool (ADR 0032) that the app serves to the caller (its `tools/list` for that principal); the inverse runs as that principal only, so one it is not served counts as `manual` (`compensationFor`). `manual`, `none` and nothing are not |
| decisions | `allow`, `deny`, `require_approval` (held), and refused for want of a decision |
| decisions asked of people | on a held call whose approval was opened at Govern: the sum of its approval obligations' `count` where people may approve |
| answered, answer time | once per held call, when it leaves `held`: approved (counted by the poll that claims the run) or denied (counted by the poll that ends it), timed from the hold to Govern's `decidedAt`, in five buckets: under a minute, 1 to 10 minutes, 10 minutes to an hour, 1 to 24 hours, over a day |
| lapsed | a held call that expired before it ran, counted by the poll that ends it |

Per agent per day: calls, and for changes that go through (allowed, or held and then run) the records touched (the declared `cardinality.records`: a number, or an argument's array length or integer value, at most its `max` and 100,000; else one per call), sends (an external call's `cardinality.recipients`, else one) and deletes (destructive calls). A declaration this build cannot read counts one, never zero.

**Shadow budgets.** Default per-agent, per-day budgets of 500 records, 200 sends and 50 deletes (`DEFAULT_SHADOW_BUDGET`, frontier F5's starting values). A call that would pass one is logged as `mcp.budget_shadow` `{org, agent, app, tool, budgets, used, call, limit, enforced: false}`, counted as a shadow hold for the org and the agent, and runs as it would have anyway. The total an isolate checks against is the fleet's as of its last flush plus its own since, so it can lag by one flush.

**Storage.** D1 (`METERS`, database `admetos-mcp`, `apps/mcp/migrations/`): `autonomy_daily` per org and day, `autonomy_agent_daily` per org, day and agent, every column a count. Counts accumulate in memory per isolate; after a response, when 10 s have passed since the last flush (or 500 calls are waiting, at most once a second), one D1 batch upserts the deltas: one row per org and day and one per agent and day touched, at most 100 rows a flush, the rest in the next. A failed flush keeps its deltas for the next one and logs `mcp.meters_unavailable`; past 10,000 keys waiting, new keys are dropped and `mcp.meters_dropped` says how many. An isolate evicted before it flushes loses at most that window, so the numbers are a floor. Rows older than 400 days are deleted 200 at a time, at most once an hour per isolate.

**Reading.** The console's Autonomy report (`specs/console.md`, "Autonomy") asks over a service binding to the gateway's named entrypoint `AutonomyReports` (`report(orgId, days)`, 1 to 90 days, today included), which has no URL; Accounts decides who may see which org's report. Nothing else reads the database.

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
