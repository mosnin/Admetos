# Poggle access

This is an Admetos service binding. The Poggle platform uses PoggleAccess. Admetos Accounts uses only the separate PoggleMeters entrypoint. The default fetch handler always responds with HTTP 404. Keep workers.dev, preview URLs and invocation logging disabled.

## Responsibilities

- Register a public, PKCE-only browser client with the fixed callback at `https://poggle.admetos.si/auth/callback`. Registration runs once through Accounts. Consent is workspace-specific. OAuth state, verifier and nonce expire after ten minutes. The session handle rotates on login and expires after eight hours.
- Keep browser tokens inside the session Durable Object. Verify nonce and subject in the signed ID token and check the access token with Accounts on every resolution. The active directory role, verified user and membership version bind all operations. Switching workspaces starts a new grant. A wrong selection fails closed.
- For an eligible Personal owner, request a second consent to read the private library or append a checkpoint. Keep the Personal client and token independent of project authority. Only the Personal owner can select an excerpt to save into a Personal project. Other memberships and agents receive no archive access.
- Mint a project credential only for a current administrator in the browser. A project credential is shown once. Only its digest, limits, membership and lifecycle events are stored. Check the issuer's role and membership epoch on every use. Withdrawn memberships require a new grant. Revoke on suspected compromise.
- Accept Poggle-audience Admetos tokens only with a current installation and an explicit project assignment. Govern agents also need an active principal and the agents:act installation. Human delegation is self-only. Delegated actions always have machine authority. A general gateway token cannot replace the app token.
- A witness grant carries only `witness`. It cannot be combined with project read, work, verify or plan. The receiver checks a distinct issuer and delegated subject at assignment. Delegation with read-only consent is denied for witnesses to prevent a fallback to project browsing. Use isolated hosts and independent sponsors. An exact reproduction confirms equality of the two submissions. The reported method and absence of off-platform collusion remain operator controls.
- Receive minute aggregates from workspace outboxes. Rebuild payloads from permitted labels and counters, partition by a pseudonymous workspace key, require an exact digest acknowledgement and retain windows for 30 days. Workspace owners and admins may inspect their own 1, 6 or 24 hour view. This is separate from the Vercel collector. Anonymous health and authorization counts use a separate service partition. The readiness probe checks issuer metadata and required database columns without reading rows.

## Deployment

1. Build the workspace packages. Install using the repository lockfile. Run `pnpm typecheck`, `pnpm test` and `pnpm build` from this package.
2. Apply `migrations/0001_access.sql` and then `migrations/0002_grant_reads.sql` only to `admetos-poggle-operations`. Apply `telemetry/0001_poggle_windows.sql` and then `telemetry/0002_poggle_receipts.sql` only to `admetos-telemetry-metrics`. The unique window index prevents a changed retry from double counting an earlier receipt. Never apply these scripts to Accounts.
3. The DIRECTORY binding must point to the same database used by ACCOUNTS. This service uses only parameterized SELECT statements on it. D1 bindings are database-wide. Keep directory access here, outside the product, and require review of future directory queries. No browser or product code receives a database binding.
4. Deploy with the SQLite class migration, service and D1 bindings from wrangler.toml. Check the named RPC entrypoint, disabled public subdomain and `fetch_redirect_error`. The Worker must reject redirects on credential-bearing requests.
5. To run the cross-repository integration, build Poggle's Worker dry-run artifact and set `POGGLE_RUNTIME` to the absolute path of its `workers/platform` directory before running `pnpm test`. This test uses both dry-run bundles, Miniflare, the local Accounts provider, Admetos MCP gateway, a Govern principal and test databases. It exercises explicit registration, consent, discovery, assignment, a lease, a submitted result, revocation and Personal archive isolation. It uses no production identity. Production discovery requires operator review, an installed app and an authorized workspace gateway. Project credentials work independently at `https://admetos.si/mcp/apps/poggle`.
6. Check `https://poggle.admetos.si/api/ready`, a fresh sign-in at the Admetos issuer and the aggregate acknowledgement after the minute closes. The readiness response checks the directory and service bindings. It does not exercise an individual membership or app installation.
7. Roll back code with a previous Worker version and keep both databases and the Durable Object namespace. Decline incompatible writes before deploying an older protocol. Do not drop a table or session namespace as a rollback step.

