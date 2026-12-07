# Admetos Accounts

The identity provider behind "Sign in with Admetos": an OAuth 2.1 / OpenID
Connect provider on Cloudflare Workers, built on Better Auth (email and
password, organizations, JWT/JWKS, OAuth provider). Products are ordinary OIDC
relying parties (authorization code + PKCE S256), so any of them can point at
another issuer.

Issuer: `https://accounts.admetos.com`

## Endpoints

| Path | What |
| --- | --- |
| `/.well-known/openid-configuration` | Discovery (also `/.well-known/oauth-authorization-server`) |
| `/.well-known/jwks.json` | Signing keys (ES256, P-256: the algorithm every relying party verifies, Convex and Supabase included) |
| `/oauth2/authorize` | Authorization; PKCE S256 required, exact redirect URI match, `org_hint` (org id or slug) |
| `/oauth2/token` | Code and refresh grants; refresh tokens rotate |
| `/oauth2/userinfo`, `/oauth2/introspect`, `/oauth2/revoke` | Standard |
| `/oauth2/end-session` | RP-initiated logout |
| `/login`, `/select-org`, `/consent` | Server-rendered pages the flow passes through |
| `/healthz` | Liveness |

Tokens:

- Access tokens are `at+jwt` with `aud` = `urn:admetos:app:<app id>` (plus the
  userinfo endpoint when `openid` is granted), `client_id`, `scope`, `sid` and
  `org` {id, slug, name, role}. An app that does not send `resource` is given
  its own audience. Verify with `admetosVerifier({ audience: "urn:admetos:app:<id>" })`.
- The `org` is the one chosen at sign-in (`org_hint`, the session's active org,
  or the org picker). Consent is stored per user, app and org.
- Only scopes in the closed vocabulary (`SCOPES` in `@admetos/contracts`) and
  in the app's manifest can be requested; anything else is `invalid_scope`.
- Ending a session POSTs a `logout+jwt` back-channel logout token to every app
  that received tokens in it and declared `backchannelLogoutUri`.

## Registering an app

An app is registered from its `admetos.app.json` by a platform operator:

```ts
const app = await registerAppFromManifest(auth, manifest, { headers: operatorSessionHeaders });
// app.clientId, app.clientSecret (first registration only, shown once), app.audience
```

The manifest is validated with `AppManifest` and `manifestProblems`. Scopes are
the manifest's scopes within the vocabulary. Re-registering updates the client
in place. First-party apps (`publisher.firstParty`) skip the consent screen;
all others show it. Operators are the user ids in `OPERATOR_USER_IDS`; nobody
else can create or change clients.

## Local development

```sh
pnpm install
wrangler d1 migrations apply admetos-accounts --local
echo 'BETTER_AUTH_SECRET=<random 32+ chars>' > .dev.vars
echo 'ISSUER=http://localhost:8787' >> .dev.vars
wrangler dev
pnpm test        # offline, in-memory SQLite
pnpm typecheck
```

Production: create the D1 database, put its id in `wrangler.toml`, apply
migrations with `wrangler d1 migrations apply admetos-accounts --remote`, and set
the secret with `wrangler secret put BETTER_AUTH_SECRET`.

## Configuration

| Name | Kind | What |
| --- | --- | --- |
| `DB` | D1 binding | Accounts database |
| `ISSUER` | var | Issuer and base URL |
| `OPERATOR_USER_IDS` | var | Comma-separated user ids allowed to register apps |
| `BETTER_AUTH_SECRET` | secret | Signs cookies and OAuth state; encrypts the JWKS private keys |

`migrations/0001_init.sql` is generated from the Better Auth schema of the
configured plugins; `test/migration.test.ts` fails if it drifts.
