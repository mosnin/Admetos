# Goal: one Admetos, twice as good

Set 2026-12-11. Every product runs under Admetos: one account, one workspace, one set of agents, one event bus, one bill. This file is the plan and the record of decisions; each item links to what shipped.

## Decisions

| Area | Decision | Why |
|---|---|---|
| Admetos dashboard | Rebuild `apps/web` on Podium's shell and structure (sidebar on the window, one inset card, view header), in the colours of the Admetos logo | One shell people already know from Podium; the platform stops looking like a different product |
| Onboarding | Port Chippi's onboarding flow (one question per screen, live preview, setup ledger) into `apps/web`, rewritten for Admetos: workspace, products, first agent, connect an AI client | Chippi's flow is the best one we have; Chippi itself is not changed |
| Agent identity | One agent face everywhere: the orb with eyes (SmoothUI AI Orb Face, MIT), colour chosen per agent, state shown by expression | Replaces per-product agent glyphs; colour is identity, never status |
| Realtime and collaboration | Build a provider-neutral collaboration package (presence, broadcast, shared storage on Yjs, comments, threads, notifications, text sync) with Ably and memory adapters | Liveblocks feature parity without a hosted dependency; Ably already carries realtime |
| Agent channels | Agents reachable from Slack, iMessage, WhatsApp and SMS through `apps/messaging`: Photon (exists), a Slack adapter and a Bird adapter behind the same port | One send API, one consent and STOP model, one approval by reply |
| Edge | Cloudflare at its strongest: WAF managed rules, rate limiting, Turnstile on sign-in, bot management, cache rules, R2 for files, all as code | Configuration in the repo can be reviewed and reapplied |
| Secrets | Doppler as the one secrets manager, one project per app, synced to Workers, Vercel and Convex | Secrets stop living in five dashboards |
| Observability | Axiom for logs and traces behind a log port; Sentry stays for errors | One place to search every app's logs by trace id |
| Supply chain | Snyk for dependencies and code on every repo | One scan policy across the ecosystem |
| Symbolic | Turn Symbolic into the software factory: an implementation of the Open Factory Spec on Symbolic's run graph, evidence ledger and policy engine | Moves Symbolic up a layer, from a tool to the framework engineers build on |

## Owner actions (need an account or a payment)

- Cloudflare: API token with zone and account edit rights for each domain.
- Doppler: workspace and a service token per environment.
- Axiom: dataset and ingest token.
- Snyk: org token, then import each repository.
- Bird: workspace, channel and access key.
- Slack: create the Admetos app from the manifest in `apps/messaging`, then install it.
- Photon: account for iMessage and WhatsApp.

Until each is set, the code runs on its offline or memory adapter.

## Progress

Each workstream appends a line here when it merges.
