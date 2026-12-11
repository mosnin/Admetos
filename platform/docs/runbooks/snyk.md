# Snyk

Snyk scans the platform's dependencies (`snyk test`, open source) and its own code (`snyk code test`, static analysis). Dependabot (`.github/dependabot.yml`) already opens update pull requests; Snyk adds the vulnerability verdict and the code scan.

## What is in the repository

- `platform/.snyk`: the policy. Excludes build output, fixtures and tests; holds ignores.
- `pnpm snyk` in `platform/`: dependency scan across every workspace package, then the code scan. Fails on high or critical.
- `pnpm snyk:monitor`: records a snapshot in the Snyk org so new advisories against already-shipped versions alert without a new commit.
- `.github/workflows/platform-snyk.yml`: runs both on pull requests and weekly. It skips itself while the `SNYK_TOKEN` secret is unset, and GitHub Actions is currently blocked by billing, so until both are sorted the scan is run by hand.

## Owner setup, once

1. Create the Snyk org (free tier covers open source and code scans for public repositories).
2. Import the repository through Snyk's GitHub integration for pull request checks and fix pull requests, or rely on the workflow above. Either is fine; both is redundant.
3. Make a service account token in the org (Settings, Service accounts, role Developer). Store it as the repository secret `SNYK_TOKEN` and in Doppler (`admetos-infra`, `prd`) for local use.
4. Turn on Snyk Code in the org settings (it is off by default and `snyk code test` fails until it is).
5. Repeat the import for each product repository. Each product gets the same `snyk` script and a `.snyk` copied from this one.

## Running by hand

```sh
cd platform
doppler run --project admetos-infra --config prd -- pnpm snyk
```

Without Doppler, `SNYK_TOKEN=... pnpm snyk` or `npx snyk auth` once.

## When it fails

1. Upgrade first: `pnpm up <package>` or the Dependabot pull request, then rerun.
2. A transitive issue with no upgrade path: add a `pnpm.overrides` entry in `platform/package.json` pinning the fixed version, with a comment naming the advisory.
3. Not exploitable here (a dev-only tool, an unreachable code path): ignore it with a reason and an expiry of at most 30 days, `npx snyk ignore --id=<SNYK-ID> --reason="<why it does not apply>" --expiry=<YYYY-MM-DD>`, and commit the `.snyk` change in its own pull request so it is reviewed. Never ignore without an expiry.
4. A code finding that is a false positive: ignore it in the Snyk UI with the reason, not in code.

## Severity

High and critical block. Medium and low are read weekly from the monitor snapshot and fixed with the regular dependency updates.
