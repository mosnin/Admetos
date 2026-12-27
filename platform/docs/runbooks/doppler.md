# Doppler

Doppler holds every environment variable for the platform and the products. Nothing in this repository holds a value: the files here only say which Doppler project and config each app reads, and where Doppler pushes it.

## Layout

- One Doppler project per deployable app: `admetos-accounts` ... `admetos-web` for the platform Workers, `admetos-site` for the admetos.org site, `admetos-collab` for `@admetos/collab`, `admetos-infra` for Terraform, and one per product (`operate`, `companyos`, `govern`, `glove`, `symbolic`, `stored`, `tellme`, `marketer`, `cadre`, `scalar`, `poggle`, `podium`, `pipes`, `swarms`).
- Three configs in each: `dev` (local), `stg` (preview and staging), `prd` (production). Personal branch configs (`dev_<name>`) are fine for local work and never synced.
- `platform/doppler.yaml` links every platform app at once: run `doppler setup` in `platform/` and each app directory resolves its own project. `doppler.yaml` at the repo root links the site.
- `platform/infra/doppler/products/<project>/doppler.yaml` is the file to copy to each product repository's root.
- [doppler-inventory.md](doppler-inventory.md) lists every variable each app reads, generated from the code. It is the checklist for filling a config.

## Sync targets

Doppler pushes each config to where the app runs. Set these up once per project, for `stg` and `prd` (`dev` is read locally with `doppler run`).

| Runs on | How Doppler gets there |
|---|---|
| Cloudflare Workers | Doppler's Cloudflare Workers integration, one sync per Worker script (`admetos-accounts` and so on, plus each `-preview` script for `stg`). Secrets go in as Worker secrets; the plain values in `wrangler.toml` `[vars]` stay in the repo and are not duplicated here. |
| Vercel | Doppler's Vercel integration, `prd` to Production and `stg` to Preview. `NEXT_PUBLIC_*` values are build-time, so a change needs a redeploy. |
| Convex | No native integration. `platform/infra/doppler/sync-convex.sh` with a service token for the config and the deployment's `CONVEX_DEPLOY_KEY`. It skips `NEXT_PUBLIC_*`, which belong to Vercel. Run it after changing a Convex value. |
| Fly | Doppler's Fly integration, or `doppler run -- fly secrets import` for one-off syncs. |
| Render | Doppler's Render integration. |
| Docker (Podium) | `doppler run -- docker compose up -d`, or a service token in the host's environment with `doppler run` as the entrypoint. |
| Terraform | `doppler run --project admetos-infra --config prd -- terraform apply` (see [cloudflare.md](cloudflare.md)). |

## Global MCP settings

Keep all gateway profile, batch, browser origin and route settings aligned with the [rendered deployment](mcp.md#enterprise-deployment-contract). The lists in `MCP_ROUTES` and `MCP_BROWSER_ORIGINS` are JSON strings. Require owner review for changes even though these values are configuration. Store `MCP_CLIENT_SECRET` as a Worker secret. The name `POLICY_SECRET` appears in the [inventory](doppler-inventory.md) because development can read it. Exclude it entirely from enterprise targets. The service token comes from Accounts.

## Observability variables

Every platform Worker logs through `@admetos/sdk` and reads these, whether or not its own code names them:

| Variable | Secret | Purpose |
|---|---|---|
| `AXIOM_TOKEN` | yes | Axiom ingest token. Unset means logs stay on the console only. |
| `AXIOM_DATASET` | no | Dataset for log lines. |
| `AXIOM_TRACES_DATASET` | no | Dataset for spans, sent over OTLP when no other collector is set. |
| `AXIOM_URL` | no | Edge ingest host, when the org uses one. |
| `AXIOM_LOG_LEVEL` | no | Lowest level sent: `debug`, `info` (default), `warn`, `error`. |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | no | Another OTLP collector; wins over Axiom for spans. |
| `OTEL_EXPORTER_OTLP_HEADERS` | yes | Headers for that collector. |

Put them in each Worker project, or keep them in one shared `admetos-observability` project and reference them (`${admetos-observability.prd.AXIOM_TOKEN}`) so the token rotates in one place.

## Turnstile and Cloudflare

After `terraform apply`, copy each domain's Turnstile keys into that product's project: the secret as `TURNSTILE_SECRET_KEY`, the site key as `NEXT_PUBLIC_TURNSTILE_SITE_KEY` (Next.js) or `TURNSTILE_SITE_KEY` (Workers).

## Adding a variable

1. Read it in code.
2. Run `node platform/infra/doppler/inventory.mjs <apps.json>` and replace the tables in doppler-inventory.md. `apps.json` lists `{ project, repo, repoName, paths, target }` per app; keep it outside the repository because it holds local paths.
3. Add the value in Doppler for `dev`, `stg` and `prd`. The syncs carry it out; Convex needs `sync-convex.sh`.

## Rotating

Change the value in Doppler. Workers and Fly pick it up on the next sync (immediate); Vercel needs a redeploy for build-time values; Convex needs `sync-convex.sh`. Revoke the old value at its issuer after the sync.

## Access

- People: Doppler workspace roles, `dev` read for engineers, `stg` and `prd` read for maintainers only.
- Machines: one read-only service token per config per sync target, never a personal token. CI and scripts get service tokens through their own secret store.
