# 0009 Growth and operations stack across the ecosystem

Status: accepted (2026-12-07)

## Context
The ecosystem wants product analytics, error monitoring, metrics, ad and attribution tracking, lifecycle and transactional email, SMS, support chat, feedback, dependency scanning and durable jobs on every product. Fourteen products each wiring ten vendors their own way would make every vendor change a fourteen-repo migration, and AGENTS.md rules in several repos require vendors to stay optional and behind provider-neutral interfaces.

## Decision
One choice per job, one integration point per surface, all optional:

| Job | Choice | Where it plugs in |
|---|---|---|
| Product analytics, session replay, flags | PostHog | site-kit tag layer (`PUBLIC_POSTHOG_*`); server events from the Admetos event bus |
| Errors and tracing | Sentry | site-kit tag layer in browsers; each app's existing error hook on servers |
| Metrics, logs, dashboards | Grafana Cloud | OpenTelemetry export from Workers and apps; one stack, one folder per product |
| Tags, GA4, conversion APIs, attribution | GTM web container served through Stape (first-party tag server per brand), GA4, Dreamdata | site-kit tag layer; ad pixels and Dreamdata attach to the server container |
| Client pixels (fallback) | Meta, LinkedIn, X, Reddit, TikTok, Google Ads, Bing | site-kit `PUBLIC_*_PIXEL_ID`, marketing consent only |
| Consent | One banner per site, Google Consent Mode v2 | site-kit `consent`; analytics and marketing start denied |
| Transactional email | Postmark | one `TransactionalEmail` port per app (Cadre already has one) |
| Lifecycle email | Loops | fed from Admetos account and product events, not from each app |
| SMS | Bird | Admetos Accounts only (verification, security notices) |
| Support chat | Crisp (free plan) | site-kit tag layer |
| Feedback and roadmap | Featurebase | site-kit tag layer; one board per product |
| Dependency and code scanning | Snyk | GitHub integration on every repo, not a runtime dependency |
| Durable jobs | Trigger.dev | where a product has multi-step work that must survive restarts (event fan-out retries, email sequences, enrichment, media generation); not a replacement for Workers Queues on the event bus |

Rules:
- Every id comes from env. Nothing loads when its id is unset. A site with no env set loads no third-party code.
- Consent decides what loads: Sentry, Crisp and Featurebase are necessary; PostHog runs cookieless until analytics consent; GA4 needs analytics consent; pixels need marketing consent.
- Server-side first: once a brand runs a Stape tag server, its ad platforms receive conversions from the server container and the client pixels are switched off.
- Lifecycle email and attribution read the Admetos event bus, so a product does not integrate Loops or Dreamdata itself.

## Consequences
- Swapping a vendor touches the kit or one adapter, then each site re-vendors the kit.
- Keys are deployment configuration. None is committed; `.env.example` lists the names only.
