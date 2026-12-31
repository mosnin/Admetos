# Admetos · Agent Cloud

Private study 03, December 23, 2026. No production rollout. The project directory, Accounts asset paths and COMPANY_HOME switch retain their study 01 names for compatibility.

## What the person controls

Home brings the active workspace, recent results, review requests, tool activity, evaluation pass rate and remaining credit together. Pick a day to inspect its results or open Telemetry. The chart uses the existing Bklit implementation and the masthead uses the login shader at its original time scale. The static frames come from the same renderer. Type, grayscale roles and continuous corners follow the Poggle workspace study.

Agents lists individual residents. Triggers, upstream dependencies, access, limits and recent work live in the corresponding agent inspector. The 20px painted orbs use the shared website palette and honor the account's chosen color. The eye-free small size requires no individual WebGL contexts. A completion trigger describes a relationship between agents. Only a recorded parent reference proves a particular handoff.

An approval is permission to act. The next execution has its own record. In the example, open the research digest, inspect the request and its originating run, then approve or decline. A posted message appears only with a separate sample receipt. The simulation never contacts Slack. On the signed-in path, the existing Govern resolver handles eligible decisions after the account checks the handle, arguments hash, status and expiry.

Telemetry uses hosted turn records for tool calls, duration, cost and execution status. The median and nearest-rank 95th percentile exclude missing and invalid durations. A trace ID is a correlation key. The console does not query a span warehouse. Evaluations shows verification suites, graded claims and open claims. A check can fail after successful execution. From Home, inspect Release monitor, then View trace and View agent. The sample deliberately leaves the migration guide link out of a completed release summary. Sample actions create no new evaluation evidence. A run only shows a specific check when the agent and trace match a single execution. Selecting a date narrows the records behind the chart. Usage compares run cost with the account wallet. Its balance and spending window come from the wallet service. The displayed run history can cover a shorter interval.

## Two separate builds

- The private preview uses generated local data in Personal and an empty Sandbox. Changing the sample does not change an Admetos account. Use Preview to reset the current workspace. The local simulator models manual starts, handoffs, event tests and limits. It does not run models, background schedules or external actions. Enter only example content. The sign-in replay cannot submit credentials.
- The Accounts build never includes example.js. It requires a verified session and workspace membership. The dashboard query excludes Poggle pages, personal notes, the product directory and commercial data. Existing product routes remain available to their owners.
- The dashboard stays off unless COMPANY_HOME is true. The resident service also requires CLOUD_AGENTS and an active agents installation. The Accounts bridge uses the existing @admetos/sdk/agents client and a short-lived, server-only person token for that service. Draft creation is idempotent. Editing and state transitions send the version the viewer read. The host decides whether to authorize each operation. Registered identities are separate from hosted agents.
- The first load reads up to 100 turns for each of up to 12 recently active agents, four at a time. Partial data is labeled. The agent inspector can request individual history. This is a bounded first implementation. A complete history across thousands of agents needs a server-side aggregate and cursor rather than a fan-out.
- A manager can read the gateway decision report, 30-day evaluation ledger and recent workspace events. The Accounts Worker checks membership and uses one server-only console token for the two bus reads. Configure the optional CLOUD_EVENTS service binding to the events Worker for this console, or use the existing EVENTS_URL. The binding adds no publishing path. The ledger uses GET /v1/fitness/agents?days=30&limit=100. A full or truncated response is marked partial. Recent events cover up to 50 summaries. The ledger can include more graded work than the recent event list can link. Missing services and unreadable responses do not produce a passing score.
- The review build adds no production bindings. At inspection, Accounts had a gateway service and lacked the event and wallet configuration required for these readings. Recheck service configuration and permissions before a live pilot.
- Existing account bindings supply gateway decisions, event summaries and wallet data. Composio lists configured toolkits and active accounts, opens the provider authorization flow and manages triggers. A provider subscription alone grants no agent tool access. Routing provider events to agents in the preview is simulated. Live signed delivery, deduplication, revocation and mapping into authorized cloud events still require verification.
- The provider icons are local SVGs from https://github.com/gilbarbara/logos. Trademarks belong to their respective owners. Other configured tools fall back to the neutral integration symbol. See the included Inter, squircle.js and Bklit licenses, and the access source credits for OpenShaders, SnapCN and Cue Sounds.

## Reproduce locally

Run from platform/company after installing the platform workspace dependencies with Node 24. The browser harness expects Playwright, with CHROMIUM_PATH optionally naming the browser.

```sh
(cd ../access/login && npm ci && node build.mjs && node --test ../launch.test.mjs login.test.mjs)
npm ci
bash make.sh preview
npm run typecheck
npm test
node test/study.cjs
node test/screens.cjs
bash make.sh accounts
```

The Accounts tests cover workspace boundaries, absent grants, credential scoping, SDK request shape, approvals and provider ownership. The signed-in Worker walkthrough uses the local D1 test database and intercepted requests. No live sessions, registrations, provider credentials or charges are needed for those checks.

## Still open

Check the issuer and accepted person-token claims with a real installed resident service in a private pilot. Verify turn completion, pauses during a run, holds, actual Govern receipts, Composio delivery, billing reconciliation and hardware performance on iPhone. Design approval and production deployment remain separate decisions.