## Outcome windows

The receiver reads both formats. Version 1 contains traffic bins. Version 2 adds a sorted list of numeric facts to the signed-off digest input. The list of valid counters is closed in `src/metrics.ts`. An event-only minute can omit traffic. Unknown dimensions, duplicate bins and changed retries cannot produce a new acknowledgement. A digest is an integrity check against readback through the private binding. External verification uses Poggle's separate signed evidence.

Deploy the compatible receiver before adding a sender counter. Keep the receiver compatible while any new-format windows could remain unsent. During a rollback restore the public sender first. Verify a real closed minute with `POGGLE_METRICS_E2E=1` and `POGGLE_RUNTIME` set for the cross-repository test. The test compares the local digest to the D1 record and confirms the workspace owner can read the aggregate without exposing the test task body.

Use the session's server-resolved workspace to partition every report. Never accept a client-selected partition. The open minute and current slot, budget, review and tool pressure remain in the workspace object. The receiver serves only acknowledged history in bounded pages. Durations are measured at the request boundary and assigned to each item. A failed request can contribute to traffic counts while changing no operational fact.

Grant audit and proof retention are distinct from aggregate retention. A workspace's activity setting applies to operational checkpoint and preference events only. Expired or revoked grant metadata is retained for audit. Directory access, retention approval and production sign-in are operational controls that need ongoing review.

## Project receivers and Admetos Events

Grant `read` and `deliver` only to a project receiver that can commit an entire batch and deduplicate by the stable event ID. Recipient lookup requires a live project grant and its current issuer. A user must select the recipient and topics in Settings → Connections. Revoking a credential fences new operations. An already dispatched batch can still arrive. Resume with a new eligible grant only after reconciling the last receipt.

The private `EVENTS` service binding has two independently gated operations. Both are off without the approved Poggle machine identity. After product review, provision `POGGLE_CLIENT_ID` and `POGGLE_CLIENT_SECRET` through the deployment secret store. Do not use the browser client, a personal token or another product's identity. Check the active installation for the target organization before enabling either scope.

- `events:publish` allows a project administrator to subscribe to task verdicts for a published suite. The application emits one stable event per run. The record contains the organization, run and task identifiers, suite slug, time and result. Keep sensitive names out of suite slugs. The event excludes user names, task content, grader data and output. Use a new project and an approved, disposable fixture for a production check.
- `events:read` allows an approved expectation to check one URN. The projection contains typed status fields and provenance for that URN. Confirm that a different organization, a suspended installation and a revoked permission cannot authorize a read. The access service verifies the organization, audience, client and requested scope of the signed machine credential before use.
- An Operate task transition additionally requires the exact occurrence at the source. Configure `OPERATE_PROOF_ORIGIN` only for the approved deployment and `OPERATE_PROOF_KEYS` as a secret JSON map of organization IDs to that deployment's per-organization keys. A normal graph card cannot substitute for the private equality check. Without that route, leave proof disabled.
- Two fixed, public HTTPS documents support bounded readiness checks. The private service returns only status, match state and timing to the workspace. Response bodies and credentials stay outside the caller.

Exercise the local Accounts → Events round trip and metrics receipt with `POGGLE_RUNTIME` set as above and `POGGLE_METRICS_E2E=1 pnpm test`. This uses local bindings and synthetic identities. For rollback pause affected subscriptions, reconcile in-flight event IDs at the receiver, remove the relevant installation permission and revoke the product credential when rotating it. Check the last confirmed cursor before resuming. A confirmed event does not itself establish the downstream business effect.

## Serving the Admetos team gateway

The shared mount is opt-in. It is separate from the existing Poggle project endpoint and Personal reader.

| Public path | Authority |
| --- | --- |
| `/mcp` and `/.well-known/oauth-protected-resource/mcp` | Accounts and Personal Spaces |
| `/mcp/apps` | Accounts catalog |
| `/mcp/apps/poggle` | Poggle project Worker with a project credential |
| `/mcp/<team>` and `/mcp/<team>/all` | Admetos gateway with the team's credential and Govern decisions |
| `/.well-known/oauth-protected-resource/mcp/<team>` | Gateway discovery for that team |

