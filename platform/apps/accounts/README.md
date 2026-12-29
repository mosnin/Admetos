# Admetos Accounts

The identity provider behind "Sign in with Admetos": an OAuth 2.1 / OpenID
Connect provider on Cloudflare Workers, built on Better Auth (email and
password, organizations, JWT/JWKS, OAuth provider). Products are ordinary OIDC
relying parties (authorization code + PKCE S256), so any of them can point at
another issuer.

Issuer: `https://accounts.admetos.org`

## Endpoints

| Path | What |
| --- | --- |
| `/.well-known/openid-configuration` | Discovery (also `/.well-known/oauth-authorization-server`) |
| `/.well-known/jwks.json` | Signing keys (ES256, P-256: the algorithm every relying party verifies, Convex and Supabase included) |
| `/oauth2/authorize` | Authorization; PKCE S256 required, exact redirect URI match, `org_hint` (org id or slug) |
| `/oauth2/token` | Code, refresh, device-code and client-credentials grants; refresh tokens rotate; `resource` defaults to the app; `resource=urn:admetos:events` on the refresh or client-credentials grant issues a bus token |
| `/device/code` | RFC 8628 device authorization (native clients); `resource` defaults to the app |
| `/oauth2/userinfo`, `/oauth2/introspect`, `/oauth2/revoke` | Standard |
| `/oauth2/end-session` | RP-initiated logout |
| `/login`, `/login/password`, `/login/two-factor`, `/welcome`, `/verify`, `/select-org`, `/consent` | Server-rendered pages the flow passes through: email, code, optional password and second step, a new account's name |
| `/login/google`, `/login/google/callback` | Continue with Google (ADR 0018); 404 unless `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set |
| `/forgot`, `/reset` | Password reset by emailed code |
| `/device` | Enter a device code, choose the org, allow or deny |
| `/install?app=<id>` | An org owner or admin installs an app in one of their orgs |
| `/` | Your account: name, email, workspaces with your role (personal first), a new workspace, password, two-step verification, your sessions (end any one), your data |
| `/account/export` | Download your data as JSON (post, 5 an hour; `docs/specs/console.md`, "Your data") |
| `/account/delete`, `/account/delete/confirm` | Delete your account with a fresh emailed code; refused while you are a workspace's only owner with others in it (ADR 0020) |
| `/orgs/<slug>` | One org: members and installed apps, and Leave (everyone in it but the last owner); invitations, role changes, removals, app removal and the name (owners and admins) |
| `/orgs/<slug>/activity` | The org's newest events, live (members only; `EVENTS_URL`, `REALTIME_FEED`; see `docs/specs/console.md`, "Activity"). `/orgs/<slug>/activity/feed` is the rows the page refetches; `/assets/activity.js` its script |
| `/orgs/<slug>/autonomy` | What the org's agents asked of the gateway and of people, from the gateway's meters (owners and admins; `GATEWAY_METERS`; see `docs/specs/console.md`, "Autonomy") |
| `/cards` | Your cards: add one on the provider's page, let an agent pay with it within limits, stop that, remove it, recent payments (`CARDS`; see `docs/specs/cards.md`) |
| `/orgs/<slug>/cards` | The workspace's cards, the same for its owners and admins, granted to its agents only; a personal workspace redirects to `/cards` |
| `/invite/<id>` | Join an org from an emailed invitation, signed in with the invited, verified address |
| `/oauth2/register` | RFC 7591 registration for MCP clients only: public, code and refresh, linked to `urn:admetos:mcp`; 20 an hour per IP |
| `/mcp/apps` | The MCP gateway's catalog of the caller's org (bearer: a gateway token) |
| `/l/<urn>` | Open a record: 302 to the URL its app declares in manifest `objects`, or a short 404 page (`docs/specs/shared-model.md`, ADR 0015) |
| `/v1/resolve?urn=` | The same as JSON: `{urn, app, kind, is, url}`; public, no token |
| `/v1/orgs/:org/setup` | Workspace setup as JSON for the Admetos app (ADR 0051, `src/setup.ts`; bearer: a person's token at `urn:admetos:accounts`). GET for any member; POST names the workspace, installs first-party products, makes the first agent, records the AI client and invites people, owners and admins only, once per `Idempotency-Key` |
| `/v1/orgs/:org/members` | The members page's people and teams as JSON for the Admetos app (ADR 0042, 0051, `workspaceMembers` in `src/members.ts`; same bearer as setup). GET for any member: names, emails, roles and teams; last activity and pending invitations for owners and admins only; no teams in a personal workspace |
| `/healthz` | Liveness |

Tokens:

- Access tokens are `at+jwt` with `aud` = `urn:admetos:app:<app id>` (plus the
  userinfo endpoint when `openid` is granted), `client_id`, `scope`, `sid` and
  `org` {id, slug, name, role}, and `app` (the manifest id). An app that does
  not send `resource` is given its own audience. Verify with
  `admetosVerifier({ audience: "urn:admetos:app:<id>" })`.
- Event bus tokens (`aud` = `urn:admetos:events`) come from a refresh token:
  `busToken()` in `@admetos/sdk/auth`, for apps whose manifest requests an
  events or realtime scope. Bus scopes only, same org, user and session; the
  rotated refresh token keeps the app's scopes. `src/bus.ts` and
  `specs/tokens.md` ("Event bus tokens") have the rules.
- The `org` is the one chosen at sign-in (`org_hint`, the session's active org,
  or the org picker). Consent is stored per user, app and org. An app's
  workspace switcher sends `prompt=select_account` to show the picker again in
  the same session.
- Only scopes in the closed vocabulary (`SCOPES` in `@admetos/contracts`) and
  in the app's manifest can be requested; anything else is `invalid_scope`.
- Sign-in is email first: a 6-digit code by email (10 minutes, 5 tries,
  resend once a minute), the same answer whether or not the address has an
  account. A password and two-step verification (authenticator app and backup
  codes) are optional, and so is Google, when configured (ADR 0018). Every account gets a personal workspace (ADR 0014; "workspace" is the product word for an org, ADR 0015).
- No token is issued for an unverified email: an unverified account stops at
  `/verify` and confirms with a code. The ID token carries `email` and
  `email_verified` with the `email` scope, and always echoes `nonce`.
- Password reset is by emailed code too (`/forgot`, `/reset`; no link): the
  same page and limits for unknown addresses, where any code reads as wrong.
  It ends every session (so back-channel logout fires), revokes every refresh
  token, and signs nobody in, so two-step verification is still asked next time.
- Agents and CLIs sign in with the device grant on the app's native client:
  `deviceLogin()` in `@admetos/sdk/auth`. The person approves on `/device`
  and picks the org; tokens are identical to the code flow's.
- Native clients accept RFC 8252 loopback redirects on any port
  (`http://127.0.0.1/<path>` registered without a port). Web clients match
  exactly.
