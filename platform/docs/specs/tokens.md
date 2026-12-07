# Token spec

Issuer `https://accounts.admetos.com`. Discovery at `/.well-known/openid-configuration`, keys at `/.well-known/jwks.json`.

## Access token (RFC 9068, header `typ: at+jwt`, EdDSA preferred)
| claim | meaning |
|---|---|
| iss, sub, exp, iat, jti | standard |
| aud | `urn:admetos:app:<manifest id>` (RFC 8707 resource, SDK `appAudience`) plus the userinfo URL |
| client_id | the app that obtained it |
| scope | space-delimited, closed vocabulary (`@admetos/contracts` `SCOPES`) |
| org | `{ id, slug, name, role }`: exactly one org |
| act | RFC 8693 actor when an agent acts: `{ sub: agt_… , act? }` |
| sid | session id, for back-channel logout |

Lifetimes: access 15 min, refresh rotates on use and refuses reuse, authorization code 5 min single use.

## Rules for resource servers
Verify signature against JWKS, `iss`, `aud`, `exp`, `typ=at+jwt`; require `org`; enforce scopes per route; filter every query by `org.id`. `@admetos/conformance` tests each refusal.

## Back-channel logout
Logout token `typ: logout+jwt`, `events` = `{"http://schemas.openid.net/event/backchannel-logout": {}}`, carries `sid` and `sub`, never `nonce`. Apps end the matching local session and answer 200/204.
