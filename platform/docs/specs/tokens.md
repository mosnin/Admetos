# Token spec

Issuer `https://accounts.admetos.com`. Discovery at `/.well-known/openid-configuration`, keys at `/.well-known/jwks.json`.

## Access token (RFC 9068, header `typ: at+jwt`, signed ES256)
| claim | meaning |
|---|---|
| iss, sub, exp, iat, jti | standard |
| aud | `urn:admetos:app:<manifest id>` (RFC 8707 resource, SDK `appAudience`) plus the userinfo URL; or, for a bus token, `urn:admetos:events` alone (`EVENTS_AUDIENCE`, see below) |
| client_id | the OAuth client that obtained it (opaque; an app's web and native clients differ) |
| app | the app's manifest id, shared by its clients; resource servers that serve several apps (the bus) know apps by it |
| scope | space-delimited, closed vocabulary (`@admetos/contracts` `SCOPES`) |
| org | `{ id, slug, name, role }`: exactly one org. `role` is `owner`, `admin` or `member` for a person, `app` for a machine token (below); check roles positively |
| act | RFC 8693 actor when an agent acts: `{ sub: agt_… , act? }` |
| sid | session id, for back-channel logout (absent on device-grant and machine tokens) |

Lifetimes: access 15 min, refresh rotates on use and refuses reuse, authorization code 5 min single use.

## ID token (signed ES256)
Standard OIDC claims plus `org`. `nonce` echoes the authorization request's `nonce` exactly; relying parties that require it (Better Auth 1.7 does by default) can rely on it. With the `email` scope the ID token carries `email` and `email_verified` (always `true`, see below), so a relying party that reads only the ID token can link accounts by verified email. Userinfo carries the same.

## Verified email
No token of any kind is issued for an unverified address. A signed-in but unverified user is stopped at "check your email" before org selection or consent (`prompt=none` answers `interaction_required`), and the token endpoint refuses `invalid_grant` if the address is not verified at issuance, refresh included. Products link existing accounts by verified email, so `email_verified` is never `false` in a token. Details: `specs/sign-in.md`.

## Grants
| grant | clients | notes |
|---|---|---|
| `authorization_code` + PKCE S256 | web (confidential), native (public) | web: exact redirect match; native: RFC 8252 loopback, any port |
| `refresh_token` | both | rotates; keeps the org |
| `urn:ietf:params:oauth:grant-type:device_code` | native only | RFC 8628; `device_authorization_endpoint` in discovery |
| `client_credentials` | web only | machine token in one org that installed the app (below); `org` parameter required; no refresh or ID token |

A request without `resource` gets the app's own audience, on every grant. A token never carries both an app's audience and the bus's.

Device-grant tokens are the same tokens: ES256 `at+jwt`, the app's audience (`resource` defaults to the app, as on `/oauth2/authorize`), the org chosen on `/device`, an ID token with `openid`, a refresh token with `offline_access`. They carry no `sid`: no browser session issued them, so back-channel logout does not reach them; a password reset revokes their refresh tokens.

## Event bus tokens
The bus (`events.admetos.com`) verifies audience `urn:admetos:events` (`EVENTS_AUDIENCE` in `@admetos/contracts`), never an app's. An app gets a bus token from its refresh token, with no browser round trip (RFC 8707 `resource` on the refresh grant; SDK `busToken`):

```
POST /oauth2/token
grant_type=refresh_token&refresh_token=…&resource=urn:admetos:events[&scope=events:publish]
```

- Only a client linked to the bus resource may ask: Accounts links an app's web and native clients when its manifest requests `events:publish`, `events:subscribe` or `realtime:subscribe`, and unlinks them when it stops. Otherwise `invalid_target`.
- The token keeps the refresh token's `sub`, `org`, `sid` and any `act`, and carries only the consented scopes the bus accepts: `events:publish`, `events:subscribe`, `realtime:subscribe`, `org:admin` (`EVENTS_SCOPES`, enforced by the bus resource's allowed scopes). None of them consented: `invalid_scope`. A `scope` parameter narrows further.
- `aud` is the bus alone; the token does not verify at any app, and an app's token does not verify at the bus. `resource` naming the bus and anything else is `invalid_target`.
- Only the refresh grant: `resource=urn:admetos:events` on a code or device-code exchange is `invalid_target` (those exchanges also issue the refresh token, which must keep the app's scopes).
- The refresh token rotates as usual, and the rotated one keeps every consented scope and resource: the next refresh without `resource` gets the app's full token again. Store it. Presenting a spent one ends the family, bus request or not.
- A refresh token issued before an app requested bus scopes was bound to the app alone. Accounts binds the bus to it on first use when the client is linked and the consent included a bus scope, so existing sessions need no new sign-in; a consent without bus scopes needs one, as for any new scope.

## Machine tokens
An app's backend (crons, queue consumers, webhook handlers) acts with no user present through an installation (ADR 0010): an org owner or admin installed the app, granting its declared scopes less `openid`, `profile`, `email`, `offline_access` and `org:admin`.

```
POST /oauth2/token            (HTTP Basic: the web client's id and secret)
grant_type=client_credentials&org=<org id or slug>[&resource=urn:admetos:app:<id> | urn:admetos:events][&scope=…]
```

- Confidential (web) clients only; a native client is `unauthorized_client`. The client is authenticated before anything about installations is checked: a wrong secret is `invalid_client` whether or not the org installed the app.
- `org` names the org by id or slug (as `org_hint`). Missing: `invalid_request`. No active installation of the client's app there (none, removed, unknown org): `invalid_grant`.
- `resource` is the app's own audience (the default) or `urn:admetos:events`, alone; anything else `invalid_target`. The bus audience also needs the client linked to the bus (a bus scope in the manifest).
- Scopes: requested ∩ granted, and ∩ `EVENTS_SCOPES` for the bus; without `scope`, everything granted (that the audience allows). Nothing left: `invalid_scope`. Scopes the manifest declares after the install are not granted until an admin installs again.
- The token: ES256 `at+jwt`, `sub` = the client id (RFC 9068 2.2, no resource owner), `client_id`, `app`, `org` `{ id, slug, name, role: "app" }`, `scope`; no `sid`, no `act`. No refresh token, no ID token. Lifetime 5 minutes.
- Removing the installation refuses the next request at once; a token already issued lives until it expires. Mint one per job (SDK `appToken`).
- A resource server tells a machine token by `org.role === "app"` (equivalently `sub === client_id`). It speaks for the app in that org, never for a person.

## Rules for resource servers
Verify signature against JWKS, `iss`, `aud`, `exp`, `typ=at+jwt`; require `org`; enforce scopes per route; filter every query by `org.id`. `@admetos/conformance` tests each refusal.

## Back-channel logout
Sent when a session ends: sign-out, ending a session from the account page, and every session of the user on a password reset.
Logout token `typ: logout+jwt`, `events` = `{"http://schemas.openid.net/event/backchannel-logout": {}}`, carries `sid` and `sub`, never `nonce`. Apps end the matching local session and answer 200/204.