Use the actual organization slug. The shared base reserves `apps` for the catalog. Workspaces with conflicting slugs need the dedicated gateway address. Existing dedicated-origin deployments continue to support `https://mcp.admetos.org/<team>`.

1. An Admetos operator registers the gateway through Accounts following `docs/specs/mcp-gateway.md`. Store the gateway client ID and secret on that service, separate from Poggle’s product registration. Configure the correct Govern policy service, issuer and Events service. Confirm these bindings and the organization's effective installation before enabling calls.
2. Keep Accounts `MCP_ORIGIN` and the gateway `PUBLIC_ORIGIN` equal to `https://admetos.si/mcp` for this mount. The gateway serves calls at `/mcp/<team>` and discovery at `/.well-known/oauth-protected-resource/mcp/<team>`. The apex edge Worker needs the opt-in `MCP` service binding to that gateway. It keeps the full canonical path and forwards the original method, body, bearer and protocol headers. Account cookies and query parameters do not cross that binding. Keep the more specific direct Poggle route intact.
3. Verify the access challenge and RFC 9728 resource URL for the actual team. Check that the issuer is `https://admetos.si`. Use the registered client for that team. Discover Poggle, inspect its tools, then read focus. Compare organization, project and actor before requesting a write. Confirm both a denied operation and the result of a separately authorized task. An approved installation does not create a project assignment.
4. On cutover failure withdraw the optional binding first. Keep the direct Worker and Personal reader intact. Reconcile any held approval at Govern before retrying a write.

For a project runner, open Poggle Settings → Agent setup, select Admetos team and Node and choose the project. Set the team token in the host secret store as `ADMETOS_MCP_TOKEN` and keep the authorized grant actor in `POGGLE_ACTOR`. Check the workspace key fingerprint in a trusted session. Set `POGGLE_KEY_PIN` separately on the host. Run `node --env-file=runner.env poggle/scripts/poggle.mjs doctor` in the downloaded kit. A successful read checks that route and grant. Individual writes still go through Govern. `approval HANDLE` reads state and never invokes `admetos_approval`, which can execute a held call. Keep the original request, receipt key and trace for reconciliation.

The local integration test uses isolated identities, a real Accounts consent flow, the shared-path router, the gateway, in-memory approval state, the packaged Node client and the compiled Poggle Worker. It checks a read batch, a submitted assignment, preflight with the public key, a verify call held under the two-approver floor, read-only status before and after the votes, and revocation. It cannot confirm a live installation.

### Receipt history

An owner or administrator can request a comparison through the private binding for a fixed closed UTC range. One paged read verifies the stored frames and produces both the chart and a short list of digests. The public Worker compares the list to the workspace queue and strips it before returning a summary. It signs only a fresh comparison from the workspace. During rollout, upgrade this receiver first. Old calls without a closed end retain their response shape.

Run `POGGLE_METRICS_BENCH=1 pnpm exec vitest run test/metrics.test.ts` for 1,440 stored minutes, a page budget and the transfer bound. With the compiled Poggle Worker and the local Accounts fixture, set `POGGLE_METRICS_E2E=1` on the integrated worker test to rehearse a restore. Use a disposable database. Keep the original records for investigation when the views disagree. Never repair a discrepancy by writing a replacement receipt. A partial period, an unsafe aggregate or missing store cannot establish agreement.

### Poggle health in Accounts

Deploy this addition in dependency order. Publish the Poggle Worker with the private `PoggleReceipts` entrypoint. Bind it as `POGGLE_RECEIPTS` on this service and deploy its `PoggleMeters` entrypoint. Then bind `POGGLE_METERS` on Accounts. None of these steps creates a public data endpoint or changes the client or workspace grant. Roll back in reverse order. Existing Monitoring remains independent of the two optional bindings.

Accounts can request a fresh comparison of 60, 360 or 1,440 closed UTC minutes for one current manager. The receiver confirms membership before and after reading the two histories. It verifies each retained window, computes totals without building the chart and compares the ordered receipts with the workspace object. Waiting, mismatched or truncated evidence, an unavailable store or a changed manager all suppress usage and outcome totals. No task content, project, agent, receipt identifiers, traces, cost details by principal or tenant lists go to the page. The workspace identifier confirms the private response scope.

