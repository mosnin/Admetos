# Admetos dashboard recovery

23 December 2026 · Isolated candidate based on `b267d852`

## Deployment boundary

The public apex still uses the Accounts overview. Preserve `DASHBOARD_READY=false`, existing operator and owner grants, data, keys, product domains and callbacks. The dashboard is a confidential client of Accounts. Each product owns its own application and dashboard.

The observed Cloudflare versions before this work were edge `6615db91-f848-41e3-a040-f54454e595bc`, Accounts `2bb49297-cfda-4ebf-9a29-e1a9bb39e46e` and web `e32b873c-c980-4dc4-bf67-35ce9f55e435`. Recheck the deployment before any change. The published [manifest](https://admetos.si/.well-known/admetos-app.json) matched [the web manifest](../apps/web/admetos-app.json). The dashboard client was absent at inspection.

## Route ownership in the candidate

| Location | Owner and behavior |
| --- | --- |
| `/dashboard` | Accounts until enabled. The isolated test enables the existing React application with a Vite base of `/dashboard/`. |
| `/dashboard/overview`, `/dashboard/new`, `/dashboard/workspaces` | Accounts retains the original overview, role-specific administration link, creation and workspace directory. |
| `/dashboard/products`, `/dashboard/products/:product`, `/dashboard/agents`, `/dashboard/activity`, `/dashboard/approvals` | Accounts retains the working directories, product detail and workspace query. |
| `/account`, `/orgs/:slug`, `/admin`, `/operator/apps` | Accounts owns identity, membership, administration and client registration. |
| `/auth/login`, `/auth/callback`, `/auth/logout`, `/auth/backchannel-logout`, `/api/*` | The web Worker owns its callback and session vault when enabled. The same-origin sign-out also uses Accounts logout. |
| Other dashboard paths | The web app handles routes such as Work, Members and agent detail. Product-owned records keep their external resolver. |

The workspace switch goes through the Accounts picker. A new authorization starts at Home, discards the old deep link and replaces the vault record. Requests from a page carrying an earlier context receive 409 and reload without retrying the action. Session credentials stay in the Worker. The aggregate Home operation is pending, so the pilot uses the existing workspace setup and activity reads with links to Accounts. Work can show the activity feed independently of the records table.

## Reproduce the checks

From `platform`, use Node 24, pnpm, Python 3 and the repository workerd binary. The icon sync script uses placeholders without the licensed icon source. A placeholder build cannot establish final visual fidelity.

```sh
set -eu
pnpm install --frozen-lockfile --filter @admetos/web... --filter @admetos/edge... --filter @admetos/accounts...
pnpm --filter @admetos/web typecheck
pnpm --filter @admetos/edge typecheck
pnpm --filter @admetos/web test
pnpm --filter @admetos/edge test
pnpm --filter @admetos/web exec vite build --base=/dashboard/

temp=$(mktemp -d)
npm install --prefix "$temp" --no-audit --no-fund --ignore-scripts miniflare@4.20260730.0
export PILOT_MINIFLARE="$temp/node_modules/miniflare"
export MINIFLARE_WORKERD_PATH=$(realpath node_modules/.pnpm/@cloudflare+workerd-linux-64@*/node_modules/@cloudflare/workerd-linux-64/bin/workerd)
for app in accounts web edge; do
  case "$app" in
    accounts) entry=src/index ;;
    web) entry=worker/entry ;;
    edge) entry=src/apex ;;
  esac
  apps/web/node_modules/.bin/esbuild "apps/$app/$entry.ts" --bundle --platform=node --conditions=workerd,worker,browser --target=es2022 --format=esm --external:cloudflare:* --outfile="$temp/$app.mjs"
done
node apps/accounts/scripts/verify-signup.cjs "$temp/accounts.mjs" "$temp/web.mjs" "$temp/edge.mjs"
```

The integration harness runs bundled Accounts, edge and web Workers with disposable D1, local mail capture and a session vault. It registers the published manifest in the local database, returns to a requested page, switches personal → team → personal, rejects unrelated workspaces and stale reads and writes, and checks both sessions after logout. The Events service returns a controlled empty feed. The integration harness stubs static assets. A separate local Chromium walkthrough used the Vite output. Neither check authenticates a production user.

## Remaining service dependencies

The [client operation inventory](../apps/web/src/client/port.ts) declares 14 pending operations.

| Operations | Required service |
| --- | --- |
| `home` | Combine authorized approvals, agents and activity (ADR 0051). |
| `agents`, `agent`, `setAgentPaused` | Agent registry, scorecards, mandates and Govern pause or resume for a person. |
| `approvals`, `decide` | Govern queue and voting with a person token. |
| `records` | Per-agent run records from the cross-product links graph. |
| `cards` | Card vault read for the signed-in person. |
| `mandates`, `revokeMandate` | Mandate store read and authorized revocation. |
| `policies` | Govern policy read. |
| `audit` | Accounts audit log JSON. |
| `chat`, `send` | Agent conversations and message delivery. |

A client method alone does not prove a working service. The inspected web deployment lacked the Drive and collaboration bindings. Verify the Events and billing URLs, event delivery, wallet, connection services and realtime configuration separately. Never substitute fixture data for a failed dependency.

## Before live verification

1. Use a verified operator session and any required Administration unlock. Review the `admetos` manifest in [Register app](https://admetos.si/operator/apps). Check for an existing registration again. Preserve existing clients and secrets. The callback must be `https://admetos.si/auth/callback`.
2. Transfer any one-time secret directly to the web Worker's private secret store. Keep credentials out of source, logs and chat. Preserve the existing session key. The general Wrangler defaults use different origins. Follow the [apex pilot settings](signup-pilot.md).
3. Verify the candidate with restricted access at the registered origin, including callback and API routes. The disabled public router alone cannot exercise this client. Keep the public route on Accounts during verification.
4. Check a real sign-in, reload, workspace change and return, a stale tab, authorized directories and owner access, logout and a fresh protected request. Confirm that each product still opens on its own domain. Capture results without personal data.
5. Public activation is a separate release decision. Preserve a rollback to the previous Workers with the native overview enabled. Never roll back account data to roll back the dashboard.
