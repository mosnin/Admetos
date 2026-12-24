# Orbit on Admetos

Release authorized on 23 December 2026. The visual treatment remains a candidate. It belongs to direct first use of Admetos, after a verified session exists. App authorization, invitations, recovery, shared workspaces and named sign-ins keep their existing destinations.

## What changes

- The account name uses the existing form and updates the personal workspace. The preceding sign-in styles, fonts, centered mark and the orbital horizon carry into first use.
- The external-account choice is optional. The Accounts service needs its own configured COMPOSIO_API_KEY and enabled configurations. Without eligible choices the screen is absent. The provider returns to the same session. Only an active account for that person in that workspace appears as linked. Keep provider names and consent. Leave out infrastructure credits.
- Creation stores a first agent identity and color through workspace setup. This operation installs no apps, invites nobody and grants no tool permissions. It does not provision a hosted runtime. Skipping preserves the workspace. When hosting is absent, the personal owner can reopen the skipped choice in Agents under Registered identities.
- The normal Open workspace button and an optional upward gesture lead to the dashboard. Reduced motion and the static fallback retain the action. No mock credentials, user data or simulated connection actions ship.

## Verification and release

From the platform directory, after installing the workspace and company dependencies, build with the existing account pipeline.

```sh
bash company/make.sh accounts
node apps/web/scripts/build-feedback.mjs
node apps/web/scripts/build-feedback.mjs --worker /tmp/accounts.mjs --company
```

Run the Accounts tests, including test/orbit.test.ts, and check the sign-in and consent paths with the Access wrapper. Local D1 tests must capture email locally and disable external requests. Test direct signup with and without an agent, deferred creation, an existing account and Poggle consent through the callback. Check the selected identity in the dashboard response. Test authorized and canceled provider returns separately with an enabled test integration.

The release target is the admetos-accounts Worker. Keep its existing runtime, named handlers and bindings. Check the active deployment before shifting traffic. To revert the UI, redeploy the previous Accounts version. No schema or credential change is required. Existing saved records stay in their normal tables.

The private candidate uses the existing glass orb and the same saved color palette through agent creation and the optional [overnight reveal](orbit-reveal.md). Third-party notices accompany the orb bundle. Earth lights use NASA Earth Observatory Black Marble 2016 imagery by Joshua Stevens, using Suomi NPP VIIRS data from Miguel Román at NASA GSFC. See the source citation in apps/web/src/onboarding/night.js.