- Ending a session POSTs a `logout+jwt` back-channel logout token to every app
  that received tokens in it and declared `backchannelLogoutUri`.
- Machine tokens: an app's backend, with no user, calls the token endpoint
  with `grant_type=client_credentials&org=<org id or slug>` as its web client
  (`appToken()` in `@admetos/sdk/auth`). Only in an org with an active
  installation; scopes are requested ∩ granted; `sub` is the client id, `org`
  has role `app`; 5 minutes, no refresh token. `resource=urn:admetos:events`
  gives a bus token that publishes as `system`. `src/bus.ts`
  (`machineGrant`), `src/installations.ts` and `specs/tokens.md` ("Machine
  tokens") have the rules.
- Agent tokens: Govern, as its web client, asks with
  `grant_type=urn:admetos:params:oauth:grant-type:agent` for an agent it
  vouches for, for one app that declares `auth.agents` (`mintAgentToken()`;
  apps verify with `verifyAgentToken()`). `sub` is `agent:<id>`, `org` has
  role `agent`; 5 minutes. `src/agents.ts`, ADR 0011 and `specs/tokens.md`
  ("Agent tokens"). Re-register Govern's manifest once to give its client the
  grant.
- MCP gateway tokens (`aud` = `urn:admetos:mcp`): MCP clients sign in with
  `resource=https://mcp.admetos.org/<slug>`, Govern with the agent grant. Only
  the gateway's first-party client (`mcp`) may exchange one for an app token
  (RFC 8693, `exchangeToken()`). `src/mcp.ts`, ADR 0012 and
  `specs/mcp-gateway.md`. Register the gateway's manifest to give its client
  the grant.

## Poggle workspace health

Open **Products → Poggle → Poggle health** as a workspace owner or admin. The signed-in GET view selects a workspace by its current slug and accepts `minutes=60`, `360` or `1440`. Sign-in and membership are required even for a direct link. The server reads the private `PoggleMeters` service only for this view. The report has no browser scripts, remote data API or shared response cache. Unknown, missing or changed data withholds totals. **Open Monitoring** starts Poggle sign-in with the same workspace and period.

Deploy the two private Workers before this binding, following [Poggle access](../poggle-access/README.md). To run the local browser exercise use `POGGLE_HEALTH_BROWSER=1` with `scripts/verify-signup.cjs` and a fresh Accounts bundle. The exercise uses a local session and synthetic reports for its three viewport sizes. The paired Worker integration uses the actual local stores and receipt RPCs.

For a complete loopback rehearsal, build the signed-in Accounts artifact, Poggle access and the Poggle release. Use the same Miniflare and workerd setup as the signup pilot. Set `POGGLE_STACK_BROWSER=1`, `POGGLE_RUNTIME` to the absolute `markdown/workers/platform` checkout and `CHROMIUM_PATH` to the installed Chromium. The script needs Playwright and OpenSSL. Run `node apps/accounts/scripts/verify-signup.cjs /path/to/accounts.mjs` from `platform`. Allow two minutes for the closed minute. The disposable browser maps the two sites to a loopback HTTPS listener. It creates a local project, plans a task, returns through the Admetos health link and checks the count after the minute closes. The switch to a different workspace must clear it. Live socket propagation has a separate Poggle browser test.

## Poggle service review

A verified platform operator can open `/operator/apps?product=poggle` or use the link from Poggle’s Service access page with the independent `pin`. The page shows the confidential service, separate from the existing PKCE browser client and any workspace installations. Only the canonical Poggle origin is fetched. Review the return addresses, service and agent scopes, event types and tool policy changes. Confirm explicitly within ten minutes. The server compares the fetched declaration again and checks the previous registration. A changed, disabled or duplicate client requires a fresh review or resolution by the platform owner. A matching client requires no write.

Handle the first secret only in the secret store for `admetos-poggle-access`. Keep it out of tickets, agent prompts, CLI arguments and reports. Leave both browser sign-in and existing service credentials intact during an update. Each organization still decides whether to install or approve changed tools. See the [operator procedure](https://docs.admetos.si/poggle/registration).

With the workspace packages built, run `pnpm run test:release` here to generate the actual shared login assets and run the full Accounts suite. Set `POGGLE_MANIFEST_JSON` to the absolute path of the reviewed Worker manifest for the optional release fixture. To exercise the compiled Accounts module using the [signup rehearsal](../../docs/signup-pilot.md), supply the same file and the independently reviewed `POGGLE_MANIFEST_PIN`. The test provides local DNS replies and the manifest, captures mail locally, verifies operator access and checks that no workspace installation appears. Set `COMPANY_BROWSER=1 POGGLE_BROWSER=1` with Playwright and `CHROMIUM_PATH` to exercise the actual forms against that local Worker. Use `POGGLE_OPERATOR_E2E=1` with the [private integration test](../poggle-access/README.md) for the full local registration and gateway flow.

## Installations

A manifest declares; an installation grants (ADR 0010). One row per org and
app in `appInstallation`: the scopes granted (the app's declared scopes less
`openid`, `profile`, `email`, `offline_access`, `org:admin`), who installed it,
`active` or `removed`. Org owners and admins install on `/install` and remove
on `/orgs/<slug>`; members cannot. Installing again reactivates the row
with the scopes the app declares then. Removing it refuses the next machine
token at once; issued ones last until they expire (5 minutes).

An installation also records the event types it grants: the manifest's
`events.subscribes` filters at install. The event bus asks for an app's grant
on every subscribe, cursor read, machine-token publish and delivery through the
`InstallationDirectory` entrypoint (`src/index.ts`, RPC over a service binding,
no URL; `installationGrant` in `src/installations.ts`), so on the bus a removed
app stops at once, issued tokens included (`docs/specs/events.md`,
"Installations").

Operators seed a first-party app (`publisher.firstParty`) in one org:

```ts
await installFirstPartyApp(auth, env, { org: "acme", appId: "operate" }, { headers: operatorSessionHeaders });
```

## Console

`/` and `/orgs/<slug>` (`src/members.ts` for the rules, `specs/console.md`
for the spec). Everyone in an org sees its members and installed apps; owners and admins invite
by email, change roles, remove members, remove apps and rename the org. Nobody
hands out a role above their own, only an owner touches an owner, and the last
owner can be neither demoted nor removed. Better Auth's organization endpoints
enforce the same rules; the console checks first so it can say why. Every post
is same-origin and checked against the viewer's role in the org named in the
path, and ids from another org are refused.

Invitations go through the organization plugin and last 48 hours. The console
sends the mail through the `Mailer` port itself (so outside localhost without
Postmark it fails closed) and withdraws the invitation when sending fails.
Inviting the same address again resends it. Each sender sends at most 20 an hour.

Ending a session on `/` revokes it through Better Auth, so back-channel logout
fires exactly as on sign-out. Session tokens never reach the page.

Anyone may leave an org except its last owner. Removing or leaving revokes
that person's refresh tokens for the org, forgets their consents there
(`revokeOrgAccess`), ends their sessions in it (a leaver keeps the session
they left from) and publishes `com.admetos.accounts.member.removed`; a role
change publishes `member.role_changed`. Token exchange for the gateway is
refused from then on. App access ends at the next refresh; issued access tokens
live out their 15 minutes. The plugin's JSON endpoints run the same hook
(`src/auth.ts`), so no path skips it.

An owner deletes a team workspace from its page by typing its handle; a
personal workspace is never deleted. Deleting ends every installation, agent,
consent, refresh token and session in it except the owner's, then publishes
`organization.deleted`.

Owners and admins read the workspace's audit log at `/orgs/<slug>/audit`
(`src/audit.ts`): sign-ins, failures and lockouts, two-step and password
changes, membership, installs, token exchange and agent changes. Rows are
append-only (triggers refuse UPDATE and DELETE).

Sign-in guessing is limited per account and per address in D1
(`src/limits.ts`, `src/security.ts`; `specs/sign-in.md`, "Guessing limits").

Platform events wait in an outbox (`src/outbox.ts`) and are published to the
bus with a token Accounts signs itself, right after the action and again from
the cron every five minutes, which then runs retention (`src/retention.ts`,
ADR 0020): expired codes, sessions and limit rows, old sent events, audit rows
past `AUDIT_RETENTION_DAYS` and workspaces an erased account left empty, a
bounded batch per run.

Production: create the D1 database, put its id in `wrangler.toml`, apply
migrations with `wrangler d1 migrations apply admetos-accounts --remote`, set
the secrets with `wrangler secret put BETTER_AUTH_SECRET` and
`wrangler secret put POSTMARK_TOKEN`, and set `MAIL_FROM` to a Postmark sender
signature. Without Postmark, a non-localhost issuer refuses to send email, so
nobody can sign in by code, reset a password or be invited.

## Configuration

| Name | Kind | What |
| --- | --- | --- |
| `DB` | D1 binding | Accounts database |
| `ISSUER` | var | Issuer and base URL |
| `OPERATOR_USER_IDS` | var | Comma-separated user ids allowed to register apps |
| `BETTER_AUTH_SECRET` | secret | Signs cookies and OAuth state; encrypts the JWKS private keys |
| `POSTMARK_TOKEN` | secret | Postmark server token for code and invitation email |
| `MAIL_FROM` | var | Sender address (a Postmark sender signature) |
| `MCP_ORIGIN` | var | Origin of the MCP gateway; defaults to `https://mcp.admetos.org` |
| `EVENTS_URL` | var | The event bus: the console's activity feed, and where Accounts publishes its own events. Unset: they wait in the outbox |
| `POGGLE_METERS` | service binding | The private Poggle access service’s `PoggleMeters` entrypoint. Optional. Missing data leaves the workspace health page unavailable. |
| `GATEWAY_METERS` | service binding | The gateway's `AutonomyReports` entrypoint (`admetos-mcp`), for the Autonomy report. Unset: the page says the meters are not connected |
| `CARDS` | service binding | The card vault's `CardVault` entrypoint (`admetos-cards`, ADR 0036): the Cards pages, and Accounts' lifecycle events handed to it. Unset: no Cards pages or links |
| `AUDIT_RETENTION_DAYS` | var | Days the audit log keeps a row; default 400, never under 365 |
| `OUTBOX_RETENTION_DAYS` | var | Days a sent platform event stays in the outbox; default 7 |
| `[triggers] crons` | wrangler | Every five minutes: publish the outbox, then retention |

`migrations/` is generated from the Better Auth schema of the configured
plugins (`0002_device_code.sql` adds the device-authorization table,
`0003_app_installation.sql` the installations, `0004_agent_principal.sql`
agent principals, `0005_two_factor.sql` two-step verification; `0008_security.sql` the rate-limit
hits, the append-only audit log and the event outbox, which are Accounts' own tables;
`0009_data_rights.sql` the audit log's two exceptions: clearing an erased person's IP, and deleting rows a year old);
`test/migration.test.ts` fails if it drifts or a file is not applied.

Specs: `docs/specs/tokens.md`, `docs/specs/sign-in.md` and `docs/specs/console.md`.
