# MCP gateway

One MCP address per org: `https://mcp.admetos.org/<org slug>`. Every app installed in the org that declares `mcp.url` contributes its tools; people and agents sign in once, at Accounts. Decision and reasons: ADR 0012. Code: `apps/mcp` (the gateway), `apps/accounts/src/mcp.ts` (registration, catalog, token exchange). Constants: `@admetos/contracts` `mcp.ts`.

## Address and discovery

| Request | Answer |
|---|---|
| `POST /<slug>` | Streamable HTTP MCP, JSON-RPC 2.0, answered with `application/json` |
| `GET /<slug>` | 405 (no server-initiated stream in v1) |
| `GET /.well-known/oauth-protected-resource/<slug>` | RFC 9728 metadata: `resource` = the address, `authorization_servers` = [Accounts' issuer], `scopes_supported` = `MCP_CLIENT_SCOPES`, `bearer_methods_supported` = `["header"]` |

Without a bearer token the gateway answers `401` with `WWW-Authenticate: Bearer resource_metadata="https://mcp.admetos.org/.well-known/oauth-protected-resource/<slug>", scope="…"`. A token that fails verification gets `401` with `error="invalid_token"`; a valid token for another org gets `403`.

Methods: `initialize`, `ping`, `tools/list`, `tools/call`. Notifications get `202`. Batches are refused (`-32600`), anything else is `-32601`. The gateway keeps no session.

## Gateway tokens

`aud` = `urn:admetos:mcp` (`MCP_AUDIENCE`). Never an app's audience; no app accepts one (conformance check `mcp.gateway-token-refused`).

**People.** The MCP client registers at `POST /oauth2/register` (RFC 7591, advertised as `registration_endpoint`). Accounts keeps only `client_name` (default "MCP client", at most 100 characters) and `redirect_uris` (1 to 10) and forces the rest: public client (`token_endpoint_auth_method: none`), `authorization_code` and `refresh_token` grants, linked to `MCP_AUDIENCE` alone, scopes `MCP_CLIENT_SCOPES`, never first party. At most 20 registrations an hour per IP. The client then runs the code flow with PKCE S256 and `resource=https://mcp.admetos.org/<slug>`: Accounts maps the resource to `MCP_AUDIENCE` and the slug to `org_hint`. The consent page names the client and the host it returns to. A refresh keeps the gateway audience; an MCP client can ask for no other.

**Agents.** Govern uses the agent grant (`specs/tokens.md`, "Agent tokens") with `resource=urn:admetos:mcp`. Every ADR 0011 check applies. Scopes: the union, over the org's installed apps, of each app's `auth.agents.scopes` ∩ its installation, narrowed by `scope`; nothing left is `invalid_scope`.

## Catalog

`GET /mcp/apps` at Accounts, `Authorization: Bearer <gateway token>`. Answers `{ org: { id, slug, name }, apps: [{ id, name, mcp, scopes }] }`: the org's active installations whose manifest declares `mcp.url`, with the scopes the caller's downstream token would carry (apps where that is nothing are left out, so an agent sees only apps that accept agents). `401 invalid_token` for anything but a live gateway token of a current member or active agent.

## Token exchange

```
POST /oauth2/token            (HTTP Basic: the gateway's web client id and secret)
grant_type=urn:ietf:params:oauth:grant-type:token-exchange
&subject_token=<gateway token>&subject_token_type=urn:ietf:params:oauth:token-type:access_token
&resource=urn:admetos:app:<id>[&scope=…]
```

| refusal | when |
|---|---|
| `invalid_client` | wrong secret |
| `unauthorized_client` | any client but the first-party `mcp` web client |
| `invalid_request` | no subject token, another subject token type, an `actor_token`, or a `requested_token_type` other than an access token |
| `invalid_grant` | subject token invalid, expired, not `MCP_AUDIENCE`, or its person is no longer a verified member (its agent no longer active, bound to the org, or Govern no longer installed with `agents:act`) |
| `invalid_target` | `resource` not one app audience, the app not installed in the org, or (agents) the app declares no `auth.agents` |
| `invalid_scope` | `scope` asks for more than is left, or nothing is left |

The answer: `access_token`, `issued_token_type` (access token), `token_type: Bearer`, `expires_in`, `scope`. The token has the one app audience, `exp` no later than the subject's and at most 300 s, no `sid`, no refresh token. Scopes: the subject's ∩ the installation's grant (∩ the app's agent scopes for an agent).

- A person's token: `sub` the user, `client_id` the MCP client, `org` the current membership and role, `app` the app.
- An agent's token: exactly the ADR 0011 agent token (`sub` `agent:<id>`, `client_id` and `app` Govern's, `org.role` `agent`, `agent` `{ id, name }`).

SDK: `exchangeToken()` in `@admetos/sdk/auth`.

## Federation

For `tools/list` the gateway reads the catalog, then for each app exchanges the caller's token, initializes an MCP session at `mcp.url` with the exchanged token, and lists its tools (at most 10 pages). Tool names become `<app>_<tool>`; a tool whose name does not fit `[A-Za-z0-9_-]` is dropped. A tool that names required scopes in `_meta["com.admetos/scopes"]` is kept only if the downstream token carries all of them. Lists are cached 30 s per org, caller, app and scopes.

For `tools/call` the gateway splits the name at the first `_`, checks the tool is in the caller's permitted list, exchanges a fresh token and calls the app. An app's JSON-RPC error is passed through; an app that cannot be reached answers a tool result with `isError: true`. Results are never cached.

Rules: the inbound token goes only to Accounts. Redirects from apps are never followed. Deadlines: 5 s for Accounts, 8 s per app listing, 30 s per call. Bodies over 4 MB are refused. An app that fails is logged (`mcp.app_unavailable`, with org, app and reason) and left out; the rest are listed.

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