Run `POGGLE_METRICS_BENCH=1 pnpm exec vitest run test/workspace-meters.test.ts test/metrics.test.ts` to compare projection and monitor for up to 180,000 bins. Set `POGGLE_METRICS_E2E=1` in the paired Worker exercise to check a real local receipt, changed storage, recovery, ordinary member refusal and the Accounts HTML.

### Poggle incident monitoring

Deploy this receiver first. It accepts five additional integer counters for open, acknowledgement, recovery, resolution and disabling a rule with a live incident. No schema migration is needed. The public Worker computes each transition from its closed UTC minutes or indexed workspace state, irrespective of a transient receiver failure. Rules, incident IDs, reviewers, dispositions and workspace payloads stay in the originating object.

Only a manager with fresh workspace authorization can request a report. The 60-minute range includes per-minute channel counters and histograms with monitor reads excluded. Six-hour and day reports omit the fine slices. Missing minutes have no service verdict. Acknowledging an incident does not clear a breach or change an output decision.

Exercise the browser, Accounts consent, a Durable Object alarm with the workspace closed, the D1 acknowledgement and explicit shutdown locally.

```sh
POGGLE_RUNTIME=/path/to/markdown/workers/platform POGGLE_INCIDENT_E2E=1 pnpm exec vitest run test/worker.test.ts
```

On sender rollback leave this receiver active until its 30-day replay window expires or all compatible outboxes have drained. Verify the Worker remains private, invocation logs are disabled, and the existing browser namespace and three D1 bindings are unchanged.


### Reviewing service access

Open **Settings → Service access** on the Poggle deployment. The private service accepts a versioned readiness request only from its Worker binding. It resolves the browser identity again, requires a current owner or admin and matches the workspace. No browser can select an issuer, gateway origin or expected policy. Poggle supplies the exact release manifest and first checks the project in its Durable Object.

The passive read compares first-party registration, the active Poggle installation, Govern authority, sign-in catalog, release tool declarations and the approved tool policies. Grant counts cover unexpired work grants by type and isolated witnesses. A personal delegation must match the current membership. Counts do not verify the runner. On use, the access service revalidates the sponsor, project, caller and effective scope.

| Check | Outbound request | Evidence |
| --- | --- | --- |
| Check gateway | Public metadata for the Accounts workspace slug, 4 second timeout and a 16 KiB cap. No redirects or credentials. | Resource, issuer, authorization header and advertised context scopes |
| Test read scope | A fresh Accounts service grant for `events:read` only | Verified signature, issuer, audience, scope, app, client, workspace, role and expiration |
| Test publish scope | The corresponding grant for `events:publish` only | Same checks, independent of read authority |

Explicit service probes share a workspace rate limit in the public Worker. The receiver never calls the Events data plane during a probe. Reports omit credentials, account identifiers, grant IDs and project content. Refresh after any change, then run `doctor` on the intended runner and check a source or acknowledgement separately.

Deploy the private receiver before exposing the UI. No schema or secret change is required for these checks. Missing registration, an unapproved tool or absent service settings must remain visible as unmet requirements. Roll back the public sender first. Run `pnpm test` and the cross-repository integration above to exercise missing, changed, installed and revoked states.


### Check a delegated fleet

With the compiled Poggle Worker and the kit from the same build, run the full team route locally.

~~~sh
POGGLE_RUNTIME=/path/to/markdown/workers/platform POGGLE_PRODUCT_CONTRACTS=1 POGGLE_SOURCE_E2E=1 POGGLE_FLEET_E2E=1 POGGLE_OPERATOR_E2E=1 pnpm exec vitest run test/worker.test.ts
~~~

With `POGGLE_OPERATOR_E2E=1`, the fixture starts at the Poggle release fingerprint, loads the Accounts operator page, reviews and confirms the manifest and passes the resulting local client to the private Worker. The test checks that both manifest reads hit the compiled release, registration creates no installation, and the workspace manager sees the same fingerprint. The live review requires an authorized operator. Installation and consent remain separate decisions.

Two synthetic jobs cross Accounts, the team gateway, the project grant and both Workers. The check requires a preview that leaves both jobs queued, rejects a changed profile, processes both skill groups, verifies signed submissions and leaves both for a human decision. Revoking the project grant must stop the next check. The fixture uses temporary local storage. No live installation or provider account is needed.
