# 0065 Infrastructure as code: Cloudflare, Doppler, Axiom and Snyk

Status: accepted (2026-12-11). Builds on ADR 0029 (spans over OTLP) and ADR 0021 (the edge router).

## Context

The platform and the products run on Cloudflare Workers, Vercel, Convex, Fly, Render and Docker. Zone settings, firewall rules, secrets and log shipping were set by hand in each vendor's dashboard, so nothing said what production should look like, a missed setting on one domain went unseen, and a secret had no single place to rotate.

## Decision

1. Cloudflare is described in Terraform under `platform/infra/cloudflare`: one module per domain applies the same zone settings, managed WAF and OWASP rules, rate limits on sign-in and API paths, bot protection, cache rules and security headers, scaled to the zone's plan. Origins are variables: Vercel's published records or the edge Worker, never an address guessed here. State lives in a private backend the owner chooses, never in the repository.
2. Doppler holds every variable. The repository says which project and config each app reads (`doppler.yaml`) and where Doppler syncs it; values never enter the repository. Convex, which Doppler cannot sync, gets a script.
3. Logs leave a Worker through a port, `LogSink` in `@admetos/sdk/logs`, installed from the environment by the `tracingFromEnv` call every Worker already makes. Axiom is one adapter; memory and console are the others. Unset, nothing changes. Records are sanitized before they leave.
4. Snyk scans dependencies and code with a policy in the repository. Ignores carry a reason and an expiry.

## Consequences

- Every domain gets the same protection, and a difference between two domains is a reviewable diff.
- No vendor is required to run the platform: without Axiom the console line is unchanged, without Doppler `.dev.vars` still works, without Snyk Dependabot still updates.
- The owner holds the accounts, tokens and Terraform state; the runbooks under `docs/runbooks/` say what to create and in which order.
