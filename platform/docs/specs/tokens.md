# Token spec

Issuer `https://accounts.admetos.org`. Discovery at `/.well-known/openid-configuration`, keys at `/.well-known/jwks.json`.

## Access token (RFC 9068, header `typ: at+jwt`, signed ES256)
| claim | meaning |
|---|---|
| iss, sub, exp, iat, jti | standard |
| aud | `urn:admetos:app:<manifest id>` (RFC 8707 resource, SDK `appAudience`) plus the userinfo URL; or, for a bus token, `urn:admetos:events` alone (`EVENTS_AUDIENCE`, see below) |
| client_id | the OAuth client that obtained it (opaque; an app's web and native clients differ) |
| app | the app's manifest id, shared by its clients; resource servers that serve several apps (the bus) know apps by it |
| scope | space-delimited, closed vocabulary (`@admetos/contracts` `SCOPES`) |
| org | `{ id, slug, name, role }`: exactly one org. `role` is `owner`, `admin` or `member` for a person, `app` for a machine token, `agent` for an agent token (below); check roles positively |
| act | RFC 8693 actor when an agent acts: `{ sub: agt_… , act? }` |
| sid | session id, for back-channel logout (absent on device-grant and machine tokens) |

Which org a person's token names: `org_hint` when they belong to it; otherwise the org already chosen in this session (the active org), if they still belong to it; otherwise their only org (every account has at least its personal space, ADR 0014), with no question asked; otherwise they choose on `/select-org`, personal space first. A personal space is an ordinary org in the claim (its `slug` is generated, `p-` and 12 characters; its `role` is always `owner`); an app needs no special case for it.

Moving to another workspace (the product word for org, ADR 0015) in the same session: the app sends `prompt=select_account` (`authorizeUrl({ prompt: "select_account" })`), or `org_hint` when it already knows which. With `prompt=select_account` Accounts always shows `/select-org`, even to someone with one org (they can create a team there), and the choice becomes the session's active org, so the next token for any app names it unless that app sends its own `org_hint`. Consent is per (person, app, org): moving to a workspace where the person has not yet allowed the app asks again.

Lifetimes: access 15 min, refresh rotates on use and refuses reuse, authorization code 5 min single use.

## ID token (signed ES256)
Standard OIDC claims plus `org`. A person's `org` also carries `membershipVersion`, the version of their membership in that workspace when the token was minted (for a token the gateway exchanged, at the exchange), so a product can tell a token from before a role change or removal it already applied (`membershipChangeApplies`, `specs/events.md`). In a workspace with teams (ADR 0042) a person's `org` also carries `teams`: the ids of the teams they are in there (`tem_…`, distinct, sorted, at most 32), read after the version, so the pair is one footing. Absent when they are in none; a stamped token without it means no teams. A personal workspace never has any. Agent tokens carry no teams. `nonce` echoes the authorization request's `nonce` exactly; relying parties that require it (Better Auth 1.7 does by default) can rely on it. With the `email` scope the ID token carries `email` and `email_verified` (always `true`, see below), so a relying party that reads only the ID token can link accounts by verified email. Userinfo carries the same.

## Verified email
No token of any kind is issued for an unverified address. A signed-in but unverified user is stopped at `/verify` ("Confirm your email", a code by email) before org selection or consent (`prompt=none` answers `interaction_required`), and the token endpoint refuses `invalid_grant` if the address is not verified at issuance, refresh included. Products link existing accounts by verified email, so `email_verified` is never `false` in a token. Details: `specs/sign-in.md`.

## Grants
| grant | clients | notes |
|---|---|---|
| `authorization_code` + PKCE S256 | web (confidential), native (public) | web: exact redirect match; native: RFC 8252 loopback, any port |
| `refresh_token` | both | rotates; keeps the org |
| `urn:ietf:params:oauth:grant-type:device_code` | native only | RFC 8628; `device_authorization_endpoint` in discovery |
| `client_credentials` | web only | machine token in one org that installed the app (below); `org` parameter required (except the MCP gateway's policy service token, below); no refresh or ID token |

A request without `resource` gets the app's own audience, on every grant. A token never carries both an app's audience and the bus's or billing's.

Device-grant tokens are the same tokens: ES256 `at+jwt`, the app's audience (`resource` defaults to the app, as on `/oauth2/authorize`), the org chosen on `/device`, an ID token with `openid`, a refresh token with `offline_access`. They carry no `sid`: no browser session issued them, so back-channel logout does not reach them; a password reset revokes their refresh tokens.

## Event bus tokens
The bus (`events.admetos.org`) verifies audience `urn:admetos:events` (`EVENTS_AUDIENCE` in `@admetos/contracts`), never an app's. An app gets a bus token from its refresh token, with no browser round trip (RFC 8707 `resource` on the refresh grant; SDK `busToken`):

```
POST /oauth2/token
grant_type=refresh_token&refresh_token=…&resource=urn:admetos:events[&scope=events:publish]
```

- Only a client linked to the bus resource may ask: Accounts links an app's web and native clients when its manifest requests `events:publish`, `events:subscribe`, `events:read` or `realtime:subscribe`, and unlinks them when it stops. Otherwise `invalid_target`.
- The token keeps the refresh token's `sub`, `org`, `sid` and any `act`, and carries only the consented scopes the bus accepts: `events:publish`, `events:subscribe`, `events:read`, `realtime:subscribe`, `org:admin` (`EVENTS_SCOPES`, enforced by the bus resource's allowed scopes). None of them consented: `invalid_scope`. A `scope` parameter narrows further.
- `aud` is the bus alone; the token does not verify at any app, and an app's token does not verify at the bus. `resource` naming the bus and anything else is `invalid_target`.
- Only the refresh grant: `resource=urn:admetos:events` on a code or device-code exchange is `invalid_target` (those exchanges also issue the refresh token, which must keep the app's scopes).
- The refresh token rotates as usual, and the rotated one keeps every consented scope and resource: the next refresh without `resource` gets the app's full token again. Store it. Presenting a spent one ends the family, bus request or not.
- A refresh token issued before an app requested bus scopes was bound to the app alone. Accounts binds the bus to it on first use when the client is linked and the consent included a bus scope, so existing sessions need no new sign-in; a consent without bus scopes needs one, as for any new scope.

## Billing tokens
The billing service (`billing.admetos.org`) verifies audience `urn:admetos:billing` (`BILLING_AUDIENCE`). It follows the bus's rules with `BILLING_SCOPES` (`wallet:read`, `wallet:charge`, `wallet:govern`, `org:admin`) in place of `EVENTS_SCOPES`:

- Accounts links an app's clients to the billing resource when its manifest asks for a wallet scope (`needsBillingAudience`), and unlinks them when it stops. Otherwise `invalid_target`.
- From a refresh token (`resource=urn:admetos:billing` on the refresh grant, alone) or client credentials. Never from a code or device-code exchange.
- The token carries only the consented (or granted) scopes in `BILLING_SCOPES`; the rotated refresh token keeps the app's own.

## Connections tokens
The connections service (`connections.admetos.org`, specs/connections.md, ADR 0035) verifies audience `urn:admetos:connections` (`CONNECTIONS_AUDIENCE`). It follows the billing rules with `CONNECTIONS_SCOPES` (`connections:read`, `connections:use`):

- Accounts links an app's clients to the connections resource when its manifest asks for a connections scope (`needsConnectionsAudience`), and unlinks them when it stops. Otherwise `invalid_target`.
- From a refresh token (`resource=urn:admetos:connections` on the refresh grant, alone) or client credentials. Never from a code or device-code exchange.
- The token carries only the consented (or granted) scopes in `CONNECTIONS_SCOPES`.
- Agent tokens are refused by the service's product API; agents reach connected tools through the gateway, as `connections_<tool>`, with tokens at the connections app's own audience.
- Accounts also signs two tokens for itself at this audience, server-only and never issued to a client: `connections:manage` for the connect screen (the person at it as `sub`, their role in `org.role`) and `connections:lifecycle` for its outbox. Neither scope is in `SCOPES`, so no app can request one.

## Research tokens
The research service (`research.admetos.org`, ADR 0033) verifies audience `urn:admetos:research` (`RESEARCH_AUDIENCE`) for a product's backend, and its own app audience for calls the MCP gateway forwards. It follows the bus's rules with `RESEARCH_SCOPES` (`research:read`, `research:run`, `catalog:call`):

- Accounts links an app's clients to the research resource when its manifest asks for a research scope (`needsResearchAudience`), and unlinks them when it stops. Otherwise `invalid_target`.
- From a refresh token or client credentials, alone, carrying only the consented (or granted) research scopes.
- A product's machine token may name the agent it acts for (`agentId` in the body); a person's token may not, and an agent token's own agent is always the one billed.

Research is also a platform meter: its first-party client gets a billing token with `wallet:charge` alone in any workspace, installed or not (`PLATFORM_METERS`), and a bus token with `events:publish` alone as a platform publisher.

## Messaging tokens
The messaging service (`messaging.admetos.org`, ADR 0037) verifies audience `urn:admetos:messaging` (`MESSAGING_AUDIENCE`) for a product's backend and for Accounts, and its own app audience for calls the MCP gateway forwards. It follows the bus's rules with `MESSAGING_SCOPES` (`messaging:read`, `messaging:send`):

- Accounts links an app's clients to the messaging resource when its manifest asks for a messaging scope (`needsMessagingAudience`), and unlinks them when it stops. Otherwise `invalid_target`.
- From a refresh token or client credentials, alone, carrying only the consented (or granted) messaging scopes. The service accepts only machine tokens (org role `app`) on its product routes.
- Accounts signs its own tokens for the Messaging page (`messaging:manage`, the person and a workspace they belong to) and for lifecycle delivery (`messaging:lifecycle`), server-only, five minutes; no client can be granted either scope.

## Machine tokens
An app's backend (crons, queue consumers, webhook handlers) acts with no user present through an installation (ADR 0010): an org owner or admin installed the app, granting its declared scopes less `openid`, `profile`, `email`, `offline_access` and `org:admin`.

```
POST /oauth2/token            (HTTP Basic: the web client's id and secret)
grant_type=client_credentials&org=<org id or slug>[&resource=urn:admetos:app:<id> | urn:admetos:events][&scope=…]
```

- Confidential (web) clients only; a native client is `unauthorized_client`. The client is authenticated before anything about installations is checked: a wrong secret is `invalid_client` whether or not the org installed the app.
- `org` names the org by id or slug (as `org_hint`). Missing: `invalid_request`. No active installation of the client's app there (none, removed, unknown org): `invalid_grant`.
- `resource` is the app's own audience (the default), `urn:admetos:events`, `urn:admetos:billing` or `urn:admetos:connections`, alone; anything else `invalid_target`. The shared audiences also need the client linked to them (a bus, wallet or connections scope in the manifest).
- `urn:admetos:accounts` is one more, for the first-party apps in `MEMBER_ROLE_READERS` alone (today the agent layer, `agents`), with `org:read` alone and an installation in the org: it reads one member's role, `GET /v1/orgs/:org/members/:user/role` (`{role}`, null for not a member), audited per read and limited to 300 a minute per app and workspace; the app's client is checked again on each read (ADR 0076 decision 14). Any other app is `invalid_target`, another scope `invalid_scope`. A person's token at that audience stays the Admetos app's alone.
- Scopes: requested ∩ granted, and ∩ `EVENTS_SCOPES` for the bus, ∩ `BILLING_SCOPES` for billing or ∩ `CONNECTIONS_SCOPES` for connections; without `scope`, everything granted (that the audience allows). Nothing left: `invalid_scope`. Scopes the manifest declares after the install are not granted until an admin installs again.
- The token: ES256 `at+jwt`, `sub` = the client id (RFC 9068 2.2, no resource owner), `client_id`, `app`, `org` `{ id, slug, name, role: "app" }`, `scope`; no `sid`, no `act`. No refresh token, no ID token. Lifetime 5 minutes.
- Removing the installation refuses the next request at once; a token already issued lives until it expires. Mint one per job (SDK `appToken`).
- A resource server tells a machine token by `org.role === "app"` (equivalently `sub === client_id`). It speaks for the app in that org, never for a person.

A platform publisher (specs/events.md, "Platform publishers") that is not installed gets one thing this way: `resource=urn:admetos:events` with `events:publish` only, in any existing workspace. Today that is the first-party `billing` app. Anything else without an installation is refused as above.

Accounts publishes its own events (`com.admetos.accounts.*`) with a token it signs for itself, with no token request: `sub`, `client_id` and `app` `accounts`, the workspace with role `app`, scope `events:publish`, 120 seconds (`platformBusToken`, server-only, no HTTP route).

Accounts' own console reads the bus with a token shaped the same way, which it signs for itself with no token request: `sub`, `client_id` and `app` `accounts`, the viewer's org with role `app`, scope `events:read realtime:subscribe`, 60 seconds, only after checking the viewer's membership (`specs/console.md`, "Activity").

## Policy service token

The MCP gateway asks the policy decision point (Govern) with a token of its own (ADR 0026), from its first-party web client and no other:

```
grant_type=client_credentials&resource=urn:admetos:policy&scope=policy:decide
```

- No `org` parameter: the token speaks for the gateway, not an installation. `sub`, `client_id` = the gateway's client, `app` `mcp`, `scope` `policy:decide`, no `org`, no `sid`, no `act`; 5 minutes.
- `policy:decide` is not a manifest scope: no app can declare it, and Accounts links `urn:admetos:policy` only to the client of the manifest `mcp` published first party.
- Govern accepts exactly that: issuer, audience `urn:admetos:policy`, scope `policy:decide` alone, `app` `mcp`, no `org`, `exp - iat` at most 300 s.

## Agent layer tokens

The agent layer (manifest `agents`, first party only) runs an always-on specialist per product per org (ADR 0027). It uses four tokens, all of types above.

**Specialists service token.** At Govern, to provision a specialist and to ask for its agent token, from the agent layer's first-party web client and no other:

```
grant_type=client_credentials&resource=urn:admetos:specialists&scope=specialists:manage
```

- Shaped as the policy service token: `app` `agents`, `scope` `specialists:manage`, no `org` (an `org` parameter is dropped), no `sid`, no `act`; 5 minutes. `specialists:manage` is not a manifest scope, and Accounts links `urn:admetos:specialists` only to the client of the manifest `agents` published first party. Another resource beside it is `invalid_target`; another scope is `invalid_scope`.
- Govern accepts exactly that: issuer, audience `urn:admetos:specialists`, scope `specialists:manage` alone, `app` `agents`, no `org`, `exp - iat` at most 300 s.
- `POST /api/v2/specialists` `{org, key, name}` returns `{agentId, status, created}`, idempotent by (org, key); 422 `org_not_bound`, 410 `removed`. `POST /api/v2/specialists/token` `{org, agentId}` returns an agent token for `urn:admetos:mcp` (below) only for a specialist provisioned there for that org and `active` now; 404 `not_provisioned`, 410 `removed`, 403 `agent_inactive`.

**A specialist's agent token.** The agent token below, asked for by Govern with the agent grant and `resource=urn:admetos:mcp`, for the org's gateway. The agent layer caches it until 30 s before expiry and drops it when the agent stops.

**A person's token at the agent layer.** A person access token with `aud` `urn:admetos:agents` (plus the userinfo URL with `openid`), from the code flow on the agent layer's client with `resource=urn:admetos:agents` at authorize and at the code or refresh exchange. `scope` `org:read` only, `org` the org chosen at sign-in, `app` `agents`, at most 5 minutes. Accounts refuses the audience (`invalid_target`) to every other client, from client credentials, and beside another resource. The agent layer verifies issuer, `typ`, the audience, `app` `agents`, a person `sub`, an `org` with role owner, admin or member, and `exp - iat` at most 300 s, and serves that org only. The dock also asks for `context:read` at sign-in; it is kept on the dock session's refresh token, never on this token.

**A person's gateway token from the dock session (A4).** When a person summons a specialist, its reads go through the gateway as that person. The agent layer's first-party web client refreshes that person's dock session:

```
grant_type=refresh_token&refresh_token=<the dock session's>&resource=urn:admetos:mcp&scope=context:read
```

- A person access token: `aud` `urn:admetos:mcp`, `sub` the person, `org` the session's org, `sid` the session, `client_id` and `app` `agents`, `scope` `context:read` alone (`AGENTS_GATEWAY_SCOPE`). No ID token; the dock session's refresh token keeps its scopes and is not rotated (it carries no `offline_access`).
- From the agent layer's client: a code exchange or client credentials for the audience, or another resource beside it, is `invalid_target`; another scope, or a dock session not granted `context:read`, is `invalid_scope`. Every other first-party client is refused (`invalid_target`: not linked).
- At the gateway's catalog and exchange it stands while the Accounts session `sid` exists and the agent layer's refresh token for that person, org and session is unrevoked and bound to `urn:admetos:mcp`. Signing out, revoking the dock session, removal from the org, erasure and a retired signing key each end it at the next exchange.

## Agent tokens
An agent Govern registered acts in its own name across apps with one short-lived token that any app verifies offline against this issuer's JWKS (ADR 0011). Govern does not sign: it asks, as its confidential web client, and Accounts signs.

```
POST /oauth2/token            (HTTP Basic: Govern's web client id and secret)
grant_type=urn:admetos:params:oauth:grant-type:agent
&org=<org id or slug>&agent_id=<agt_…>&agent_name=<display handle>
&resource=urn:admetos:app:<id>[&scope=…]
```

Govern authenticates the agent first (the agent's own Ed25519 key, see Govern's `docs/OAUTH.md`) and only asks for an agent that is active in Govern at that moment. Accounts refuses, in this order:

| refusal | when |
|---|---|
| `invalid_client` | wrong secret (checked before anything else, so nothing about orgs or agents leaks) |
| `unauthorized_client` | any client but Govern's first-party web client (`AGENT_AUTHORITY_APP`, the only one registered with the grant) |
| `invalid_grant` | `org` unknown, Govern not installed there, or installed without `agents:act` |
| `invalid_request` | `agent_id` not an agent id, `agent_name` empty or over 200 characters |
| `invalid_target` | `resource` not exactly one app audience, the app declares no `auth.agents`, or it is not installed in the org |
| `invalid_scope` | nothing left of requested ∩ the app's agent scopes ∩ what its installation granted |
| `invalid_grant` | the agent id is bound to another org, or revoked at Accounts |

The first token for an agent id binds it to that org (`agentPrincipal`); it never moves. The token:

| claim | value |
|---|---|
| header | `typ: at+jwt`, ES256, the issuer's `kid` |
| sub | `agent:<agent id>` (`agentSubject`): never equal to a person's (`usr_…`) or a client's subject |
| aud | the one app audience asked for; one token per app |
| org | the org, `role: "agent"` |
| agent | `{ id, name }`: the Govern agent id and its display handle |
| client_id, app | Govern's client and `govern` |
| scope | as above, never a person scope |
| iat, exp, jti, iss | standard; 5 minutes (`AGENT_TOKEN_TTL_SECONDS`) |

No `sid`, `act`, refresh token or ID token. `act` stays for delegation (a person's token with an agent acting for them, ADR 0003); an agent token is the agent itself.

Resource servers:
- Verify agent tokens with `verifyAgentToken(token, { audience })` (`@admetos/sdk`): signature, `iss`, the one `aud`, `exp`, `typ`, lifetime at most 5 minutes, and the agent shape. Key agent profiles by `agent.id`; filter by `org.id`.
- Read the agent id out of `sub` with `agentIdFromSubject` (`@admetos/contracts`): `agent:<agt_…>` gives `agt_…`, anything else null. Store and publish the bare id; never strip the prefix by hand.
- To tell the bus an agent did something, publish with the app's machine token and attach the agent token received, unchanged, in the `admetos-agent-token` header (SDK: `eventsClient(…).publish(events, { agentToken })`). The bus verifies it as above for the app's own audience and the org, and accepts `actortype: agent` with `actorid` = the token's agent id (`specs/events.md`, "Actor"; ADR 0019). The bus is the only other party a product hands an agent token to.
- Where only people (or an app's machine token) may call, refuse agent tokens: `isAgentToken(claims)`. The SDK's `verifyAccessToken` already does. An app that declares no `auth.agents` never receives one, and the conformance kit checks it refuses one anyway (`token.agent-refused-for-people`).

Revocation: suspending or deleting an agent in Govern stops new tokens at once (Govern will not ask). An operator can also revoke an agent id at Accounts (`agentPrincipal.status`, on `/operator/agents`), which publishes `com.admetos.accounts.agent.revoked`. Issued tokens live until they expire.

## Agent read tokens

[ADR 0195](../adr/0195-mcp-agent-reads.md) defines a separate profile of `AGENT_TOKEN_GRANT`. Use `POST /oauth2/token` with `client_secret_basic`, the existing 16 KiB form limit and a single `application/x-www-form-urlencoded` request. The confidential first-party Govern web client must still be enabled, allowed this grant and installed with `agents:act`. Each field below appears once if present. Omit `scope`. No other fields are accepted.

| Field | Meaning |
| --- | --- |
| `grant_type` | `urn:admetos:params:oauth:grant-type:agent` |
| `resource` | `urn:admetos:mcp:agent-reads` |
| `org`, `agent_id`, `agent_name` | Existing Govern identity fields. The SDK requires and verifies a stable workspace id. |
| `admetos_reads` | `packMcpAgentReads` of a canonical agent list |
| `admetos_inputs` | Optional compact JSON, ordered `v`, `nonce`, `hashes`. Version 1, fresh lowercase UUID v4 and one distinct SHA-256 reference per selected name. Never put raw selectors here. |
| `admetos_once_per_tool` | Optional literal `1` with `admetos_inputs` only. Requires a one-time ticket per selected tool. |
| `admetos_ttl` | Optional canonical decimal integer 1–300 seconds. Default 300. |

The compact ASCII list starts with `admetos.agent-reads/v1`, one space and each distinct scope in ascending order, separated by one space. Each subsequent line contains the complete federated name, one space, then single lowercase letters selecting entries in this scope table. Letter `a` means the first scope. Letters are distinct and increasing. Sort rows by name and end every line with LF. For example, this selection uses two scopes in two different products.

```text
admetos.agent-reads/v1 connections:use drive:read
connections_linear_list_linear_issues a
drive_list_files b
```

Decode to the reviewed `admetos.read-list/v1 agent` format before signing. Reject unknown, unused or repeated scopes, extra fields, alternate spellings and any failed round trip. The compact selection limit is 12 KiB. This is a transport encoding, with no independently maintained table of numeric privileges.

The response is a bearer JWT up to 8192 ASCII bytes. Verify `ES256`, exact issuer, `typ=at+jwt`, a single string audience equal to the requested resource, active time and the closed claim set. In addition to the agent fields, `admetos_agent_reads` contains `{v:1,digest,apps,inputs?,oncePerTool?}`. Each app entry contains `{app,binding,slots}`. App ids are sorted, distinct and exclude the gateway. Slots are nonempty strictly increasing integer indexes from 0 to 499. The scope string is the sorted distinct union. The signed digest covers `["admetos.agent-reads/v1", canonicalList, apps, inputsOrNull]` under `mcpDigest`. For a [one-time run](mcp-gateway.md#one-ticket-per-selected-tool), require `inputs`, `oncePerTool:true` and a `jti` of 32 ASCII letters or digits. Append the string `"once-per-tool"` as the fifth digest input. Omit the flag otherwise. No session, delegation, team membership, OAuth proof, key or graph claim is accepted.

The original grant never appears in a product JWT. An input-pinned agent call carries `admetos_agent_input: true` beside the single signed `admetos_mcp.fixedInput`. The one-time variant instead requires `admetos_agent_input: "once"` with both the signed fixed input and `admetos_mcp.singleUse: true`. A product checks that pairing, its own audience and exact request, then must redeem the one-time ticket in durable storage before the handler. A key-only quota cannot be applied to an agent. See [current access](mcp-gateway.md#govern-agent-reads).

## MCP gateway tokens
`aud` = `urn:admetos:mcp`, for the org's one MCP address (ADR 0012). A person's MCP client gets one by the code flow after dynamic registration; Govern gets one for an agent with the agent grant and `resource=urn:admetos:mcp`. Only the gateway's first-party client may exchange one (RFC 8693). Product grants carry one app's audience and the corresponding person or agent identity. Discovery expires within five minutes, a bound call or status check within one minute. A graph exchange is separate. It produces a request-bound app credential for `urn:admetos:mcp:graph` valid for at most 30 seconds. Subject and saved deadlines can shorten all of these. No app accepts the gateway audience. See [the gateway contract](mcp-gateway.md).

## Rules for resource servers
Verify signature against JWKS, `iss`, `aud`, `exp`, `typ=at+jwt`; require `org`; enforce scopes per route; filter every query by `org.id`. `@admetos/conformance` tests each refusal.

## Back-channel logout
Sent when a session ends: sign-out, ending a session from the account page, and every session of the user on a password reset.
Logout token `typ: logout+jwt`, `aud` = the app's OAuth client id (not its access-token audience), `events` = `{"http://schemas.openid.net/event/backchannel-logout": {}}`, carries `sid` and `sub`, never `nonce`, lives 2 minutes. Apps verify it with `admetosVerifier({ audience, clientId }).verifyLogoutToken`, end the matching local session and answer 200/204.
