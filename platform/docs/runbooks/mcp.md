# Operate the global MCP gateway

Applies to the enterprise profile in [apps/mcp/wrangler.toml](../../apps/mcp/wrangler.toml). This is a release procedure. Local tests and `wrangler deploy --dry-run` do not establish the state of any production account. Check the [decision map](../mcp.md#decision-map) and [evidence](../testing/mcp-evidence.md).

For a first-party target use [the target compiler](mcp-targets.md) to prepare one consistent overlay, reproduce it against a reviewed ID, check separation between environments and compare the previous deployment record. Measure the [target JavaScript](mcp-targets.md#measure-the-target-build) and verify any [signed release evidence](mcp-release-evidence.md) at the point of change. Keep the actual deployment, credential, schema and recovery checks below.

## Ownership and release record

| Owner | Evidence to attach |
| --- | --- |
| Release engineer | Source revision, package versions, frozen lockfile, review reports, migration ledger, restore points, staging target and candidate checksums |
| Identity operator | Issuer, resource URLs, approved registrations and redirects, key storage and rotation, permission diff and current installation review |
| Product owner | User and agent data boundaries, live grant checks, region, call limits, transaction and recovery procedures, sensitive fields and provider idempotency |
| Policy owner | Govern connectivity, receipt verification, allowed reads, destructive and paid approvals, separation of duties and denial tests |
| Platform operator | Binding and egress review, durable state ownership, capacity and alerts, independent rollback and on-call coverage |
| Client administrator | Host version, workspace URL, OAuth callback and refresh, skill availability, consent behavior, secret handling and approval UX |

Keep the record in the controlled change system. Record identifiers and aggregate observations. Exclude subject tokens, keys, signing material, access-token responses, request arguments, business results and private approval payloads.

For a staged addition or upgrade, retain the independent proposal id along with the previous release record where applicable. [Reproduce the proposal](../specs/mcp-product-guide.md#reproduce-the-reviewed-proposal) on a fresh registry snapshot with the reviewed toolchain. Require a conditional update on the exact checked base. If it moved, rebuild and repeat review.

## Local gates and rendered configuration

Work from `platform` with a clean checkout, Node.js 24, pnpm 10.28.0, Python 3.11+ and Java for model checks. Run the [verification procedure](../testing/mcp.md) on the release commit before a rollout.

```sh
pnpm install --frozen-lockfile
pnpm mcp:rehearse
pnpm mcp:workerd
pnpm mcp:preflight --source
pnpm mcp:preflight:test
pnpm mcp:schema --source
pnpm mcp:schema:test
pnpm mcp:schema:local
pnpm --filter @admetos/mcp exec wrangler deploy --dry-run --outdir /tmp/admetos-mcp-dry
```

`--source` is a CI structural check. It reports incomplete fields and tolerates checked-in placeholders. Use the following command against a separate **rendered** platform directory containing the target's top-level `apps/<id>/wrangler.toml` files and the target's reviewed `apps/mcp/definitions.json`. The active endpoints must match. Built-in tool rules must agree with the release source. Render environment overrides first. The checker does not merge `[env.*]` tables, query Cloudflare or load secret values.

```sh
pnpm mcp:preflight --root /path/to/rendered/platform
```

Use the [ecosystem rehearsal](../specs/mcp-ecosystem.md) for one revision per independent product. Production routes require the current stateless registration and explicit per-tool access. A `mcp.registration_incomplete` event calls for product review. Verify the current revision, endpoint, grants and installation. Keep its route disabled until the owner demonstrates the actual protocol.

Supply every Worker render, including the web, edge and suspended product configurations. The checker inspects their declared service and Durable Object bindings, including environment overrides. It rejects additional `McpIssuer` consumers and cross-Worker references to the gateway's objects. Compare the actual deployed inventory separately. Unprovided Workers, secret bindings and control-plane privileges are outside this check.

Require success and `configurationComplete: true` for the checked service set. The default source tree has an empty `MCP_CLIENT_ID` and 11 placeholder database ids. Replace them in the deployment system. Do not put secrets in TOML. The review includes the eight private routes, Accounts, Events, distinct database ids, origin agreement, known Durable Object migrations and bindings. Verify external configuration, actual secret presence, account ownership, backups, residency, deployed versions and vendor contracts separately. For an approved temporary suspension, replace `MCP_ROUTES = "reviewed"` in the render with a JSON array string containing only the remaining exact routes. Remove the corresponding gateway service binding. See the [registry migration procedure](../adr/0105-mcp-registry.md#migration-and-incident-handling). Repeat `--suspend <app>` for each omission, for example `pnpm mcp:preflight --root /path/to/rendered/platform --suspend research`. The flag checks a render. It makes no changes. A remaining route, retained binding, typo, public replacement or undeclared omission fails. Review any product-to-product dependencies separately. In particular, Collab still requires Drive for file access checks when Drive's MCP route is paused.

Only render public HTTPS DNS names and canonical paths for this check. Every additional private product needs a Wrangler identity, issuer and public origin for comparison. Its owner attests to storage and limits independently of the gateway. Public routes require explicit egress and ownership review. Run the implementation's startup checks in staging as well. This offline comparison cannot resolve names, inspect network policy, exercise issuance or validate live data.

Before distributing a plugin, compare its exact ZIP against a fresh build in an independently trusted checkout. Follow [Verify before installing](../../integrations/mcp/README.md#verify-before-installing). Keep the issuer, gateway base, workspace, client, surface, source revision and verified digest in the controlled release record. Use the approved artifact signing and distribution system. Withdraw any mismatched archive without installing it.

## Dependency order

1. **Prepare isolation.** Use a separate stage, separate D1 databases, Durable Object namespaces, issuer audience configuration and product/provider accounts. Keep the public gateway route closed until smoke checks pass. On an existing deployment, pause changes or use a private staging resource while issuer, gateway and products are moving between versions. Do not assume old products enforce signed permits.
2. **Record state.** For each database, capture its owner, current migration ledger, point-in-time recovery bookmark and the last known compatible Worker version. Verify a restore on an isolated copy. Check provider outboxes and unresolved operations before and after the change.
3. **Migrate schemas.** Apply pending files once, in database order, with the existing D1 migration runner. [Compare the resulting definitions and ledgers](#database-comparison) before promoting the new handlers. Test on fresh and populated fixtures. Keep the gateway meter tables and their relation to Accounts. A migration failure stops rollout of the dependent service.
4. **Prepare data owners.** Keep product traffic closed during a breaking upgrade. Stage the product auth, handler and operation safeguards. Before requiring a signed product selection, finish the Accounts update in step 5. Keep regular REST clients separate. Upgrade Events and Govern as required by the existing token and policy contracts. Verify policy receipt and approval handling with bounded test data. New service-binding cycles may need a private bootstrap version before the final bindings can resolve.
5. **Update Accounts.** Follow the [sender proof rollout](#sender-proof-rollout). Register the confidential gateway, enable reviewed product registrations and verify the live directory and exchange semantics. A workspace admin reviews each existing installation with MCP changes in `/orgs/<slug>`. Legacy rows with no reviewed destination are intentionally unavailable. Never auto-fill the grant from a current URL. Follow [signed product list selection](#signed-product-list-selection) and deploy the strict product handlers after all issuers are ready.
6. **Update the gateway.** Use the enterprise profile, required bindings and explicit browser admission below. During a staggered rollout, keep `MCP_BATCH_DISCOVERY=off` until both the gateway and Accounts support the grouped response. Both sides must already support bound individual requests and the current permission catalog. Run the smoke checks, enable grouping and repeat them.
7. **Admit a narrow pilot.** Start with a test workspace, synthetic data, graph disabled and one read-only connection. Use [Require individual selections](../specs/mcp-permissions.md#require-individual-selections) before the first client authorizes. For an existing workspace, provision individual settings first and review current connections that might stop or regain access. Check each host and owner-approved operation. Expand in measured cohorts. Preserve one authoritative writer for a given operation and namespace. Concurrent deployments must share the same reservation history if they can receive the same key.
8. **Verify and record.** Compare permission diffs, policy receipts, latency distributions, partial results, costs and business outcomes. Keep a cohort on the previous compatible version long enough to establish a comparison. Stop expansion on isolation, approval, billing or replay discrepancies.

Before using [team limits](../specs/mcp-permissions.md#teams), confirm every Accounts instance resolves live teams at directory read and exchange. Verify an overlapping membership with conflicting permissions and an independent agent. Check team removal, key replacement and re-consent. Avoid mixed issuers. If a rollback would skip team rules, suspend MCP admission and move to an enforcing build before resuming.

### Graph upgrade

The [request-bound graph exchange](../adr/0128-mcp-graph-bindings.md) requires compatible Events, Accounts and gateway releases. It adds no database migration.

1. Pause graph reads in the pilot. Leave other Events users on `urn:admetos:events`. Deploy Events with the new SDK verifier and the original request available at verification. Confirm older gateway-issued general read tokens are refused. Verify normal event delivery and ordinary console reads.
2. Deploy Accounts with the new exchange. Confirm `resource=urn:admetos:events` no longer issues graph tokens, the graph audience requires an exact descriptor, and refusal and success records reach the workspace audit log. Check service clock synchronization.
3. Deploy the gateway with the matching contract and trusted Events route. With synthetic objects in two workspaces, verify all four tools, both GETs of a brief and one denied private card. Check that a missing scope and a disabled graph never reach Events. Restrict traces and proxy logs so graph paths, cursors and authorization headers stay out of telemetry.
4. Roll back only to builds enforcing the same constraints. During a mixed-version window use the unavailable response or keep graph access off. Never retry with a general Events bearer. After closing access, allow 30 seconds for outstanding grants to expire plus any clock skew between systems, and account for in-flight reads.

### Migration ledger

| Database | Change for this candidate | Key check |
| --- | --- | --- |
| Accounts `DB` | [0018](../../apps/accounts/migrations/0018_mcp_boundaries.sql), [0019](../../apps/accounts/migrations/0019_mcp_grant.sql), [0020](../../apps/accounts/migrations/0020_mcp_directory.sql), [0021](../../apps/accounts/migrations/0021_mcp_targets.sql), [0022](../../apps/accounts/migrations/0022_mcp_clients.sql), [0023](../../apps/accounts/migrations/0023_mcp_key_selection.sql), [0024](../../apps/accounts/migrations/0024_mcp_key_activity.sql), [0025](../../apps/accounts/migrations/0025_mcp_revision_receipts.sql), [0026](../../apps/accounts/migrations/0026_mcp_consent.sql), [0027](../../apps/accounts/migrations/0027_mcp_proofs.sql), [0028](../../apps/accounts/migrations/0028_mcp_fixed_reads.sql), [0029](../../apps/accounts/migrations/0029_mcp_read_grants.sql), [0030](../../apps/accounts/migrations/0030_mcp_consent_reads.sql), [0031](../../apps/accounts/migrations/0031_mcp_safety.sql), [0032](../../apps/accounts/migrations/0032_mcp_change_review.sql), [0033](../../apps/accounts/migrations/0033_mcp_change_approval.sql), [0034](../../apps/accounts/migrations/0034_mcp_input_limits.sql), [0035](../../apps/accounts/migrations/0035_mcp_agent_reads.sql), [0036](../../apps/accounts/migrations/0036_mcp_agent_spend.sql) after `0017` | `mcpBoundary.receipt`, `auditLog_mcp_settings`, [one-time reads](#one-ticket-rollout), four permission and client audit triggers, `oauthClient.mcpRevision` with both update triggers and nullable `appInstallation.mcpGrant`. Two partial indexes support client lookup and installation paging. Verify [fixed read key protections](#fixed-read-key-rollout), [lifetime grant counters](#read-grant-rollout), `mcpAccessKey.requiresSelection`, the selection and fixed-selection triggers, `mcpBoundary_key_inheritance` and `mcpAccessKey_last_use`. Check the team foreign key and apply the editor indexes before serving previews. Old rows remain unreviewed. Check the [OAuth consent changes](#oauth-consent-rollout) and [first read selection](#first-read-selection-rollout) separately. |
| Candor, Cards, Connections | [0008](../../apps/candor/migrations/0008_mcp_commands.sql), [0002](../../apps/cards/migrations/0002_mcp_commands.sql), [0004](../../apps/connections/migrations/0004_mcp_commands.sql) | One `admetos_mcp_commands` table per product database, tenant-qualified primary key, partial completion index. |
| Drive, Messaging, Research | [0009](../../apps/drive/migrations/0009_mcp_commands.sql), [0008](../../apps/messaging/migrations/0008_mcp_commands.sql), [0002](../../apps/research/migrations/0002_mcp_commands.sql) | Same independent command guard. Check pruning of completed rows and unresolved counts. |
| Collab `COLLAB_DB` | [0002](../../packages/collab/migrations/0002_mcp_discussions.sql) after `0001` | Three indexed projections. Worker migration `v2` adds `RateLimitCounter`. |
| Gateway `METERS` | Existing `0001_autonomy` and `0002_decisions` | Preserve the database and `AutonomyReports` service binding. Worker migration `v5` adds `OperationStore`. Apply `v6` for `McpProofStore`. |
| Billing, Candor, Cards, Collab | [0004](../../apps/billing/migrations/0004_mcp_read_redemptions.sql), [0009](../../apps/candor/migrations/0009_mcp_read_redemptions.sql), [0003](../../apps/cards/migrations/0003_mcp_read_redemptions.sql), [0003](../../packages/collab/migrations/0003_mcp_read_redemptions.sql) | Add the single-use read table, expiry index and cleanup trigger on each primary |
| Connections, Drive, Messaging, Research | [0005](../../apps/connections/migrations/0005_mcp_read_redemptions.sql), [0010](../../apps/drive/migrations/0010_mcp_read_redemptions.sql), [0009](../../apps/messaging/migrations/0009_mcp_read_redemptions.sql), [0003](../../apps/research/migrations/0003_mcp_read_redemptions.sql) | Add the single-use read table, expiry index and cleanup trigger on each primary |
| Events | No additional D1 file in this change | Verify the owning service's existing ledger and permissions. |

A reproducible local database check from `platform` uses a fresh persistence directory. The per-service subdirectories matter because source database ids are placeholders.

```sh
state=$(mktemp -d)
for app in accounts billing candor cards collab connections drive events messaging research mcp
do
  binding=DB
  if [ "$app" = collab ]; then binding=COLLAB_DB; fi
  if [ "$app" = mcp ]; then binding=METERS; fi
  pnpm --dir "apps/$app" exec wrangler d1 migrations apply "$binding" \
    --local --persist-to "$state/$app" || exit 1
done
pnpm --filter @admetos/e2e exec vitest run test/mcp-migrations.test.ts
```

For an approved remote release, use the target's verified account and database name with `wrangler d1 time-travel info`, `wrangler d1 migrations list` and `wrangler d1 migrations apply` following the [database procedure](pending-migrations.md). Verify the selected remote target at each step. Never replay `0019` as raw SQL. A column addition uses the migration ledger.

### Database comparison

[Version 2](../adr/0171-mcp-schema-v2.md) encodes the expected definitions as escaped JSON and reconstructs exact bytes in SQLite. Regenerate **every** plan and result for this version. The verifier still rejects statements or result files larger than 96 KiB. Keep the data literal intact. Never extract or execute a definition from the query or use a directory supplied by the target as the source of commands.

Run `pnpm mcp:schema:local` on a trusted Linux or macOS release workstation with Python 3.11+, SQLite with JSON support, Node.js and the frozen workspace installation. It creates disposable databases, runs checked-in migrations with the pinned Wrangler CLI, queries metadata, checks all eleven results and removes the temporary directory. It accepts no deployment arguments.

For a deployment, complete any approved migrations first. Use a new private directory and the trusted candidate checkout for each verification. Keep the generated queries and results private. From `platform` run the following preparation commands.

```sh
umask 077
evidence=$(mktemp -d)
plan="$evidence/plan"
pnpm mcp:schema --plan "$plan"
```

1. Check the service and binding list in `plan.json` against the deployment manifest. Verify the account, environment, database ID and service owner independently. Each of the eleven databases has a different expected contract. An additional owner-managed service needs its own checks.
2. Inspect the generated statement for each target from the trusted source. Use the D1 query interface on the verified target. Capture the single Wrangler `--json` response as `<service>.json` beside `<service>.sql`. Keep stderr out of these files. With the pinned Wrangler version, remote `--file` uses the database import path, which can interrupt availability and discards the result row. Use `--command` for a metadata query.
3. The following example shows the complete query against **local** Accounts state from the rehearsal above. Repeat with the appropriate service, binding and state. For a live environment, use the owner's approved read-only query procedure and independently confirmed configuration. The verifier makes no external connection.

```sh
pnpm --dir apps/accounts exec wrangler d1 execute DB --local \
  --persist-to "$state/accounts" --command "$(cat "$plan/accounts.sql")" \
  --json > "$plan/accounts.json"
```

4. Run `pnpm mcp:schema --check "$plan"`. Require exit 0, `mode=check`, `passed=true`, `compared=11` and an empty `errors` object. Save the contract checksum, target mapping, observation time, deployment revision, query results and independent authorization with the release record. Start a new plan after any migration or target change.
5. Exit 1 means at least one result was unavailable, malformed, for a different plan or inconsistent with the candidate. Check `wrongPosition` for ledger differences, `missingOrChanged` for missing definitions and `extraOrChanged` for unexpected definitions. Exit 2 means the source, plan or arguments could not be used. Pause promotion and reconcile with the service owner. Never repair state by editing a ledger entry, reapplying migrations or dropping unexpected objects solely to pass this check.

[The database comparison](../adr/0120-mcp-database-checks.md) uses exact metadata and ordinal filenames. A match alone cannot establish freshness, target identity, migration contents at the time of execution, data quality, transaction behavior or compliance. Check actual consent, approval, membership, key usage, audit, installation and command recovery behavior separately.

## Enterprise deployment contract

| Configuration | Expected state |
| --- | --- |
| `MCP_PROFILE` | `enterprise`. Keep it explicit. The development profile permits local fallbacks. It is unsuitable for a canary or incident recovery. |
| `ISSUER`, `PUBLIC_ORIGIN` | Canonical HTTPS bases. Accounts' `MCP_ORIGIN` must match the external gateway base. For a shared domain, route both [path prefixes](../specs/mcp-gateway.md#a-shared-hostname). Verify OAuth callbacks separately. |
| `MCP_CLIENT_ID` and secret `MCP_CLIENT_SECRET` | First-party confidential `mcp` registration at Accounts, as in the [gateway specification](../specs/mcp-gateway.md#registering-the-gateway). Secret manager only. Issue distinct stage credentials. Verify service-token minting after rotation. |
| `MCP_ACCOUNTS`, `MCP_EVENTS`, `EVENTS_URL` | Bind `MCP_ACCOUNTS` exclusively to the issuer’s `McpIssuer` entrypoint. Verify the Events binding and exact URL. The meter reader on Accounts points to the gateway's `AutonomyReports` entrypoint. |
| `POLICY_URL` | HTTPS Govern service reachable from the Worker with a service token. Leave `POLICY_SECRET` absent. Confirm issuer, audience, approach to outages, freshness and external service availability. |
| `MCP_ROUTES` and `MCP_PRODUCT_*` | Use `reviewed` to compile [definitions.json](../../apps/mcp/definitions.json) with one approved destination and transport per product. A service route requires its exact Worker binding. A public route needs an explicit egress review. Preserve POST-only destinations, no redirects and provider-side protections. |
| `apps/mcp/definitions.json` | [Release rules](../adr/0097-mcp-definitions.md) bundled with the Worker. Each active route needs one review for the exact app and URL. Review `providerInputs` in preflight and all changed digests against the owner's actual schemas. |
| `MCP_BROWSER_ORIGINS` | JSON list of exact approved HTTPS origins. Default `[]` for server-to-server clients. No wildcard or cookie credentials. An origin is separate from the OAuth redirect URI. |
| `RATE_LIMITER`, `HELD_CALLS`, `TAINT`, `JOURNAL`, `OPERATIONS`, `MCP_PROOFS` | All six Durable Object classes and migrations `v1` through `v6`. Keep names and state stable across versions. Never replace them with isolate memory in a release. |
| `METERS` | Durable D1 store for batched autonomy counters and decision records. Check the flush and retention paths. It is not a transaction receipt. |
| `MCP_SEARCH_VIEW` | [Display policy](../specs/mcp-gateway.md#optional-search-view). Use `supported` for explicit modern negotiation or `compatible` to add legacy hints. Reserve `chatgpt` for a registered dedicated origin. Set `off` to withdraw the UI resource and all hints. |
| `MCP_METADATA_CACHE` | `credential` reuses descriptions on repeated redemptions of the same key and unchanged claims and grants. `token` (also used if omitted) partitions by exact JWT. `off` disables reuse and coalescing across requests. Key redemption, catalog checks and per-action decisions stay live. |
| `MCP_BATCH_DISCOVERY` | `on` after the issuer check. `off` uses individual list grants. [`private-reads`](#rolling-out-private-read-resolution) adds single-request resolution on fresh private checks. Never retry an invalid exchange automatically. |
| `MCP_GROUP_GRANTS` | `separate` by default. [`private-reads`](#rolling-out-private-grouped-read-grants) enables one private exchange for all action tickets of an admitted read group. |
| `RATE_LIMITS` | Optional per-org overrides. Default per minute is 120 calls per principal and 600 per org, 60 list-class requests per principal and 300 per org, 30 unauthenticated requests per address. Product limits apply separately. |
| Traces | Store collector auth in the secret manager. Set `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS` and `OTEL_TRACES_SAMPLER_ARG` as appropriate. Review destination, fields, retention, sampling and tenant access. |

Avoid a CDN cache on any workspace resource, approval page or OAuth endpoint. Preserve protocol, origin, challenge, receipt, session and trace headers. Configure upstream request and rate limits, TLS, inbound identity policy, WAF, log redaction and approved regions. Apply network-level egress controls to externally hosted products. A resolver check alone cannot pin a subsequent public connection.
### Search display rollout

Review the HTML, JavaScript and artifact changes together. Run `pnpm mcp:view` after editing the source. Check that the new `ui://` content address is the only expected change to the `admetos_search` metadata. Refresh and review the two MCPJam snapshots. Run `pnpm mcp:clients:test`, `pnpm mcp:check:browser` and `pnpm --filter @admetos/mcp mcp:check`. On the target host, verify both a text-only result and the isolated display with a nonsensitive read-only account. For a ChatGPT submission, confirm the configured public origin is the verified app domain and review the current [plugin requirements](https://developers.openai.com/plugins/reference).

If a renderer fails, set `MCP_SEARCH_VIEW` to `off`, deploy and refresh the host's tool cache. Old UI resource URIs will stop resolving. A host can retain prior results, so follow ordinary incident and revocation procedures for data disclosures. The view has no independent session to revoke.

## Rate counter rollout

Use the [persistent admission rule](../specs/mcp-gateway.md#persistent-balances). Keep the original `RATE_LIMITER` binding, class `RateLimitCounter`, SQLite migration `v1` and namespace identity for all replicas in one environment. No D1 or new Durable Object migration is required for this change. Keep staging separate. Run `pnpm mcp:verify:quota` and `pnpm mcp:workerd` before a canary.

1. The old process kept no transferable balances. To preserve a strict burst boundary, drain entry traffic for a full configured window after the last old admission, or keep a separate edge limit in force across the transition. A hot upgrade alone can permit an extra burst.
2. Deploy the new counter with the gateway. An old gateway can still submit a single charge to the upgraded counter. A new gateway rejects unaffirmed charges from an old counter. Watch 503s, 429s, latency, storage writes, object saturation and overdue cleanup. Never retry a failed counter call as an unweighted admission.
3. With a disposable staging principal and cap seven, race three-unit charges across two replicas. Two should fit and a one-unit charge should still succeed. Check the other principal and shared workspace cap. Repeat with a stopped and resumed counter before refill.
4. Keep the persistent counter, namespace and table when backing out a client change. A return to the ephemeral counter ignores previously spent balances. Drain for a full window or retain equivalent edge limits before that rollback. Revalidate storage permissions and the cleanup alarm on every revision.

## Staging drills

Use a disposable workspace and synthetic records. Keep approvals and external providers in a stage with no delivery to real recipients.

| Drill | Pass condition |
| --- | --- |
| Resource discovery | For core and expanded URLs the unauthorized challenge points at the exact protected resource metadata. The issuer and resource match. A disallowed browser origin is rejected before bearer handling. |
| Identity | OAuth code with S256, consent, key exchange, agent grant, refresh and revocation work on each selected host. Removing a member or revoking a key stops existing credentials at the next live check. |
| End time | With a short scheduled selection, try a fresh listing, graph lookup and product call before and after the cutoff. Confirm that refresh cannot extend it. |
| No ambient authority | An agent with no grant, a key from another workspace and a narrowed client cannot call or retrieve held results for the denied tool. Turning off graph access stops graph tools. |
| Bounded discovery | The default list has twelve entries and no product calls. A targeted read contacts one product. With grouping enabled, six cold eligible products can use one issuer exchange. A warm repeat still checks Accounts. One failed product is reported as unavailable. |
| Partial outage | With a stage dependency intentionally unavailable, a required policy or reservation check prevents a new mutation. Failure to persist a required taint label withholds untrusted output. No fallback routes are selected. |
| Held action | Poll without executing. Recheck the current grant at explicit execution. Withdrawing permission before execution blocks the action. A credential-returning operation fails without host opt-in. |
| Delivery | Race the same key through core and direct names. Exactly one owner can dispatch. A different input under that key conflicts. Drop an acknowledgement after product acceptance and verify that retrying cannot dispatch a second action. |
| Reconciliation | Confirm matching completion and the case where a product returns no acknowledgement. Check that status reads leave both stores unchanged and lose visibility on revocation. Identify the provider record and the product command, check the gateway journal and status, and verify the actual resource. Test compensation after intervening changes. An uncertain operation remains under human review. |
| Rollback | Switch grouping off and preserve all permissions and bound grants. Restore a previously verified compatible build without replacing namespaces or clearing claims. Confirm duplicate suppression across versions. |

## Observability and capacity

Use the [local health report and target checks](mcp-health.md) to evaluate an authorized, complete canary export. Track each cohort by stage, route class and result, with separate cold and warm distributions. Obtain product-specific measures from the authorized service owning that product. Bound dimension cardinality. Do not put workspace ids, key ids, call arguments, record ids, free text or receipt values in metric labels. A trace or journal can contain sensitive context even when token-shaped strings are scrubbed. Restrict both.

- Use request spans and outbound spans for latency. Inspect `admetos.catalog.apps`, `admetos.catalog.tools`, `admetos.catalog.unavailable`, response status and `admetos.scrubbed`. The [tracing adapter](../../packages/sdk/src/trace.ts) records outbound method and status. The projected gateway path omits destination hosts. Do not infer provider commit from an HTTP status.
- Count protocol errors, `isError`, unavailable products, denials, `429` responses, indeterminate actions, missing journal entries, reconciliation age, policy availability and meter flush failures separately. A successful HTTP response can carry a refusal. Legal denials are not availability failures.
- A useful availability denominator is accepted, well-formed requests with live authority. Track the fraction that complete with the expected behavior inside the phase budgets. Track discovery completeness separately so partial results cannot mask an outage.
- Record QPS, active principals per org, D1 rows and statements per request, Durable Object queueing, product bytes, policy calls and cost per successful operation. Record p50, p95 and p99 by region for a fixed synthetic workload. Compare at equal concurrency and traffic mix, including a single busy org and many small orgs.
- Theoretical sustained call rate per org at default limits is bounded above by `min(600, 120 × active principals) / 60` calls per second before policy, storage, vendor or network limits. This describes bucket replenishment. It is not a throughput claim. Similar list-class replenishment uses `min(300, 60 × active principals) / 60`. Burst capacity, head-of-line blocking and timeout rates matter.
- Choose a production target from the workload and error budget before deployment. Page immediately for any confirmed cross-workspace exposure, duplicate committed effect, missing mandatory approval, credential leakage or approval executed by a status request. Freeze expansion if load tests exceed the agreed budget. Investigate saturation at the actual dependency before raising limits.
- One hot tenant can saturate its shared limiter or issuer. Separate independent tenants by the current stable keys. Sharding one subject's budget across replicas without atomic accounting can over-admit. To split that authority, define explicit sub-budgets whose sum is bounded by the parent and test rebalancing and failure recovery first.

### Grouped discovery at the issuer

Watch the outcome of every `token.exchanged` and `token.exchange_refused` decision with `purpose=list`. One request can write up to six audit rows. Count distinct events for product decisions and use the request trace to correlate them. No audit row is proof of delivery. An issuance failure can be recorded as `issuance_failed`. Do not treat the absence of a new row during a storage outage as an authorization. Compare gateway errors with issuer health and credential rotation before admitting more traffic.

Use `pnpm mcp:bench:batch` with an isolated SQLite fixture to check the SQL budget. During a staging drill confirm that removing one application drops only that app, revoking the caller denies the wave and interrupting the issuer or audit write releases no credentials. Repeat with `MCP_BATCH_DISCOVERY=off` to check the bound single-product fallback. A failed group must never automatically replay through a less restrictive exchange.

### Reading a gateway trace

The gateway records a fixed `/:workspace` path on its request span and request log. The [enterprise telemetry contract](../adr/0103-mcp-telemetry.md) omits organization and product ids, tool names, handles, raw reasons and receipt values. Operation labels include reviewed core names. Trace ids, timing, platform-managed logs and related services can still reveal sensitive context. Use an access-controlled collector and enforce retention limits.

| Attribute family | Meaning and interpretation |
| --- | --- |
| `admetos.mcp.protocol` and `.operation` | Stateless or legacy. Reviewed core name, list type, generic direct call or protocol method category. The separate approval GET uses `approval_status`. Unknown caller strings never become operation names. |
| `admetos.mcp.outcome` | `result`, `tool_error`, `rpc_error`, `directory_error`, `gateway_error` or `not_found`. Inspect status codes separately for refusals before dispatch. An approval waiting for a decision can be a successful result. |
| `admetos.mcp.policy` and `.reservation` | Recorded policy outcome and pre-dispatch ownership result when those phases run. `start` grants permission to attempt dispatch. Only product and provider evidence can confirm the actual effect. |
| `admetos.mcp.recovery` | [Read-only comparison result](../adr/0086-mcp-reconciliation.md#interpretation). Investigate every conflict. No keys, references or input digests appear in this field. |
| `admetos.catalog.hits`, `.joined`, `.loads`, `.busy` | Per request counts of cached lookups, waiters sharing an already active load, newly admitted loads and rejected independent loads. The last counts isolate capacity pressure. Loads can fail or time out. |
| `admetos.catalog.bytes` and `.pressure` | Actual response body bytes admitted for the listing producers started by this request and refusals against the [shared active budget](../adr/0094-mcp-discovery-memory.md). Pressure occurs inside an admitted load. Do not add it to the count of lookup attempts. |
| `admetos.catalog.windows`, `.waves`, `.apps`, `.tools`, `.unavailable`, `.more` | Windows visited, scheduled waves, app positions considered, visible tools, unavailable products and whether another directory position exists. Compare totals per request and per window when using ranked search. Memory cuts may revisit app positions. Individual tool pagination has its own cursor. |
| `admetos.search.matches` and `.returned` | Total eligible lexical matches and the number returned for this page. A missing value can mean an unranked directory query. |

Calculate metadata reuse by summing `hits + joined` across comparable sampled requests and dividing by `hits + joined + loads + busy`. Leave it undefined for zero attempts. Track `busy` separately. A high reuse rate can coincide with excessive request latency, stale product schemas or unavailable dependencies. Compare access-denied and incomplete-discovery rates before interpreting an apparent speedup. See [counter tests](../../apps/mcp/test/catalog.test.ts) and [recorded spans](../../apps/mcp/test/directory.test.ts).

### State and retention

| State | Retention and consequence |
| --- | --- |
| Tool metadata and legacy discovery session | Up to 30 seconds in an isolate. A stateless product session is never retained. Live directory filtering remains required. Dynamic provider schemas may have their own shorter-lived or longer-lived cache. |
| Product authority | List up to 300 seconds, call up to 60 seconds, both no later than gateway-token expiry. An issued action can finish after revocation. |
| Pending approval | Default decision lifetime 24 hours. Held records have a seven-day retention period and may contain sensitive arguments. A status handle is never proof of authority. |
| Taint | Default policy window 900 seconds, configurable from 60 to 86,400 seconds. Labels can be retained for the maximum window. |
| Journal and gateway reservation | 30 days. A missing reservation after expiry cannot establish that an old action never ran. |
| Product command | Completed rows eligible for cleanup after 35 days. A cleanup call deletes at most 1,000. Pending rows require reconciliation. A provider's independent retention may differ. |

## Access key rollout

On Accounts choose `MCP_KEY_RECHECK`. The checked-in deployment uses `compare`. Omitting the setting or selecting `read` uses a fresh preliminary read for every redemption. Both paths validate the presented key against the primary database, require a single verified membership, audit the use and issue a fresh token. These checks are independent of the gateway's `MCP_METADATA_CACHE`.

With `compare`, an Accounts instance may keep 64 recent comparison records. Each holds at most 2,048 UTF-16 units in strings plus scalar fields, timestamps and a numeric 48-bit index. Treat that index, the workspace name, key and principal IDs, team IDs, roles, scopes, expiry and versions as private even though none can redeem a key. No raw key, full digest or token belongs in this table. Candidates stop being eligible at 15 seconds, without renewal on use. Entries are discarded lazily on access, eviction or isolate retirement. An idle process can retain an ineligible record. Select `read` for deployments that prohibit this retention.

Run `pnpm mcp:bench:authority` for statement counts and `pnpm mcp:bench:keys` for a local controlled comparison before changing the setting. The [paired runs](../testing/mcp-evidence.md#paired-key-timings) separate stable and changed records. On the tested path a matching comparison removes one statement. A changed value followed by a successful reread adds one. In a mix of those two outcomes the statement count improves only when matches exceed stale comparisons. Cold misses and other outcomes need separate accounting. Time each path too. A workload with little reuse, frequent membership changes or high database write contention may favor `read`. Deploy that setting on fresh Accounts instances for rollback. Confirm fresh audit counts, immediate refusal on revocation and unchanged product permission checks. Never add a key, digest, comparison index or full audit row to a benchmark log.

Apply 0023 and 0024 before deploying the issuer. Suspend minting during the transition. Verify every issuer can read `mcpAccessKey.requiresSelection`. Use a disposable one-day key in a test workspace. With the form defaults confirm revision 1, mode off, the permission audit row and no graph or product grants. Preview a single read, test before and after saving, then revoke and test again with the same previously redeemed token. Compare the displayed last use with the latest [committed key use](../adr/0108-mcp-key-activity.md) before deleting the test key. Verify its selection was removed.

[Existing keys](../adr/0106-mcp-key-selection.md) keep their policy. For a stricter rollout require individual selections at the workspace level after reviewing the affected callers. Rotate keys that must never inherit. During rollback retain the column and triggers. If any issuer ignores the key rule, block key authentication on all instances, contain previously issued grants and reconcile affected keys before resuming service.

## Workspace agent rules

1. Rehearse through migration [0035](../../apps/accounts/migrations/0035_mcp_agent_reads.sql) on a restored Accounts database. Check `mcpBoundary.agentReadRevision`, both boundary triggers and both client audit triggers. Existing rows start at zero and keep their current rules. Keep a verified backup.
2. Deploy readers, grant issuers and owners of the [Govern profile](#govern-agent-reads) together with the client editor before activating a restriction. Verify the pinned product SDK. Drain old editor replicas and outstanding previews. In a mixed rollout a strict reader can reject a new rule it cannot parse.
3. Follow [Choose which agent runs to allow](../specs/mcp-permissions.md#choose-which-agent-runs-to-allow) in a staging workspace. Use an ordinary agent, a list with variable inputs and a list with exact inputs. Confirm denial of both graph and product grants for ordinary agents in either restricted mode. Confirm a changed argument never reaches delivery in exact mode. Check that a specialist acting for a person has its own independent setting.
4. For every change, reconcile `mcp_clients.changed` and `mcp_permissions.changed` by workspace and revision. Check the effective `agentReads` value (`off`, `fixed`, `selected` or `general`). Never record form bodies, session IDs, arguments, proof values or names of selected records. A count above the display limit cannot identify who will lose access.
5. For an incident, pause the workspace or block agents, revoke affected principals, stop issuance and wait for any released tickets to expire. Direct app credentials need separate incident handling. Leave 0035 in place. To revert the editor, keep the access checks and run `pnpm mcp:verify:client-writes`. Never delete a policy field to make a prior reader accept it.

A client review uses the Accounts signing secret. Rotation or a new login invalidates outstanding reviews. The authorized administrator should review the latest page again.

## One-ticket rollout

1. Apply [0036](../../apps/accounts/migrations/0036_mcp_agent_spend.sql) after 0035 on a restored copy. Verify `mcpAgentReadUse`, its expiry index and four guards, `mcpReserveAgentRead` and its trigger. Apply this even before opting in because retention uses the table. Check the `mcpAgentRuns` count in retention. Keep all Accounts replicas on the same primary and every product on its own shared redemption store.
2. Complete [the Govern checks](#govern-agent-reads) and the existing fixed-key product redemption rollout. Stage the same SDK across products, Accounts, gateway and Govern. Older readers can reject the new marker. Never strip it or downgrade to a repeatable grant on errors. Rehearse `pnpm mcp:verify:agent-spend`, `pnpm mcp:schema:local` and `pnpm mcp:workerd` before enabling `oncePerTool` at Govern.
3. With a harmless exact two-read list, prepare twice, then race a group against one individual read. Reconcile each successful reservation by `agentReadRef` and `agentReadNumber` in `token.exchanged`. The number is the one-based position in the fully sorted read list. Use the protected `agent.mcp_reads` event to identify the run. Workspace history displays the mode and ordinal only. Do not copy opaque references to user-facing logs.
4. Expect at most one reservation per slot. It precedes signing, delivery and product redemption. Use product receipts to investigate missing results. On a timeout stop the job. Recover through a new approved decision if needed. Never delete a usage row or replay a whole group to reconcile a count.
5. If duplicates occur, stop issuance, block affected runs, preserve audit and redemption evidence and check the database bindings, writer topology, signing keys and clock skew. On rollback or restore stop traffic and drain every live grant and ticket first. Wait through their deadlines and the retention margin with trusted clocks. An older database can forget committed spends. Keep schema and old history during a code rollback.

## Govern agent reads

The [private agent profile](../specs/mcp-gateway.md#govern-agent-reads) is optional. Shipping the server does not change Govern's choice of grant. A Govern owner must explicitly use it. Existing person, specialist and general agent tokens retain their ordinary audiences.

1. Stage the same reviewed contracts, SDK, Accounts and gateway release. Update the product SDK before using exact arguments. Old verifiers reject the new audience at the gateway or the new agent proof at the product. Follow the [one-ticket rollout](#one-ticket-rollout) for fixed inputs with a count limit.
2. Validate that the enterprise gateway uses the named private Accounts entrypoint and checks workspace envelopes. Keep the public catalog bearer test in the release gate. Verify that Govern's confidential web client is enabled and has the agent grant, `client_secret_basic` and an active installation with `agents:act`.
3. Rehearse `pnpm mcp:workerd`. In a dedicated staging workspace, use one active agent, one installed product and two harmless read tools. Set a short expiry. Check the four core tools, the two native reads, the approved input objects and a receipt per read. Change one argument, use a different run's guard and revoke the agent between requests. Expect no deliveries on the denied paths. Read [the local evidence](../testing/mcp-evidence.md#agent-read-grants).
4. Log the workspace, counts, result, policy references and time window under the existing access policy. Look for `agent.mcp_reads` and `token.exchanged`. Keep bearer values, form bodies, names of private records, argument commitments and provider credentials out of logs. A successful mint records issuance approval. Only a product response establishes delivery.
5. Enable the SDK call for a small reviewed cohort. Stop on lost checks, partial groups, failed audit writes, signing issues or unexplained rate changes. To roll back, stop issuing these grants and use the workspace safety control or revoke the principal before reverting a service. Allow existing tickets to expire. Do not fall back to broad agent tokens. Direct app tokens and data already read require separate incident review.

## Fixed read key rollout

1. Pause issuance and keep new routes closed while upgrading. Apply [0028](../../apps/accounts/migrations/0028_mcp_fixed_reads.sql) after 0027, including the view and every trigger. Compare the migration ledger and schema against a separately reviewed contract. Check that old keys have `fixedReadDigest IS NULL` with unchanged scopes, deadlines, selection rules and saved revisions. Do not backfill digests.
2. Verify `mcpAccessKey_selection`, `mcpAccessKey_fixed_read`, `mcpBoundary_fixed_read_insert`, `mcpBoundary_fixed_read_update`, `mcpBoundary_fixed_read_delete`, `mcpIssueFixedRead` and `mcpIssueFixedRead_write`. Keep the individual-selection, key activity, audit and receipt triggers intact. The view always reads empty. Use the primary writer. Protect the issuer secret consistently across instances. Rotation invalidates pending reviews.
3. Verify all issuers enforce mandatory custom selections and all product adapters enforce the current list and call permits. In a disposable workspace try [one fixed read](../specs/mcp-permissions.md#create-a-fixed-read-key). The preview produces no key. Confirm once. Expect a revision-one receipt with graph off and separate `mcp_permissions.changed` and `mcp_key.created` events. Check the receipt digest against the audit through a separate channel. Retain creation events beyond the full five-minute review window even after deleting a key.
4. Verify a second operation under the same scope fails. Tighten a parent and check the same principal again. Revoke the key and verify an earlier token also fails. Test an ordinary key as a control. Check the [local rehearsal](../testing/mcp-evidence.md#fixed-read-key-verification) and perform a separate target rehearsal before rollout.
5. For an unavailable confirmation page or lost response, stop retries and check the user’s key list. Revoke any unclaimed key. Use the trace and audit record IDs in incident reports. Never log form bodies, key material, proof values or receipt files. The issuer limits this route to 30 requests per verified person per minute separately for listing and form submission. Preserve the 96 KiB request ceiling at ingress.

To roll back, close issuance first. Keep the schema, fixed key rows, restrictions and audit records. If earlier readers cannot enforce these limits, block key use and revoke affected credentials before downgrading. A restored database may predate a revocation or successful issue. Reconcile it against independent audit records, invalidate sessions and pending reviews, and verify current membership, client rules and tool bindings before restoring access. See [the transaction assumptions](../adr/0152-mcp-fixed-reads.md#transaction-assumptions).

## Read grant rollout

1. Pause key issuance and key use across every issuer. After 0028 apply [0029](../../apps/accounts/migrations/0029_mcp_read_grants.sql) on the Accounts writer. Upgrade every reader, including account export and ordinary key checks. Existing keys must have null `readGrantLimit` and `readGrantRef` and zero `readGrantsUsed`. No backfill is needed. Keep primary reads for authorization and a single ordered writer for debits.
2. Verify `mcpAccessKey_grant_ref`, the three `mcpAccessKey_limit_` triggers, both `mcpBoundary_limit_` triggers, the replaced `mcpIssueFixedRead_write` trigger, `mcpReserveFixedRead` and its `_write` trigger. Keep all prior fixed selection guards and audit protections. Exercise `RETURNING`, `changes()` and transactional trigger failures on the target D1 version. Compare all configuration and migration IDs against the reviewed build.
3. Run [the local tests](../testing/mcp-evidence.md#read-grant-verification). In a disposable target workspace create two different keys with the same ceiling. Confirm that listings spend nothing. Race the same key through two replicas. Verify consecutive ordinals under one private audit reference for each credential. Check that exhaustion prevents new actions using both the original credential and previously redeemed gateway tokens. Test the existing uncapped flow separately.
4. For reconciliation, on an authorized read replica or controlled export group `mcp_key.created` and successful `token.exchanged` records by organization, owner and `detail.readGrantRef`. Expect one creation, a stable `detail.readGrantLimit` and distinct, consecutive `detail.readGrantNumber` values from 1 through the committed count. Compare to `mcpAccessKey.readGrantsUsed` at the same snapshot while the row and full audit interval exist. Zero exchanges is valid. A successful exchange audit records the authorization, even if signing or delivery later failed. Protect the join label like other private activity data. Never include it in a public diagnostic.
5. Watch refusal rates, unknown commit errors, write latency, exhausted keys and mismatched audit counts. A storage interruption may occur before or after commit. Stop retries and check the primary. An ambiguous group may already have spent several grants. If a gap cannot be explained by retention, stop affected key traffic, preserve evidence and reconcile against an independently retained history. Keep the counts and strict boundaries in place during rollback. Never restore an earlier count into service. Revoke and replace affected credentials if you cannot establish continuity.

## Exact fixed receipt rollout

Upgrade all Accounts boundary readers, receipt tools and exports before enabling the newer fixed-key writer. Keep ordinary access, [0028](#fixed-read-key-rollout) and [0029](#read-grant-rollout) checks in place. No extra column or key backfill is needed. The strict boundary adds `fixedReadListDigest` and the effective exclusive end in Unix seconds. A pre-upgrade reader may reject new keys. Do not mix older instances into the serving pool.

On an isolated target, issue one capped and one uncapped key. Retrieve the receipt for each. Confirm the independent audit fingerprint matches the original bytes. Use [an exact read check](../specs/mcp-permissions.md#check-one-receipt) including the approved count. Change one assignment while preserving the same app and combined scopes and verify refusal. Confirm the copied list, parent deadline, redemption, old editable keys, directory, data export and revocation. Check that only the outer salted receipt digest enters the settings audit. If reverting, pause issuance, preserve both original files and the audit history and block affected keys on any instance unable to enforce the rule. Revoke and replace if necessary. Never strip unfamiliar fields to make an older reader accept an approval.

## Fixed argument rollout

Read [ADR 0169](../adr/0169-mcp-fixed-inputs.md) and [user setup](../specs/mcp-permissions.md#restrict-the-read-arguments). Require the exact fixed receipt rollout above. This version needs no new migration beyond the previously required 0028 and 0029. Keep personal access keys disabled in organizations that require a sender proof. Never copy a live access key between hosts for testing.

1. Inventory every product receiving delegated calls. Deploy a compatible TypeScript product verifier or Python rc2. For another runtime require the same fixed-input admission checks. Confirm the endpoint preserves the stateless protocol headers, receipt and exact compact request body. An older strict permit decoder will reject calls with `fixedInput`. A decoder that ignores new fields is unsafe for this feature. Keep the product unregistered until its owner supplies evidence.
2. Update the gateways, Accounts readers and receipt tools before offering the writer. If deploying Accounts as one Worker, drain older readers first or keep the new form unavailable at ingress until the cutover. Keep the gateway, authorization tokens, Accounts form bodies and headers out of logs, edge caches, browser analytics and traces. Set explicit proxy and header limits and test a maximum selection with the largest allowed membership. Reports must use synthetic arguments only.
3. On an isolated target, create two files the same member can read. Issue a key for the first file, pin the exact byte limit, and set four lifetime grants. Test the direct, routed and grouped paths. A different file, changed or omitted limit and a mismatched group must fail without a product call or debit. Verify a valid group consumes two grants and that exhaustion and revocation block new requests. Repeat with no grant limit and confirm no decrement is required.
4. Verify the private receipt against an independent audit fingerprint, your original read list and the exact JSON. Change one argument and require a failed check. Check the key list, permission editor, audit view, application logs, exports and error reports for accidental raw selectors. A copied read list has no arguments. The original JSON and receipt require private storage and retention limits.
5. Run [the release checks](../testing/mcp-evidence.md#fixed-argument-verification) and measure your deployment. The conditional write cache excludes input commitments. Compare signed byte sizes, primary read and write latency, p95 and p99, authority failures, audit reconciliation and policy decisions under your tenant load before expanding access.

During rollback, close new fixed-key issuance first. Revoke affected keys and let already signed credentials expire before retiring support for their verification. Preserve the immutable records for the applicable retention period. Never strip the restriction to restore compatibility or retry a partial delivery automatically.

## Issuer verification rollout

Accounts uses `MCP_PUBLIC_RECHECK = "compare"` on the private gateway binding. Omission or `read` selects a separate fresh JWKS read on every request. This setting is independent of `MCP_KEY_RECHECK` for personal access key redemptions. The [verification procedure](../adr/0138-mcp-public-key.md) always checks the token and current authorization and never reuses a decision.

1. Run `pnpm mcp:bench:authority` and `pnpm mcp:bench:issuer` locally. Verify the primary-key query plan, the indexed signing row, matching product grants and refusal counts. Compare local timing with the [paired measurements](../testing/mcp-evidence.md#public-issuer-key-comparison).
2. In an isolated test issuer, exercise a normal rotation, remove the old key with the established retirement procedure and verify rejection of an earlier token at the next catalog and exchange. Use disposable subjects. Never retire a production key for a drill.
3. Canary the setting on Accounts. Compare directory and exchange latency, refusals, database load and issuer errors, including during normal rotation. On regression set `read` and redeploy Accounts. Neither setting changes the signing key, issuer publication interval or refresh grants.

## OAuth consent rollout

1. Apply Accounts migration 0026 after 0025, in a single migration transaction. Verify `oauthConsent.mcpRevision`, `oauthConsent.mcpBound`, `mcpOAuthGrant` and its foreign key, the two grant indexes, `oauthRefreshToken_mcp_consent` and the rebuilt `auditLog_mcp_settings` index. Confirm all eight `mcpConsent_` triggers, foreign key enforcement, UTC provider timestamps and the regular retention sweep. Treat this table as part of the credential store.
2. Pause MCP authorization and gateway access during a mixed version upgrade. Switch every Accounts issuer and authority reader before reopening. Legacy credentials without a grant id work only for an existing legacy consent without a later reduction. A reduction can end those connections completely. Newly created consents require the new path. An old reader could ignore a withdrawal.
3. Run the [consent tests](../../apps/accounts/test/mcp-consent.test.ts) against the pinned provider. Repeat with each prospective provider version. Verify the stored code identifier, verification JSON, authorization code id on every rotation, consent adapter callbacks, signed grant reference, gateway token lifetime and one-time code consumption. Never record the credentials. On a disposable deployment, test each actual host with only `drive:read` selected. Confirm discovery and one Drive read, denial of writes and graph calls, empty optional choices, and denial without a grant change. Record hosts that require additional permissions as incompatible with that profile.
4. Authorize with **Stay connected**, rotate and open a second review. Narrow consent and verify the previous access token can use only continuously allowed scopes. Try an earlier refresh and a pending code after reapproval. Both must stop. Check a fresh grant and the same client in a second workspace. Revoke all consent and reconnect. No old access token may work again. A failed audit insert must roll the whole statement back.
5. Watch grant count and age, successful cleanup, consent errors and D1 rows written on revocation. The index limits work to the affected grant. A large number of retained sessions still costs writes. Verify the expiry sweep and keep credentials and scope histories out of telemetry. Roll back with public MCP access paused. Preserve the new table, columns, triggers and audit history and use a forward repair or require a fresh connection before reopening.

## First read selection rollout

1. Complete ordinary [consent](#oauth-consent-rollout), [proof](#sender-proof-rollout), receipt and through-0029 migrations. Apply [0030](../../apps/accounts/migrations/0030_mcp_consent_reads.sql) only on the Accounts writer. Check `mcpApproveReads`, `mcpApproveReads_write`, `mcpReadApproval`, `oauthConsent.mcpReadMode`, `mcpReadMode_change`, all three approval guards and the new `mcpConsent_code` trigger against the reviewed schema. The view must return zero rows. No backfill or new token format is needed.
2. Keep the new review closed while versions differ. Install the issuer and signed review forms together. Upgrade the SDK for hosts that validate the opaque grant id. New read grants start with `r1_` and 32 lowercase hexadecimal digits. Earlier strict issuers reject these tokens. Serve `/consent` and `/consent/reads` from the issuer origin only. Exclude both from caching, redirects, URL and form logging, analytics and third-party assets. A failed first review must have no automatic fallback to the ordinary grant.
3. Run the [pinned provider and local Worker checks](../testing/mcp-evidence.md#first-oauth-read-selection). For staging use an unconnected registration with a disposable person in a test workspace. Choose two eligible reads. Verify time, destination, sender mode, scopes, no graph and refresh default. Cancel once. Complete once. Confirm one client receipt, the two successful audits and no sibling read with the same scope. Repeat after a team block, with an expired review, and with a host that requests refresh. Broaden the client settings and verify the original token and its refresh still see only the first reads. Retain the default on a new review, then intentionally remove the first limit for subsequent sign-ins. Only new authorizations should use the wider setting. Revoke consent and confirm old and new grants stop.
4. Monitor issuer `mcp_consent.read_write_failed`, `mcp_consent.write_failed` and consent completion without collecting form values. A warning means the outcome needs review. Inspect the connection and audit in Accounts before any new attempt. A saved selection may survive a lost callback. Never replay a code or advise a user to grant an extra scope to clear an error.
5. To roll back, block new reviews on every issuer, keep the view, triggers, original approval rows and existing restrictions, and use only versions that enforce or refuse limited grants. Keep code creation and token exchange closed if any issuer lacks the mode-aware code trigger or accepts an unknown grant reference. Existing ordinary consents remain in mode 0. Never rewrite mode 1 as ordinary, strip a grant prefix or hand-edit a receipt. Restore the grant, consent and approval tables together. If a reader ignores those rules, suspend affected OAuth access through the gateway, revoke affected consents, contain issued grants and verify clean denial before resuming. Expiring the selection alone leaves sign-in and refresh intact.

## Sender proof rollout

1. Inventory OAuth consumers across Accounts. The provider advertises one DPoP profile for the issuer, ES256 and an inclusive proof age of 60 seconds with five seconds of future tolerance. Migrate other DPoP consumers first if necessary. Check synchronized time, S256, key persistence, rotation, host support for partial consent and resource metadata, and the ability to sign every gateway request. Bearer clients can continue in workspaces that allow them.
2. Apply `0027_mcp_proofs.sql` after 0026. Verify `oauthClient_mcp_dpop_revision` and the two `mcpBoundary_clients_` triggers. Preserve the provider verification store and expiry sweep. Route Accounts to the new implementation before opening the new gateway. Pause public MCP whenever issuer readers disagree on valid subject shapes. Never roll back to readers that accept a bound token as Bearer.
3. Grant only the global gateway a private binding to `McpIssuer`. Inventory all bindings and RPC consumers using the deployment control plane. The source preflight checks declared bindings only. This entrypoint may delegate already verified subjects to Accounts. It must have no public route. Keep confidential client authentication for exchanges. Restrict production deployment rights, separate environments and rotate the gateway secret if the boundary is lost.
4. Apply Durable Object migration `v6` and bind `MCP_PROOFS`. Keep the namespace, prefix `mcp-proof-v1:`, digest construction and shard function unchanged across all replicas and rollbacks. The first base64url character selects one of 64 shards. Use one namespace per issuer and gateway environment. All replicas serving the same public resource must agree. Preserve the public origin and exact path at ingress. Never log proofs, Authorization headers, raw requests, refresh credentials, signing keys or unredacted exception data.
5. In the private stage follow the [proof flow](../specs/mcp-gateway.md#oauth-sender-proofs) with a disposable member. Verify a Drive read after refresh, a separate GET proof for an approval, one accepted use of a repeated proof across two replicas, 401 for the same token sent as Bearer and failure when the proof store is down. Send no test traffic to an unrelated host. Check raw access-token redaction, key isolation, namespace permissions, 401 and 503 rates, p95 latency and writes per request at expected regional load.
6. Require proof for one pilot workspace. [Review affected registrations](../specs/mcp-permissions.md#require-oauth-sender-proofs), both approved and unreviewed. Check that old bearer connections cannot obtain a fresh permit and that the current control remains visible in Accounts. Explicitly block the other credential types when required. Record client version and observed support separately for each host. An unsupported client stays blocked.

**Recovery.** Restore the durable binding and last compatible deployment. Do not disable proof verification or silently relax policy. A reservation lasts 90 seconds and cleanup removes up to 512 expired rows per alarm. If reservation history or shard routing is lost, close public traffic before replacing it. Wait at least the complete proof lifetime plus the maximum measured clock difference after the last old admission, with a minimum hold of 90 seconds. Validate single admission before reopening. If a key is lost, revoke that connection and sign in again with a new key. A failed response can leave an already reserved proof or a submitted command. Check the operation before any further write.

## Receipt rollout

Before upgrading Accounts, apply migration 0025 in one migration transaction. Confirm both permission triggers, both client audit triggers and the partial index. The schema preserves existing revisions without fabricating fingerprints. During rollback leave the column and triggers in place. An older editor can still record a change without a new receipt. Drain old writers before relying on full coverage.

Use a disposable workspace to save a restriction. Capture two successive receipts for the same target and check [the comparison](../specs/mcp-permissions.md#compare-two-saved-revisions) against the two audit records. A strict `--no-expansion` check should pass for an adjacent reduction, fail on a restored permission and fail when an intermediate revision is absent. [Compare the downloaded bytes](../specs/mcp-permissions.md#verify-a-saved-revision) against an independent manager session. Save again and confirm the previous fingerprint, a fresh file and rejection of the previous download form. Check the export audit event and confirm that neither logs nor telemetry contain the file or its nonce. Establish ownership and retention for private copies. A user can still hold an earlier receipt after leaving, deleting a workspace or revoking credentials.

## Registration policy rollout

Start in an isolated workspace. Check that every Accounts instance resolves the [current registration](../adr/0100-mcp-client-admission.md) before enforcing a list. Have a controlled device connect using the intended host. Verify exact callbacks against the managed configuration. Cross-check the fingerprint from the signed-in user's connection page. Two clients with the same display name must be distinguishable. Pre-stage approvals for essential existing registrations. Consider the bound of 256 approved registrations. Confirm client refresh behavior before choosing a registration method at fleet scale.

Use [workspace client rules](../specs/mcp-permissions.md#review-which-clients-can-connect). To restrict a workspace to specific OAuth clients, block access keys as well. Decide independently about specialists and agents. A blocked connection can still be authenticated. Require a denied discovery, product call, held replay and graph exchange. The positive control is a specifically approved registration with a narrow matching selection. Check that removing a review stops new grants on the same connection. Record the policy revision and aggregate audit event. If registrations change after deployment, compare the new metadata and verify control of every callback before review. Reverting URL text cannot restore the previous review.

## Product role upgrade

1. Capture the current product registrations, installation pins and affected selections through the approved administrative process. Use [the product inventory](../specs/mcp-products.md) to compare Billing, Candor, Cards and Drive. Their release bindings changed while the individual public wire definitions stayed the same.
2. Update consumers of `ToolAccess` first. This includes Accounts, the gateway, conformance tools, SDKs and the products. Earlier strict readers can reject a registration containing `personRoles`. Do not remove the field to make mixed versions pass. Keep the affected route disabled during an incompatible transition.
3. Run `pnpm mcp:inventory` and review any changes. Run signed discovery and the [release checks](../specs/mcp-product-guide.md). Test with each current member role and a separate agent. Confirm record-level refusals and revocation. Check that a refused operation did not enter the command log.
4. Register the reviewed product manifests and review the installation differences in an isolated workspace. After the effective declaration changes, old custom selections bind to an earlier fingerprint. The connection can lose access to the entire changed product. Review parent selections first, then individual connections. Restore only the intended tools and scopes through the normal permission preview and save steps.
5. Confirm the current access view, discovery and a safe authorized read. Compare the registration binding and the listing separately. On `mcp.inconsistent_grant`, keep the product disabled until the issuer and gateway agree on active roles, required scopes and versions. Avoid logging subject tokens or records.
6. For rollback, block the route or connection first. Retain the stricter role checks and signed grants until all clients can enforce the intended limits. A reversion to an older manifest requires a new review.

## Signed product list selection

1. Register each complete, reviewed catalog with the current protocol and explicit access declarations. Check the catalog of the staged product, including hidden or disabled names, against its full Accounts registration. Do not enable the route on mismatch.
2. Deploy Accounts first on every path used by the gateway. Confirm both individual and grouped list exchanges carry the [signed selection](../specs/mcp-gateway.md#signed-product-list-selection). Observe only the outcome of verification. Avoid logging the JWT, names or bitmap. Keep gateway filtering and the definition lock enabled.
3. Allow prior list credentials to expire, at most 300 seconds after the last pre-upgrade issuance plus operational clock margin. Drain old in-flight requests. Roll out the product SDKs, adapters and conformance kit as a unit. Existing opaque or legacy registrations require migration before this upgrade.
4. Select just one of two tools sharing a scope. Confirm the other disappears at the product and gateway, across a second page if applicable. Repeat for a person and an agent. Remove access and confirm no new credential is issued. Run `pnpm mcp:workerd` locally and repeat the checks against staging.
5. When changing registered names, block dispatch, update the reviewed registration and deployment together and verify both sides before reopening. For rollback keep the newer issuer and filters or close the route first. Never ignore missing claims, retry a refused list with an unrestricted token or reinterpret positions after a catalog change.

### Rolling out selected discovery

1. Check the complete local catalog, product registration and gateway definition review together. Include tool names that are hidden by default. The gateway checks the issuer's selection for every reviewed current product list, including ordinary discovery.
2. Upgrade Accounts first. Verify [selected list requests](../specs/mcp-gateway.md#limit-a-product-listing-to-selected-reads) on the single and grouped routes. Older issuers reject the extra field. Products using signed selection can use the same JWT format. Upgrade the adapter and Connections together for the provider lookup savings. Roll out the gateway last.
3. Run `pnpm mcp:bench:checks` in isolation and `pnpm mcp:target:rehearse` with synthetic identities. Check per-product names, scopes and bytes only in fixtures. In staging verify one allowed read, another disallowed name sharing its scope, a grouped comparison, a provider disconnection and ordinary broad search after each. The new key must remain restricted throughout.
4. A failed check can affect a complete exchange wave. Compare the versions of the issuer, operator review and product registration privately. Suspend a mismatched route. Avoid publishing directory entries or token contents. For rollback restore the previous compatible gateway with the newer issuer. Never strip `onlyReads` from an existing request or retry a refusal with a broader permit.

### Rolling out private read resolution

Use [private read resolution](../specs/mcp-gateway.md#private-read-resolution) only after signed selection and grouped exchange work on every replica. The shipped mode remains `on`. Review [the workload measurements](../testing/mcp-evidence.md#private-read-resolution) before deciding whether the additional mode suits a particular target.

1. Confirm the enterprise profile, a dedicated `McpIssuer` service binding available only to the gateway, confidential client authentication, product service bindings, reviewed destinations and current definition checks. Keep `MCP_BATCH_DISCOVERY=on` during the Accounts upgrade. Let older issuer instances drain.
2. Run `pnpm mcp:bench:resolution:cost` and `pnpm mcp:bench:resolution` locally. Check the signed list audit count, independent action count and actor isolation. Test both a fixed key and a delegated client, including a proof-bound consent withdrawal. Use only disposable data in profiling.
3. Enable `gateway.batchDiscovery` = `private-reads` in one new reviewed staging target, or set the corresponding `MCP_BATCH_DISCOVERY` variable through the normal release process. Keep metadata retention unchanged. Exact checks can still use the ordinary directory when retention is enabled. Guarded confirmations take the fresh path.
4. Compare the staged version with `on` at similar load. Inspect latency and error tails by operation, request and response byte counts, issuer database work, memory, signing limits and the per-target exchange audit. Exercise a revoked key, product removal, scope reduction, missing reviewer entry, stale guard, mixed public route and unavailable binding. Test a full private selection with one denied name. Check the remaining list token grants only eligible names. Do not log bodies, tokens, raw schemas or arguments to diagnose this.
5. Roll back the gateway to `on` for future requests if the issuer cannot resolve a selection, more bytes or slower tails are unacceptable, or the deployment is mixed. Confirm rollout completion before reverting Accounts. Keep signed selection support in place. Use `off` only for compatible individual exchanges. A client with an uncertain outcome must inspect the receipt before any new attempt.

## Rolling out private grouped read grants

Keep `MCP_GROUP_GRANTS=separate` for initial deployment and during mixed upgrades. This optional enterprise setting applies only to approved read groups routed exclusively to private product services. Check [the protocol](../specs/mcp-gateway.md#private-grouped-read-grants), [database invariant](../adr/0187-mcp-group-grants.md#accounting-invariant) and [local measurements](../testing/mcp-evidence.md#private-grouped-read-grants). Leave discovery mode unchanged during this comparison.

1. Finish the [read grant rollout](#read-grant-rollout) and verify single-use storage, current adapters, private routes, the exclusive `McpIssuer` binding and separate per-action policy decisions. Upgrade Accounts first and drain older replicas. The group uses the existing reservation view and triggers. Confirm primary reads and ordered inserts on the target D1 version.
2. Run `pnpm mcp:verify:group-grants`, `pnpm mcp:bench:grants:cost` and `pnpm mcp:bench:grants` against local fixtures. Verify independent grants, ordinals, receipts, actor separation, expiry and no secret telemetry. Reproduce in an isolated workspace on representative infrastructure with synthetic data and approved load limits.
3. Set `gateway.groupGrants` to `private-reads` in the new staging target, or set the corresponding Worker variable through the reviewed release. Verify one action exchange for a private triple and separate calls for mixed routes. Remove one installation between policy and issuance. Check that only the revoked slot is withheld. Refuse one policy decision in a new group and check that no action is issued.
4. On a temporary key with three grants, race two pairs across replicas. Expect one full pair and one first eligible slot, three distinct audit ordinals and at most three product redemptions. Check a separate two-grant key after loss of the entire issuer reply. Both grants must remain spent, with no product action or retry. Stop and reconcile any discrepancy with the product owner.
5. Compare same-product pairs, two-product pairs and triples separately by actor. Check issuer work, request and response sizes, policy and product rates, tail latency, timeouts, missing outcomes, mixed deployments and quota contention. Inspect counts only. Never capture headers, tokens, argument values, private commitments or response bodies.
6. Disable grouping for future requests on any compatibility or accounting discrepancy, or if cost, latency or delivery gets worse. Confirm all gateway instances have drained before rolling back the issuer. Never replay a group, reset an ordinal or clear single-use storage to recover an uncertain result.

## Verify the policy service

Use this check on every protocol, policy-engine, membership, tracing and approval change. The gateway applies an [independent minimum](../specs/mcp-gateway.md#independent-policy-check) automatically in enterprise mode. Keep the policy service mandatory throughout the rollout.

1. Run `pnpm mcp:verify:policy-floor`, `pnpm mcp:verify:approval-coverage`, `pnpm mcp:verify:mandate-history` and `pnpm mcp:verify:policy-service`. Have the service owners run [the same acceptance profile](../testing/mcp-policy-service.md) on their own isolated builds. See the [local reference results](../testing/mcp-evidence.md#independent-policy-check). Confirm the shared policy version, rule vocabulary, time bounds, decision receipts and complete approval evidence with the Govern and Operate owners.
2. On an authorized staging fixture, check a single allowed read, a mixed group and an approval recheck. Each policy question must have a new random trace even if the host reuses its transport trace. Confirm the matching W3C header and response trace, separate receipts and a matching arguments hash on every obligation. Restrict audit access. No raw policy messages in routine logs.
3. Check an agent's production change and an attempt to take back another person's work. Expect denial. Check a sensitive change, a non-production irreversible agent request and an agent contacting an external system immediately after consuming untrusted content. Require the applicable independent approvals. Check person substitution, two agents with the same role and a veto by an eligible voter outside a named team.
4. Independently verify a valid and an expired mandate, actual grantee and resource checks, budget consumption, agent ownership and labels around the configured time window. Require zero cache lifetime for every named mandate and one `mandate.applied` reason whenever a grant lifts a rule. Verify the actual ledger after a lost reply and after a product refusal. A mandatory Accounts approval must exclude spending. A held call must resume without another mandate. Some of these facts are invisible to the gateway. Test policy outages, malformed answers and mixed versions with isolated fixtures. Ensure no action grant, hold execution or product dispatch on disagreement.
5. Include `"mcp.policy_mismatch": 0` in the [event budget](mcp-health.md#define-targets). Stop expansion on any mismatch. Check version compatibility and the exact stage history with the policy owner. If the policy service cannot satisfy the contract, keep affected actions suspended. Revert to a compatible reviewed release or repair the service. Never use a development fallback to restore access.

## Change input rollout

Use [D950–D970](../adr/0192-mcp-input-limits.md) and [D971–D988](../adr/0193-mcp-input-editor.md) with the [operator examples](../specs/mcp-permissions.md#limit-change-inputs). Existing settings have no new input rules. Applying the migration alone grants nothing.

1. Complete the [preview rollout](#preview-requirement-rollout) and, where used, [independent approvals](#independent-approval-rollout). Verify a restorable backup and rehearse migration 0034 after 0033 on the target schema. Confirm `mcpBoundary.inputRevision` defaults to zero on existing rows and both `mcpBoundary_created` and `mcpBoundary_changed` include the input checks, previous safety checks, count and receipt audit. Stop on drift or partial application. The [local checks](../testing/mcp-evidence.md#change-input-limits) cannot establish the state of a remote database.
2. Install compatible strict product verifiers before serving any new grants. Deploy compatible Accounts and gateway code together behind the private service binding. Keep old versions out of the request path before offering the editor. Keep the normal HTTPS endpoint from establishing private caller context. Check gateway workers, policy workers and request telemetry for accidental body capture. Never log private directory data, authorization headers, selected values, pending payloads or editor forms.
3. In a disposable workspace, save an explicit cap, a narrower personal cap, and overlapping and disjoint exact choices. Inspect the affected fields using **View current access**. Verify the smaller maximum, explicit fields, denied direct call, preview and separate approval requirement. Confirm an unaffected read remains eligible. Check a missing input, wrong ordinal, stale preview, changed membership, concurrent save, blocked audit insert, and renewal after a registration change.
4. Compare the private saved revision with the audit receipt. Validate that the public directory and public grant paths never disclose the rule values. Exercise [fixed reads](#read-grant-rollout), private discovery, grouped grants and approved holds if enabled. Run `pnpm mcp:verify:input-limits`, `pnpm mcp:verify:input-writes`, `pnpm mcp:bench:inputs`, `pnpm mcp:schema:local` and the compiled Worker gate before expansion.
5. On unexpected behavior, stop new work with **Pause or limit access** and contain in-flight product and provider requests separately. Inspect permission revisions and operation receipts. A signed call ticket can still be usable for its remaining lifetime, up to 60 seconds. A provider operation may outlive that interval.
6. For rollback retain the migration, input-aware readers and protected writer. Do not remove a rule merely to accommodate an older application. If retirement is authorized, maintain the pause, review each affected level, remove rules with the current editor, verify the receipts, drain grants, and separately assess compatibility with every remaining restriction before replacing code. Restore access only after checking actual effective permissions.

## Independent approval rollout

First complete the [safety](#safety-limit-rollout) and [preview](#preview-requirement-rollout) checks. This feature starts inactive. Read the [decision record](../adr/0185-mcp-approval-minimums.md) and the [protocol and failure states](../specs/mcp-gateway.md#independent-approval-checks).

1. Apply Accounts migrations in order through 0033. Verify the three safety and membership views and both permission audit triggers. Verify uniqueness of `auditLog.id` and at least 365 days of audit retention. The application uses the existing index for single issuance. Capture a fresh schema report. An old report cannot confirm a deployment.
2. Roll out the compatible Accounts readers and writers, every private issuer, gateway and reviewed product adapter before allowing edits. Restrict the gateway service binding and confidential client to the intended deployment. Ensure `MCP_ACCOUNTS` resolves privately. Public OAuth authentication by itself cannot request an approved action. Review access to any trace or error capture on that path. Disable body logging.
3. In the real approval service, confirm that an authenticated gateway can add argument-bound requirements to a remote allow or existing hold. Verify the exact resulting obligations and original policy receipt in the audit trail. Confirm delivery of the right inbox tasks, authenticated voters, current teams, refusal, expiry, report handling and cancellation. A service requiring an exact match to remote obligations alone can decline the opening. Keep the change blocked until that integration is approved. Never forge or rewrite a policy receipt.
4. In an isolated organization use a disposable product and three other verified people, including two admins. Require two people including one admin for ordinary writes and three including two admins for irreversible actions. Check discovery and `/all` on two hosts. Test a self-vote, a repeated vote, a role loss before execution, a disconnected approval service and simultaneous execution. Verify no dispatch after closure, one success audit per approved hold at most and a single product operation. Check the separate receipt for settings. Exercise direct, OAuth, sender-bound and agent connections in scope.
5. To stop new requests, pause from Accounts and contain any signed or in-flight work separately. Check both the product operation and Govern before taking further action. A grant audit may survive a signing or network failure. Never repeat a command or revive a closed hold as a health test. When removing a minimum, inspect access that could return and retain any separate preview requirement you still need. Recheck inherited minimums, receipts and outstanding holds before resuming.
6. On rollback keep the migration, the approved issuer and strict compatible readers. An older writer can lack the protections needed to preserve a stored minimum. Do not enable it. Pause access while resolving a mixed deployment. Check administrative recovery access outside MCP before rollout.

## Preview requirement rollout

Complete the safety rollout below first. Install current product adapters before enabling reviewed changes. Upgrade Accounts, every gateway replica and applicable clients. Require encrypted, authenticated private service bindings. Older grant readers can fail closed, including for reads. Check for up to 45 bytes of reserved space on existing selections. Keep the existing pause available when only 18 bytes remain.

In an isolated workspace with a disposable read and write, verify a direct operation works before enabling the requirement. Inspect the personal and workspace requirements separately. Enable **Matching preview required**. Confirm the direct name disappears on `/all`, search returns `requiresChangeReview`, a stale preview and direct command fail before policy, and only a new matching submission can reach policy. Inspect both operation records. Repeat with two replicas, an earlier direct approval, an agent and a personal token. Run `pnpm mcp:verify:review-limit` and `pnpm mcp:workerd` locally.

Use independent approval rules for actions requiring human intervention. A reviewed request can come entirely from an automated client. Check aggregate refusals and activity events when enabling the setting. To release a requirement, review every saved page and compare the underlying choices. Confirm that requirements at other levels continue to apply. Keep the migrated triggers and upgraded readers during rollback.

## Safety limit rollout

1. Apply Accounts migrations through [0033](../../apps/accounts/migrations/0033_mcp_change_approval.sql) in order. Migration 0031 adds the `mcpSafetySession` view. Migration 0032 joins the active verified sessions to memberships in `mcpSafetyMember` and revises the permission audit triggers. Migration 0033 adds `mcpApprovalMember` for the current user and role checks. No view should include a credential. Verify schema results against this release before changing traffic.
2. Deploy compatible Accounts readers and writers, including every private issuer path, before exposing the [additional review](../specs/mcp-permissions.md#pause-or-limit-access). Older strict readers reject the new field. A writer missing the migrated session view cannot process a safety review. Retain the migration on rollback and use compatible readers while any such field exists.
3. On an isolated workspace with a non-sensitive test product, check the saved underlying choices. Confirm a team pause blocks an existing token on two gateway replicas, including a previously prepared request. Review the audit event and independent receipt. Repeat after a fresh token and on a client that connects over the generic gateway.
4. Test **Basic reads only** against a basic read and a mixed-use read. Then test **Product reads only**. Both block graph access and writes. Confirm a stale release conflicts after another edit. Check inherited and fixed-key behavior separately.
5. For normal operation, monitor review rejections, audit write failures, incorrect visibility, missing receipts and changes to stored choices during pauses. Alert on a safety reduction outside the authorized window. Use the authenticated organization activity feed and permitted aggregate counters. Do not log the form, signature, prior rule, tool names or client URLs.

Applying a pause preserves choices and always needs confirmation. A normal settings edit can change the underlying choices without clearing a limit. Restoration requires a current review and a separate acknowledgment. If a safety POST loses confirmation, read back the revision and check the activity record before retrying. If Accounts is unavailable, contain the incident at the gateway or product and verify outstanding external actions independently.

## Incident playbook

For `mcp.app_unavailable` with `cause=definition_mismatch`, compare the running product revision and the gateway's packaged `definitions.json` against the reviewed release pair. Preserve identifiers, versions and timing. Keep unreviewed raw tool text out of logs. Restore compatible builds or suspend the route. Never replace the reviewed digest with the one inferred from a live mismatch. Include the [source checks](../specs/mcp-product-guide.md#review-changes-to-a-built-in-product) and a cold, signed review when re-enabling.

1. **Contain.** For a reversible stop, choose **Paused** on the affected connection, agent or workspace in [MCP permissions](../specs/mcp-permissions.md#pause-or-limit-access). If a prior selection fills the 18-byte reserve, stop the affected grant or use a suitable parent restriction immediately. Revoke compromised credentials at the issuer. For a product problem, suspend the route and product access as needed. Disable graph independently. In-flight signed grants and ordinary product credentials need product-side containment.
2. **Establish scope.** Use the request trace, policy receipt, operation status, installation revision and journal id in an authorized console. Preserve the incident window and relevant audit evidence. Confirm whether a provider received the action. Do not copy credentials into logs or chat.
3. **Classify.** A read can be repeated after rights are restored. For a mutation, use `admetos_describe` with the original tool name, intent key and `checkProduct: true`. Compare both records and check the actual business result. Never automatically resubmit, clear a reservation or replace the key. A submitted or indeterminate operation requires product and provider evidence. On a completed operation inspect the real resource. If the status is absent, check retention, actor, workspace and the product before inferring that a new action is safe.
4. **Recover.** Use an authorized product reconciliation or a recorded exact inverse only if still permitted. Do not delete pending rows, clear the operation namespace, change the key to force a retry or auto-replay a held action. A manual reversal needs the product owner's normal approval.
5. **Restore.** Recheck all affected layers and a negative test, verify audit continuity and counters, then restore access in a small cohort. Record user impact, repair evidence and outstanding reconciliation.

| Signals | First check |
| --- | --- |
| `mcp.destination_disabled` or `mcp.app_unavailable` | Compare registered and pinned URLs, owner approval, binding name, live grant, product readiness, deadlines and schema limits. |
| `mcp.ratelimit_unavailable`, `mcp.rate_limited` | Check the Durable Object, deployment classes and tenant budget. Respect `Retry-After`. Never rotate credentials to increase capacity. |
| `mcp.policy_unavailable`, `mcp.approvals_unavailable`, `mcp.waitpoint_unavailable` | Check Govern service-token issuance, authority availability and hold storage. Leave required decisions closed. |
| `mcp.operation_unavailable`, `mcp.operation_duplicate`, `mcp.operation_unacknowledged`, `mcp.call_indeterminate` | Start the reconciliation path. Compare gateway and product reservations before any operator intervention. |
| `mcp.taint_unrecorded`, `mcp.result_scrubbed` | Verify provenance persistence and the source product's data projection. Review only redacted telemetry. |
| `mcp.journal_unavailable`, `mcp.compensation_conflict`, `mcp.compensation_unresolved` | Inspect the existing record version, inverse policy, handoff history and actual provider state. |

## Rollback decision

For a discovery regression, switch off grouping first. For a changed app, withdraw its route and retain the approved previous manifest until the owner confirms the intended grant. For a gateway regression, route to a known-good **compatible** build that enforces the active permissions and operation contract. If none exists, hold the affected feature closed. Never restore a legacy issuer that ignores installed tool pins or personal restrictions.

Retain additive D1 changes, Durable Object classes and unresolved claims through code rollback. A database restore can remove a recent revocation or reservation. Pause writes first, restore into isolation, replay authorized changes with the owning service and reconcile provider receipts. Reopening requires current grants, passing denials and independent confirmation that uncertain mutations cannot be delivered again.
## Desktop OAuth pilot

1. Confirm the target workspace allows the desktop use case. Review the supported host version, browser launcher, proposed scopes and return addresses. Deploy the [issuer and gateway proof profile](#sender-proof-rollout) first. Keep the workspace rule unchanged while checking host support.
2. From a frozen install, run `pnpm mcp:clients:test` and `pnpm --filter @admetos/e2e exec vitest run test/mcp-oauth-client.test.ts`. Build the [standalone package](../../integrations/mcp/README.md#desktop-oauth-over-stdio) twice. Compare contents, review its notices and publish the digest through your organization's trusted release channel. Pin addresses in the build. Distribute no profile or credential with it.
3. As an approved pilot user on a trusted desktop, verify the digest and `--help` output. Choose an explicit first read scope. Register once into a private new directory. This writes a public registration at Accounts. Verify the absolute paths in `mcp.json`, review the callback, protect both files, and merge just that server entry into the host. No key or token belongs in the entry.
4. Confirm the host can wait for interactive sign-in. Verify a version probe reveals no workspace data and opens no browser. Verify the first authenticated request opens exactly one sign-in. Try a refusal first. No tool should run. Inspect the origin, workspace and exact authorization choices on a fresh attempt. Confirm any required workspace registration review and separate personal limit before a product test.
5. Verify `admetos_search` against the expected app, one approved read and a denied selection. Test the actual desktop launcher, sign-in timeout, port conflict and clean shutdown on each target operating system. Repeat with renewal only if required. Verify revocation in Accounts after a crash or failure. Never collect a callback URL, token, private key, actual tool response or code in a ticket.
6. To withdraw the pilot, revoke its consent, remove the client from the workspace allowlist if applicable, stop the process and remove the profile and server entry on the desktop. Check for prior in-flight operations by their original idempotency keys. Retire the public client registration using the normal issuer process when no other approved user depends on it.

An occupied loopback port is a hard stop. Confirm there is no other active sign-in. If needed, enroll a replacement with approval and retire the old registration. A new port, client ID or proof mode can require fresh review. A changed issuer or gateway requires a reviewed rebuild. Do not weaken a workspace setting to accommodate an incompatible host.

## Build materials

Operate from a clean, trusted checkout in `platform`. Record the revision, system, Node version, Python version and package managers. Build twice on independently provisioned machines for release approval. Review all changed outputs, the package inventory, declared licenses, dependency lock, dependency integrity and deployment settings. Do not use an unreviewed pull request to supply both the program and the approved digest.

```sh
set -eu
pnpm install --frozen-lockfile
evidence="$(mktemp -d)"
pnpm mcp:workerd --sbom "$evidence/workers.cdx.json"
pnpm mcp:check:python --out "$evidence/python"
python3 -I -B integrations/mcp/test/wheel_test.py "$evidence"/python/*.whl
pnpm build:packages
mkdir "$evidence/npm"
for p in contracts sdk conformance; do
  (cd "packages/$p" && pnpm pack --pack-destination "$evidence/npm")
done
bash ../.github/scripts/consumer-smoke.sh "$evidence/npm" packages/conformance/test/fixtures
(cd "$evidence" && sha256sum workers.cdx.json python/*.whl npm/*.tgz > SHA256SUMS)
```

The two package managers can contact the configured registries. Use the [trusted wheelhouse option](../../integrations/mcp/python/README.md#install-and-verify) for Python and a prepared package cache for offline runs. The smoke check uses an empty temporary project and installs the three packages together. The commands do not register a client, deploy or publish packages.

After approval, verify the inventory against the approved digest on the intended release machine. `APPROVED_MCP_SBOM` must include `sha256:` and exactly 64 lowercase hexadecimal digits. Use an independently authenticated release record.

```sh
: "${APPROVED_MCP_SBOM:?Supply the independently approved Worker inventory digest}"
comparison="$(mktemp -d)"
pnpm mcp:workerd --expect-sbom "$APPROVED_MCP_SBOM" --sbom "$comparison/tested.cdx.json"
```

The functional test runs on the dry-run Worker files before the report is written. An output file must be new. The command stops on an unaccounted module, changed measurements or a mismatched digest. The performance commands are separate. CI retains its Worker inventory for seven days. Copy the reviewed file and hashes into controlled release storage before that window closes. Never retain the raw metafiles, maps, temporary credentials or test databases as release attachments.

The [inventory](../adr/0147-mcp-build-materials.md) lists local JavaScript, contributing packages and runtime imports. It omits platform services, static assets, the browser and host programs and deployment bindings. A changed environment or different bundle step requires a fresh inventory of that release. Compare published content with approved artifacts using your normal authenticated deployment process. Record the deployed version IDs, configuration evidence and rollback target separately. A matching hash alone establishes neither origin nor production readiness.

### Single-use read rollout

The signed marker changes the product permit for budgeted fixed keys. Use this sequence for [ADR 0175](../adr/0175-mcp-redemptions.md) including product builds paired with the correct SDK. Leave business records, unmetered credentials, command stores and issuer grant totals intact.

1. Identify every product and replica available to the pilot, including independent applications. Pause affected selections in Accounts. Keep the pause in force across deployments. Wait for in-flight work and earlier unmarked actions to drain. Action credentials have a 60 second ceiling. Include five seconds of skew and actual product latency. Review or revoke any existing limited keys before promising the stronger behavior.
2. Apply the eight product migrations in [the ledger](#migration-ledger) plus any independent application stores. Run `pnpm mcp:schema:test`, `pnpm mcp:schema:local` and the read-only release schema comparison for the intended target. Require fresh evidence for each primary. Test the writer, clock, unique insert, retention, service privileges and failover durability on disposable instances. Use `verifyMcpReadRedemptions`. Review [the contract](../specs/mcp-product-guide.md#single-use-reads) with every owner.
3. Deploy the product builds first. Confirm the underlying credential verifier rejects malformed marked requests before using a ticket. Check that normal user and agent reads continue to work and leave the ticket store alone. Change all gateway replicas next, then all Accounts replicas. New Accounts rejects a gateway key subject missing the meter marker for an active grant limit. Redeem the original key again through the upgraded gateway. Never use a less restricted key as a fallback.
4. Allow only synthetic identities until rollout evidence is complete. Check one grant, exhaustion, a prepared group and a lost reply. Confirm the issuer debit and product admission counts with no argument or token logging. Verify the active issuer, gateway and product build identifiers. Reopen affected selections with their original reviewer. Do not describe an unmigrated route as enforcing handler limits.

**Failure and restoration.** For a failed primary, unknown commit, significant time shift or restored backup, keep the affected routes and keys paused and block inbound product credentials. Preserve committed tickets. Reconcile the issuer ledger and never refund on a timeout. If the primary lost acknowledged writes, isolate that deployment until time is trustworthy and every formerly signed action has expired. Verify synchronized clocks and a clean stop of any old writers before admitting new work. Revoke affected keys if issuer accounting could also have regressed. Roll back to builds that preserve this enforcement or leave access paused.

**Capacity.** One unique write per qualifying read plus cleanup of at most eight expired records per success on D1. For sustained `r` grants/s with no backlog and stable clocks, approximately `(600 + 60) × r` keys can remain inside the retention window, with room needed for bursts, outstanding cleanup, indexes and engine overhead. Forecast from observed rates per database. Expiry alone cannot clean an idle table. Use a reviewed primary-only cleanup limited to rows at least ten minutes past expiry if residual retention matters. Configure alerting for primary availability, ticket refusals, clock drift and expired-row age. Collect aggregate counts without identities, token identifiers, ticket fingerprints, operation arguments or business results.

## Reviewed changes

1. Inventory products that enforce the [conditional action contract](../specs/mcp-product-guide.md#conditional-actions). Verify both durable command stores, retention, provider deduplication, receipt handling, ACLs, policy and approval bindings. Keep unevaluated adapters disabled.
2. Roll out strict product readers and independent inspection ports first. Confirm that an unknown condition, a removed condition, a changed schema and a cancelled request cannot start a command. Install Accounts support for the signed definition and `onlyChange`. Verify the exact selection bits for an action with and without its inverse. Do not enable a fallback to a wider list.
3. Deploy the gateway only after the actors in steps 1 and 2 are ready. Verify permissions for an isolated canary workspace. Run the [finite tests](../testing/mcp-evidence.md#reviewed-change-admission) and use a test-owned product, disposable records and no real provider callbacks. Confirm the [public protocol](../specs/mcp-gateway.md#review-one-change) on core and expanded addresses. Check one denied change, an expired preview, a changed input after approval, a duplicate delivery and recovery with the same key.
4. Distribute the reviewed client packages and skills. Permit `admetos_describe` and `admetos_change` only to hosts that preserve the complete condition and response. Keep explicit consent and host confirmation enabled. Restrict compatibility entry points separately. Copying a comparison value cannot constitute approval. Treat inline previews as sensitive request bodies. Disable body logging and retain only approved audit records.
5. On uncertainty, pause action access. Reconcile submitted keys at both stores and the provider before any new work. Drain outstanding reviewed approvals under a compatible build or let them expire. Never turn a held action into a direct call or manually reopen a reservation. Withdraw the client path before the gateway, issuer or products on rollback. A retained older gateway must decline unfamiliar reviewed handles. Verify this with a real mixed-release canary before production.

## Private approval checks

Use [ADR 0186](../adr/0186-mcp-approval-checks.md) and the [private host example](../../packages/sdk/README.md#resume-a-private-hold). The feature is optional per private change. It adds no table, secret, background job or endpoint.

1. Verify that the [approval service](#independent-approval-rollout) handles the requested minima and returns a complete consistent history. Every gateway must share the waitpoint and operation namespaces. Prevent access to the private control records. Set monitors for clock drift before enabling the one-minute window.
2. Upgrade the gateway fleet before enabling the SDK option. Require the extra modes and private fields on both surfaces. Refuse a host that cannot retain the original local objects securely. Verify the host logs no raw MCP payload, comparison, voter list, authorization header or proposal.
3. In a disposable workspace, test pending, approved, refusal, changed votes and expired checks. Race both hosts. Check exactly one product effect, one execution report in the successful fixture and no product output on subsequent status checks. Interrupt once after dispatch and verify that the client stops. Reconcile using the original key and product history. The automated [Worker check](../testing/mcp-evidence.md#private-approval-replies) uses an authenticated local approval service substitute.
4. Treat `unconfirmed` as missing evidence. For a lost host or sign-out, authorize status only. A bare execution cannot recover the result. For a possibly leaked private comparison, pause the affected connection, revoke compromised credentials, review the original approval, check the issuance and product audit, and reconcile before restoring access. Retain evidence subject to your organization's minimization policy.
5. To roll back, stop creating protected holds first. Keep upgraded replicas available for status and authorized completion or let outstanding holds expire. A gateway without this feature cannot follow a protected hold. Do not rewrite a waitpoint or submit under a new key to get around the check.
