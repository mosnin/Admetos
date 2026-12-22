# Admetos signup pilot

22 December 2026

## Public entry

The apex site serves the platform marketing build. The Admetos Labs site stays on admetos.org. The www host redirects reads to the apex. Use https://admetos.si/signup to create an account by email. After the code and name steps the Accounts console opens at `/account`. Here a person can create an organization.

`/dashboard` leads to Accounts during initial registration. Keep the dashboard switch off until an authenticated operator registers the web client and a real callback works. The gateway also requires its own registration and a verified workspace grant. No first signup receives platform privileges. Organization membership alone never makes someone a platform operator.

## Cloudflare configuration

The following settings describe the December pilot. The general portfolio Wrangler configuration is separate. Check the current Cloudflare deployment and its version before any subsequent release. Preserve the existing secrets, including the Accounts signing secret and the web session key.

1. Bundle `apps/accounts/src/index.ts` with the public assets from `apps/accounts/public`, including the font and brand mark. Bind the Accounts D1 database as `DB`. Use `ISSUER=https://admetos.si`, `MAIL_FROM=accounts@notify.admetos.si`, a sender restricted `EMAIL` binding, and the Turnstile keys for the apex. Provision `BETTER_AUTH_SECRET` once. Keep the operator list empty until the verified identity is confirmed. The `GATEWAY_METERS` binding uses `AutonomyReports`.
2. Events has its own D1 database, webhook key, both queues, the installation and approval bindings to Accounts, and its two SQLite Durable Object classes. The MCP gateway has its own meters database and four SQLite Durable Object classes. Neither service has a public route in this pilot. Do not infer delivery or a working plugin from these bindings. Scheduled maintenance and publication remain separate work.
3. Build the web client with `vite build --base=/dashboard/`. Use its dist assets and the web Worker entry in `apps/web/worker/index.ts`. Bind `ACCOUNTS`, `EVENTS`, `ASSETS` and the SQLite session vault. Set the issuer and app origin to https://admetos.si and `DASHBOARD_BASE=/dashboard`. Keep the client secret in the Worker secret store after registration.
4. Use `apps/edge/src/apex.ts` for the two Admetos host routes only. Bind `ACCOUNTS` and `WEB` to their Workers. Bind `ASSETS` to the static platform site with the Worker first for all paths. Publish the current web manifest at `/.well-known/admetos-app.json`. Build site sign in links to `/login`. Check CSS, script hashes and fonts after refreshing the marketing snapshot. Leave `DASHBOARD_READY=false` for signup.
5. For rollback preserve the D1 stores, users, keys and queues. If the dashboard fails, restore the Accounts route. Never select the Accounts build that failed the consecutive request test below.

## Runtime regression

A cached Better Auth instance could retain a promise from a finished request. Loading a health page first then requesting the account page reproduced HTTP 500 in workerd. Auth initialization now belongs to each invocation. Test on the bundled Worker with local D1 and an in memory mail recipient. This exercises the application through organization creation and rejects operator access for the ordinary new account. It does not establish production inbox delivery or a live Turnstile pass.

Run in the platform workspace after installing dependencies. The test uses Node 24, Python 3, the Miniflare 4 API and a workerd binary supporting December 2026. The repository version of workerd includes Node compatibility by default at this date.

```sh
set -eu
temp=$(mktemp -d)
npm install --prefix "$temp" --no-audit --no-fund --ignore-scripts miniflare@4.20260730.0
export PILOT_MINIFLARE="$temp/node_modules/miniflare"
export MINIFLARE_WORKERD_PATH=$(realpath node_modules/.pnpm/@cloudflare+workerd-linux-64@*/node_modules/@cloudflare/workerd-linux-64/bin/workerd)
node_modules/.pnpm/esbuild@0.28.2/node_modules/esbuild/bin/esbuild apps/accounts/src/index.ts --bundle --platform=node --conditions=workerd,worker,browser --target=es2022 --format=esm --minify --external:cloudflare:* --outfile="$temp/accounts.mjs"
node apps/accounts/scripts/verify-signup.cjs "$temp/accounts.mjs"
```

## Activation evidence

Confirm the verified person before explicitly assigning operator access. Register the dashboard using its published manifest and configure its confidential client through the normal operator flow. Verify the callback, workspace selection and logout. Keep a separate check for the first Govern decision, Symbolic revision and Poggle receipt. The first retry must produce no second effect.
