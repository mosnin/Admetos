# 0045 Developer platforms connect to the account, directly

Status: accepted (2026-12-08). Extends ADR 0035 (account-level connections). Builds on 0025 and 0026 (policy, declarations, held calls), 0031 (mandates), 0032 (compensations) and 0021 (traces). Events are ADR 0046.

## Context

ADR 0035 made a connection the account's, behind one service and one consent screen, with Composio as the only provider. That fits SaaS apps a person reads and writes (Gmail, Slack, Notion). It fits the platforms that build and run software poorly:

- **GitHub.** Composio connects GitHub as an OAuth app: one long-lived user token, with the reach of the person who consented, to every repository they can see. GitHub's own answer for automation is a GitHub App: an installation the account owner picks repositories for, and installation tokens minted per call that last an hour and can be narrowed to one repository and the permissions one call needs ("Generating an installation access token for a GitHub App").
- **Vercel.** Access is an integration installed on a team or personal account. Vercel returns the person to the integration's redirect URL with a single-use `code`, `configurationId` and `teamId`, exchanged once at `POST https://api.vercel.com/v2/oauth/access_token` for a token scoped to that installation. API calls on a team's installation name the team with `teamId`.
- **Cloudflare.** OAuth 2.0 with PKCE at `dash.cloudflare.com/oauth2/auth` and `/oauth2/token`. Access tokens expire and are renewed with a refresh token. The REST API is `https://api.cloudflare.com/client/v4`.

All three are destructive in ways Gmail is not: a deploy, a rollback, a deleted DNS record or a force-pushed branch takes production with it. ADR 0025 already has the vocabulary for this (effect, environment, areas). Today no connections tool uses it, because ADR 0035 decided that third-party records have no deploy environment. For these platforms they do.

A person or an org should connect each platform once, in Accounts. Every product and agent then uses that connection under the same governance as any other gateway tool.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **First-party connectors for GitHub, Vercel and Cloudflare**, in the connections service (`apps/connections/src/github.ts`, `vercel.ts`, `cloudflare.ts`), behind one port in the contracts: `DirectConnector` (`begin`, `complete`, `execute`, `remove`). These three files are the only code that knows each platform's API. A connection made this way has `provider` equal to its toolkit slug. | The platforms' own credential models (per-call installation tokens, per-installation tokens, refreshable OAuth) are the point. A generic adapter flattens them into one long-lived token. |
| 2 | **Same catalog, grants, receipts and gateway as ADR 0035.** The three toolkits replace Composio's GitHub entry in `CONNECTIONS_CATALOG` and carry `via: "direct"`. Each tool has a JSON Schema (`inputSchema`), and the service refuses arguments outside it (`argumentsMatch`, a closed subset validator). It also refuses any undeclared tool on a direct connection. `mayUse`, receipts, events, Instant and lifecycle are unchanged. | One place to grant and revoke, one MCP manifest, one policy plane. |
| 3 | **Declared effects (ADR 0025).** Reads are `read` with `untrusted` output. `github_create_branch` is a `write` with a real inverse (`github_delete_branch`, argument pointers). Issues, comments, pull requests and DNS records are `write` and `manual`, because their ids exist only in the result and pointers into `/result` do not resolve yet (ADR 0032). Merge, force update, delete branch, deploy, promote, rollback, delete project, delete DNS record and purge cache are `destructive`. | Govern holds what it should without learning anything new. Under the floor, `destructive` means two approvals for an agent (an agent and a person). |
| 4 | **Deploy environments are declared.** Vercel's deploy and env-var tools read the environment from their own `environment` argument (`production`, `staging`, `development`). A missing or unknown value counts as production. Promote, rollback, delete project and every Cloudflare write are fixed to `production`. `vercel_create_env_var` adds the `secrets` area. The conformance checks `policy.environment-declared` and `policy.declarations-match-tools` hold for the manifest. | The floor already denies an agent's write to production and asks an admin for anything touching secrets. A production deploy is therefore a person's act. An agent may deploy to staging with two approvals, or to a preview the same way. |
| 5 | **GitHub: a GitHub App, two steps, proven.** Connect opens `https://github.com/apps/<slug>/installations/new`. GitHub returns to the setup URL with `installation_id`, which GitHub documents as spoofable. So that is only a candidate: the service sends the person on to `github.com/login/oauth/authorize` with `state` and an S256 `code_challenge`. On return it exchanges the code with `code_verifier` and pages `GET /user/installations` until it finds the candidate. Only then is the connection active. The user token is discarded. Each call mints an installation token (`POST /app/installations/{id}/access_tokens`) with an RS256 app JWT, narrowed to the call's repository and the least permissions for that tool. That token is used once and never stored. | Nothing long-lived exists to steal. An installation id from a URL never links an account the person cannot reach. |
| 6 | **Vercel: an integration.** Connect opens the integration's install URL. On return the service exchanges the `code` once and checks that the `configurationId` Vercel named is the `installation_id` the code was issued for. It keeps the team (or user) as the connection's scope and sends `teamId` on every team call. The token is sealed. Removing the connection calls `DELETE /v1/integrations/configuration/{id}`. | The token Vercel issues is per installation and does not expire. Sealing it and removing the installation at disconnect is all that can be done; the connections page says so ("Long-lived"). |
| 7 | **Cloudflare: OAuth with PKCE**, scopes set by the operator (`CLOUDFLARE_SCOPES`, as `GET /client/v4/oauth/scopes` names them), never in code. The connection is the first account the token reaches (`GET /accounts`). Access and refresh tokens are sealed. A token within 60 seconds of expiry is renewed before the call and sealed again; a lost write costs one extra renewal. Disconnect revokes the refresh token. | Renewal is the platform's model. Doing it at call time needs no scheduler and never hands an agent a dead token. |
| 8 | **The link is bound to one browser and one person.** `startDirect` stores `sha256(state)`, the PKCE verifier and the person who started in `link_states`, with a 15-minute life. Accounts keeps `state` in a `__Host-` HttpOnly, Secure, SameSite=Lax cookie with the org and connection (the platforms return to one registered URL with no org in it). The link route forwards only named parameters. Every step checks: same person, same state (constant time), not expired, and an account not already connected (`provider_account_id` is unique). A refusal marks the connection `failed`, and the page says why. | A stolen redirect URL, a forged `installation_id` or another member's browser gets nowhere. |
| 9 | **Credentials are sealed, never logged.** AES-256-GCM with the connection id as additional data (`CONNECTIONS_SEAL_KEY`, 32 bytes base64, `v1:` prefix for rotation). Only the service opens them, only to make a call or remove the installation. No credential, code, verifier or provider error text reaches a log, a receipt, an event or a client. | ADR 0035's rule for secrets, now that the service holds some. |
| 10 | **Every outbound call has a deadline (20 s) and `redirect: "error"`.** The trace is carried by the request's `withTrace` context as in ADR 0021. Outcomes map to the closed error codes: 429 and 5xx are `provider_unavailable`; 401 and 403 are `not_connected`; 400, 404 and 422 are `invalid_arguments`; anything else is `provider_error`. | Determinism and safety rules of the platform. |
| 11 | **Fallback, not a fork.** A direct toolkit whose connector is not configured (no GitHub App registered, for instance) still connects through the provider adapter, exactly as before. Accounts sends the direct callback and simply looks again on return. | Deployments keep working before the owner registers anything; the change is additive. |
| 12 | **The connections page answers "is every agent's access short-lived".** The service reports for each connection what an agent's call carries (`TokenLifetime`: `per_call`, `renewing`, `long_lived`, `provider`) and when it was last used. Accounts renders a table (connection with brand mark and account, owner, used by, token, last used, status) under one health line: "N of M connections give agents short-lived tokens · target 90%", with a meter and a link to the long-lived ones. Health is a word or a chip, never a dot. | It answers the question an admin has, with data the service already holds. |

