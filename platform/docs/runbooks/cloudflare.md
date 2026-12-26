# Cloudflare runbook

Everything Cloudflare does for the Admetos products is in `platform/infra/cloudflare` as Terraform (provider v5). Nothing is applied automatically. Decision: the goal's Edge row; ADR 0005, 0021, 0062.

## What it sets, per domain

| Area | What | Plan |
|---|---|---|
| Zone | Created or read (`manage_zone`), DNSSEC on | all |
| TLS | SSL full (strict), HTTPS always, TLS 1.2 minimum, TLS 1.3, HTTP/3, 0-RTT off | all |
| DNS | Vercel hosting: apex `A 76.76.21.21`, `www CNAME cname.vercel-dns.com` (Vercel's documented records). Edge hosting: proxied `AAAA 100::` placeholders and a route to `admetos-edge`. Anything else through `extra_records` | all |
| WAF | Cloudflare Managed Ruleset, OWASP Core Ruleset blocking at anomaly score 40 | Pro and above (Free gets Cloudflare's free managed rules) |
| Custom rules | Block probes (`/.env`, `/.git`, `/wp-`, `.php`, `/.aws`, `/.ssh`); challenge a sign-in POST with a leaked password; machine paths skip Super Bot Fight Mode | all (skip rule: Pro and above) |
| Leaked credentials | Detection on | all |
| Rate limits | Sign-in and token POSTs: 30 a minute per address and colo (Free: 5 per 10 s). APIs, MCP, webhooks: 600 a minute | all (API rule: Pro and above) |
| Bots | Free: Bot Fight Mode. Pro: Super Bot Fight Mode blocks definitely automated, verified bots allowed. Business: likely automated challenged. AI crawlers allowed unless `block_ai_crawlers` | all |
| Cache | Sign-in, API, MCP and webhook paths never cached; `/_next/static/`, `/assets/`, `/_astro/` cached a year at the edge; fonts and images follow the origin | all |
| Headers | Fill a missing HSTS (2 years, subdomains, preload), `nosniff`, `Referrer-Policy`; remove `X-Powered-By`. Never a CSP or Permissions-Policy (ADR 0021) | all |

Account-wide: Turnstile widgets (one per product, covering its sign-in hosts), R2 buckets (`admetos-drive`, `admetos-drive-preview`), and Workers custom domains for the platform Workers on `admetos.org`.

Domains come from the repositories (`domains.auto.tfvars`): admetos.org, operate.to, companyos.sh, govern.sh, glove.so, symbolic.sh, stored.to, tellme.sh, marketer.sh, cadre.to, tryscalar.xyz, poggle.xyz. Podium and Pipes have no domain in their repositories yet.

## Before the first apply (owner)

1. In Cloudflare, create an API token with: Zone (Zone, DNS, Zone Settings, Zone WAF, Firewall Services, Bot Management, Cache Rules, Transform Rules, Workers Routes) edit on the zones; Account (Turnstile, Workers R2 Storage, Workers Scripts) edit. Store it in Doppler project `admetos-infra` as `CLOUDFLARE_API_TOKEN`.
2. Put the account id in Doppler as `TF_VAR_account_id`.
3. Decide each zone's plan. The file assumes Pro for every brand; a Free zone still gets TLS, DNS, the free managed rules, Bot Fight Mode, one rate limit, cache and header rules.
4. Choose a state backend that is private and encrypted (state holds the Turnstile secrets). R2 through Terraform's S3 backend works: create a bucket by hand, then pass `-backend-config` values at init.
5. Decide `proxied` per Vercel-hosted domain. Vercel recommends DNS only, and its certificate renewal works either way with SSL strict. The WAF, rate limits, bot rules and cache rules act only on proxied traffic, so a domain left unproxied gets DNS, DNSSEC and Turnstile from this file and nothing else. The longer path is `hosting = "edge"`, which puts the brand behind the edge Worker (ADR 0008).

## Apply

```sh
cd platform/infra/cloudflare
doppler run --project admetos-infra --config prd -- terraform init
doppler run --project admetos-infra --config prd -- terraform plan -out plan.tfplan
# Read the plan. Existing records with the same name and type must be imported first:
#   terraform import 'module.zone["operate.to"].cloudflare_dns_record.vercel_apex[0]' '<zone_id>/<record_id>'
doppler run --project admetos-infra --config prd -- terraform apply plan.tfplan
```

For a zone that already exists, keep `manage_zone = false` (the default) so the zone is read, not created. Import any ruleset that already exists in a phase (a zone has one entrypoint ruleset per phase): `terraform import 'module.zone["<domain>"].cloudflare_ruleset.cache' 'zones/<zone_id>/<ruleset_id>'`.

## After the apply

- Registrars: set the name servers from `terraform output zones` for every zone that was created here.
- Turnstile: `terraform output turnstile_site_keys` gives each product's public key; `terraform output -json turnstile_secrets` gives the secrets. Put each secret in that product's Doppler project as `TURNSTILE_SECRET_KEY` and the site key as the product's public variable (`NEXT_PUBLIC_TURNSTILE_SITE_KEY` on Next.js, `TURNSTILE_SITE_KEY` on Workers). The products verify the token server-side on sign-in; Accounts does once both are set (`docs/specs/sign-in.md`, "Turnstile").
- [Files setup and verification](files.md) uses the R2 buckets named in `apps/drive/wrangler.toml`. Collab keeps no files (a comment links a Drive file by its URN), so it has no bucket.
- Check one host of each zone: `curl -sI https://<host>/` shows `strict-transport-security` and no `x-powered-by`; `curl -s -o /dev/null -w '%{http_code}' https://<host>/.env` answers 403 on a proxied host.

## Changing it

Edit the `.tf` files and open a pull request; the plan is the review. `terraform fmt -recursive -check` must pass. Never paste a token or an output secret into a commit, an issue or a pull request.

## Rollback

`terraform apply` of the previous commit. A rule that breaks a product can be turned off at once by setting its `enabled = false` and applying, or in the dashboard (then bring the file in line).

Decision: ADR 0065.