## Invariants, as tests

`apps/connections/test/devplatforms.test.ts`, `apps/accounts/test/connections.test.ts`, `packages/conformance/test/developer-events.test.ts`:

- GitHub links only when the authorized person can see the installation. A forged `installation_id` is refused as `mismatch`, and the connection is `failed`.
- Another person, or the wrong state, cannot advance a link. An expired link is refused.
- Each GitHub call mints a token narrowed to the call's repository and the tool's permissions, signed by the app key (a PKCS#1 key is accepted). The token never reaches the database.
- Arguments outside a tool's schema never reach the platform.
- A Vercel token is sealed: no stored row, receipt or event contains it. Team calls carry `teamId`.
- A Cloudflare token near expiry is renewed before the call, and the new one is sealed.
- Disconnecting removes the installation at the platform.
- Every declared tool's arguments are its schema's properties, and every deploy-shaped tool declares an environment.
- An Accounts link cookie is `__Host-`, HttpOnly, Secure, SameSite=Lax and cleared when the link ends. A browser without it gets nowhere.
- Tools from another org's connection are never listed or run.

## Security boundary

- The connections service is the only holder of the GitHub App private key, the Vercel and Cloudflare client secrets, the seal key, and every sealed credential. Accounts holds none of them. It sees `state` only as a cookie value in the person's browser and forwards it to the service, which keeps only its hash.
- Products and agents never see a platform token. They call `POST /v1/execute` or the gateway, as in ADR 0035.
- Policy is Govern's, at the gateway: the floor's production deny, two approvals for destructive calls by agents, and an admin's approval for the `secrets` area, all on top of grants. The product path stays under the product's own policy (ADR 0035 consequence).

## Solo account

A person with only their personal workspace connects GitHub, Vercel or Cloudflare from the same screen, for themselves, with the same two clicks the platform asks for. Nothing else is needed: no org, no admin, no grant (their own connection is theirs, ADR 0035 decision 4). An agent they run still needs the connection granted to it by id, one choice on the connection's page.

## How products adopt it

Nothing changes for a product that already calls `@admetos/sdk/connections` or the gateway. It lists tools, and the direct toolkits now appear with schemas. To launch a connect, a product links to `/orgs/<slug>/connections?toolkit=github&return_to=<its page>` as before. Symbolic's deployment intake is the first consumer of the events (ADR 0046).

## Migration

1. Apply `apps/connections/migrations/0002_direct_connectors.sql`. It adds three nullable columns and two tables, so existing rows are untouched.
2. Until an owner registers the platforms below, GitHub keeps working through Composio (decision 11). The three GitHub tools the catalog had before (`github_list_repository_issues`, `github_create_an_issue`, `github_create_an_issue_comment`) keep their names and their Composio slugs. The new tools are named for the direct connector, and Composio may not have a tool of the same slug, so on the fallback they can answer `provider_error`. Registering the App removes the gap.
3. Existing Composio GitHub connections keep running. A person moves one by connecting GitHub again (now through the App) and disconnecting the old one. Nothing is migrated silently, because the consent is different.

## Owner steps

Done once per deployment, outside the code. Secrets go through `wrangler secret put` and never into the repository.

1. **GitHub App** (GitHub, Settings, Developer settings, GitHub Apps, New):
   - Callback URL and Setup URL: `https://<accounts>/connections/link/github`. Turn on "Redirect on update".
   - Do not tick "Request user authorization (OAuth) during installation"; the service asks in a second step.
   - Webhook URL: `https://<connections>/v1/webhooks/github`, with a webhook secret.
   - Repository permissions: Contents read and write, Issues read and write, Pull requests read and write, Actions read, Metadata read.
   - Events: Push, Pull request, Workflow run (installation events are always sent).
   - Generate a private key.
   - Set `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, and as secrets `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_PRIVATE_KEY` (the PEM) and `GITHUB_APP_WEBHOOK_SECRET`.
2. **Vercel integration** (Vercel, Integrations Console, Create):
   - Redirect URL: `https://<accounts>/connections/link/vercel`.
   - Webhook URL: `https://<connections>/v1/webhooks/vercel`, with the deployment events (created, ready, error, canceled, promoted) and integration configuration removed.
   - API scopes: projects and deployments read and write, environment variables write.
   - Set `VERCEL_INTEGRATION_INSTALL_URL` (`https://vercel.com/integrations/<slug>/new`), `VERCEL_CLIENT_ID`, and the secret `VERCEL_CLIENT_SECRET`. It also signs webhooks.
3. **Cloudflare OAuth client**: redirect URI `https://<accounts>/connections/link/cloudflare`. Set `CLOUDFLARE_CLIENT_ID`, the secret `CLOUDFLARE_CLIENT_SECRET`, and `CLOUDFLARE_SCOPES` (space-separated, from `GET /client/v4/oauth/scopes`, covering accounts, zones and DNS read and edit, cache purge and Workers scripts read). Set `CLOUDFLARE_WEBHOOK_KEY` (32 or more random bytes) for ADR 0046.
4. `CONNECTIONS_SEAL_KEY`: 32 random bytes, base64. Losing it makes every sealed credential unreadable (calls answer `provider_unavailable`), and people reconnect.
5. Run the migration, deploy connections, then Accounts.

## Rejected

- **Keep GitHub on Composio.** It stays as the fallback, but as the default it means one long-lived token per person with their full reach, against GitHub's own guidance for automation.
- **GitHub "Request user authorization during installation".** It merges the two steps but gives GitHub's `state` no documented role on the install URL. Since `installation_id` is spoofable either way, proof still needs the user token. Two explicit steps keep the proof in one place.
- **Store GitHub installation tokens and reuse them for an hour.** Saves one request per call, but adds a stored secret, loses per-call narrowing, and needs a cache that can serve a token for the wrong repository.
- **Personal access tokens pasted into Accounts.** Zero platform registration, but the person picks the reach, it never expires on its own, and nothing proves whose it is.
- **One generic OAuth connector configured by data.** Each platform's proof, renewal, scoping and removal differ. A generic one either ignores them or becomes three connectors behind flags.
- **Letting agents deploy to production with approvals.** The floor's production deny is older than this ADR and holds everywhere. A person deploys to production; an agent prepares it on staging.

## Consequences

- The catalog grows by contracts change only, as before. The three connectors are reviewed code with their own fakes in the tests (no network).
- The Vercel install URL carries no `state`, so the browser cookie and the person check are what bind a return to its start. A person tricked into finishing someone else's install can still only connect a team they themselves belong to, because the code is theirs. That is the remaining confused-deputy risk.
- `/result` pointers (ADR 0032) would let issues, pull requests and DNS records declare real inverses. Until then they are `manual`.
- The health line's 90% target is a constant in Accounts. Making it a policy setting is later work.
