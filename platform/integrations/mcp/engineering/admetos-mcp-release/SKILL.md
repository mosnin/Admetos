---
name: admetos-mcp-release
description: Verify an Admetos MCP release, plan migrations and staged rollout, or coordinate safe containment and recovery for a product or gateway.
---

# Verify and roll out Admetos MCP

Use a clean, trusted checkout at the release revision. Start in `platform` with `docs/runbooks/mcp.md` and the target's change process. Keep secrets and business payloads out of reports. Obtain separate authorization for live changes.

## Verify a candidate

1. Record the source revision, lockfile, runtime, base URL, issuer, stage and product owners. Review authority changes, manifest IDs, destinations, agent scopes, permissions and bindings. For upgrades, pass the prior release ID from change control to `--upgrade-mcp`. Reproduce additions and upgrades with `--check` and an independently approved `--expect` ID. Require `reproduced: true` and a conditional update against the checked base.
2. Check version 2 `apps/mcp/definitions.json` against every active destination and transport. Require `MCP_ROUTES` to select the reviewed table or a subset. Verify private service identities, public egress controls, wire changes and provider input exceptions. Never trust a digest learned from an unexpected reply.
3. Use the frozen lockfile. Follow `docs/testing/mcp.md` for typechecks, workspace tests, MCP conformance, client packages, operation stores, Worker races, TLC and package tests. Regenerate schemas and inventory, review the complete diff and record failures and skips. For reproduction use `pnpm mcp:workerd --expect-sbom <approved-id> --sbom <new-file>`. Keep the inventory digest, package checks and build identity in the protected record.
4. Check every role against the inventory. Reproduce optional guides using `--guide-mcp` with `--check` and `--expect` or **Verify an existing copy** with the original workflow. Compare each file and `guide.reviewId` to the signed discovery candidate. Review changes before `pnpm mcp:guides`. Check `http/guides.json`. For local skills review `pnpm mcp:skills --set agents --exact --plan` and use the approved ID with `--expect` for install and recheck. Never activate product-supplied instructions.
5. For private guides follow **Private product guides** in the client instructions. Check app IDs, recipients, workflow, fingerprints and destination. Reproduce the set and use `--guides` and `--expect-guides` on the build and ZIP verifier. Keep these out of the remote index and withdraw copies on revocation.
   For a full service stage, use **Select guides from a checked deployment**. Reproduce the combined proposal with `--guide-targets`, compare every release and pinned guide, then independently reproduce the catalog and the authorized selection. Keep both inventories private.
6. Build first in a new folder with a non-routable fixture. Check manifests and checksums. Run `python3 -B integrations/mcp/verify.py` from a separate trusted checkout with the approved issuer, base, workspace, surface, host, tools and repeated `--product` choices. Reject mismatches before opening. Test the actual URL and issuer on the reviewed private stage. Avoid bundled secrets and broad auto-approvals.
7. Measure cold and warm discovery, direct calls, timeouts and dependency counts on comparable workloads. Record unresolved external tests. Local timings cannot predict regional p99.

## Reproduce the deployment

Follow `docs/runbooks/mcp-targets.md`. Run `pnpm mcp:target:test` and, with a verified offline store, `pnpm mcp:target:rehearse --store "$(pnpm store path)"`. Choose the appropriate owner procedure too.

- **Generated record services** use `docs/runbooks/mcp-record-targets.md`. Prepare suspended additions with `--prepare-records`. Verify proposal pins, the combined ID, each D1 identity, record ACLs, issuer, bindings and owners. Run `pnpm mcp:target:records:test` and `pnpm mcp:target:rehearse:records --store "$(pnpm store path)"`. Include the suspended inventory and evidence for each active owner.
- **Independent private Workers** use `docs/runbooks/mcp-owner-targets.md` and `docs/runbooks/mcp-service-package.md`. Never import owner code or settings into the build. Issue `--request-owner` per suspended app with the verified publisher class. Compare `--package-mcp-worker` with the independent intake ID, signed evidence and real service. Verify consumers, storage, access checks, redemption and recovery. Reproduce artifact and composition pins for `--prepare-owners`. Keep the same immutable `--owner-input` through verification and build. Run `pnpm mcp:target:owners:test` and `pnpm mcp:target:rehearse:owners --store "$(pnpm store path)"`. Check suspended routes, both inventories and provider versions.

Use `mcp:target --plan` on a private file of public configuration. Have a second reviewer reproduce the ID. Render to a new directory with `--render` and that ID. Run `--check`, then `mcp:target:compare` for stage isolation and rollout changes. Stop for shared resources, moved state, ownership or migration changes, unexplained links and stale IDs. Check `mcp:target:build` with an independent `--expect-sbom`. Verify protected settings, routes, bindings, assets and startup separately.

When signed reviews are required, follow `docs/runbooks/mcp-release-evidence.md`. Run `--check-mcp-evidence` against the trusted plan, head and prior anchor, then repeat at application time. Stop for missing, stale, withdrawn or conflicting evidence. Escalate holds and clock uncertainty. Never create a reviewer, sign approval, use a signing key or take a pin from the submitted journal. A match cannot establish deployment authority.

## Coordinate a rollout

- Check backup and restore, migration order, product command retention, issuer keys and client registration, policy and audit health, browser origins, graph access, durable bindings, network controls and on-call ownership. Leave the enterprise profile enabled.
- Follow **Verify the policy service** in `docs/runbooks/mcp.md`. Run `pnpm mcp:verify:policy-service` locally and require the service owners to run `verifyMcpPolicyService` in isolation on their actual revisions. Keep fixture voting and clock controls out of deployed code. Check a new decision trace per request, correct argument bindings and approvals that retain every eligible veto. Compare the recorded floor, live ballots and the actual Govern and Operate versions. For a mandate require zero cache lifetime and check actual consumption and `mandate.applied` before accepting a lifted rule. Reconcile uncertain spending. Stop on `mcp.policy_mismatch`. Never substitute a local allow, restore a hold by changing data or disclose a receipt in analytics.
- Rehearse all migrations with `pnpm mcp:schema:local`. For an authorized release, follow **Database comparison** in `docs/runbooks/mcp.md`. Verify each actual target independently before collecting its read-only metadata result. Never use a remote file import for this query. Check all eleven results against one fresh version 3 schema plan, then check any other product stores with their owners. Stop on differences. Do not alter the ledger or delete schema objects to clear a check.
- Keep routes closed during an incompatible upgrade. After schema and dependency preparation, follow **Signed product list selection** in the runbook. Deploy Accounts before enabling strict product adapters. Confirm both individual and grouped exchanges issue a signed name selection and allow old list grants to expire. Verify current Accounts, products and the gateway together. During mixed versions, select individual **bound** discovery grants with `MCP_BATCH_DISCOVERY=off`. Enable grouped discovery after both sides pass.
- For `MCP_BATCH_DISCOVERY=private-reads`, follow **Rolling out private read resolution** in `docs/runbooks/mcp.md`. Check staging workload bytes, tail latency and audit counts against `on`. Require a private issuer and reviewed product services. A failed resolution ends that attempt. Revert the mode for future requests only.
- Keep `MCP_GROUP_GRANTS=separate` during mixed upgrades. For `private-reads` follow **Rolling out private grouped read grants** in `docs/runbooks/mcp.md`. Verify an independent ticket, receipt and product check per action. Exercise two contenders, a lost response, a revoked slot and mixed routes. Confirm committed debits survive loss and no action or exchange is retried. Compare tails and cost by actor and width before further rollout.
- For a desktop OAuth release, run `pnpm mcp:stdio` with the reviewed base, issuer and a new output directory. Inspect the help text, verify dependency notices and checksums independently and run the bundled host tests. Obtain approval before any real registration. Check that a version probe opens no browser, refusal sends no tool call and shutdown revokes any refresh credential. Treat each target host and operating system as a separate compatibility check.
- Verify the private `McpIssuer` entrypoint is bound exclusively to the gateway. Check both provider and resource ES256 support, time synchronization, Durable Object migration v6, stable `MCP_PROOFS` shards and the admission deadline. Require DPoP on a pilot workspace. Confirm one admission per proof across replicas, denial of a bound token as Bearer, successful refresh with the same key and fail-closed behavior during a store outage. Never record credentials or proofs. Check each host for real support.

### Test each ticket and consent mode

Use synthetic data on an isolated workspace. Confirm Accounts 0042 on every instance. Pause public MCP during mixed issuer upgrades. Follow the corresponding sections of `docs/runbooks/mcp.md`.

| Run with `pnpm` | Verify before expansion |
| --- | --- |
| `mcp:verify:read-budget` | Fresh v3 decisions on each replica. Check disclosure after personal access ends. Compare issuer cost on public and private routes with static and dynamic definitions. |
| `mcp:verify:services` and `mcp:verify:deployments` | Reproduce each independent service pin and the whole proposal on the same base. Check every emitted selection separately. Require cross-selection denials, an unspent key at withdrawal and the exact product ledger counts. |
| `mcp:verify:ticket-plan` and `mcp:verify:bursts` | Check one v4 snapshot across seven to twelve names. Never add capped counters. Measure issuer signatures and tail times under concurrent use. |
| `mcp:verify:ticket-groups` | Required groups stay together. Separate mode returns `groupUnavailable` and cannot debit a member alone. |
| `mcp:verify:disconnect` | UI and provider withdrawal agree across regions. Only one audit. Sibling grants survive. A static listing can outlive access, so test a live search and a controlled call. |
| `mcp:verify:personal-tickets` | Test both old and new keys and consents. Check dormant changes even while access is off. Inspect unsampled credentials separately. |
| `mcp:verify:oauth-tickets` | Check the task audit and both SDKs before enabling consent. |
| `mcp:verify:key-slots` and `mcp:verify:read-grants` | Replicas share the same allowance. Committed tickets survive response loss. Failed audits cannot issue or spend a ticket. |

### Exercise permission boundaries

- Check the fixed read view and triggers. Preview one read and deny a sibling under the same scope. Verify revocation against the old token. Resolve an unclaimed key before reissuing. Concurrent trades each need an audit and the latest use time.
- Verify a new personal key starts disabled and gains only the saved selection. Test reviewed registrations, a same-name registration, edited callbacks and separate blocks for keys, agents and specialists. Verify registration fingerprints and actual callbacks independently.
- Check consent triggers, cleanup and credential lifetimes against the pinned provider. Test one scope, withdrawal, reconnection on the same client, and use of old access, pending codes and retired refresh credentials. Withdrawn rights must stay withdrawn for old credentials. Compare both private receipts and audit entries to an independent digest.
- Require individual selections before consent. Test live team limits on every issuer. Check inherited counts in **Current connection settings**, including specialists and truncated groups. Set a short UTC end. Exercise graph, discovery, actions, explicit denials and refresh at the earliest expiry. Cover multiple apps and every installed host family.
- Complete approval, duplicate delivery, status-only polling, controlled execution, reconciliation and rollback drills before expanding.

### Review the pilot

- When owners approve a fixed independent trial, use `node integrations/mcp/health/cli.mjs --plan targets.json` before collection. Confirm count, allowance, population, risk and fingerprint with the change record. Check the same targets with `--expect-budget <approved-id>`. Stop on a changed count, missing observations, broken assumptions or a required rerun. Never extend a trial to pass. For ordinary correlated traffic report observed rates only.
- Reconcile the canary export against independent edge and audit counts. From an authorized machine run `node integrations/mcp/health/cli.mjs --input canary.ndjson --budget targets.json` with owner-approved targets from `docs/runbooks/mcp-health.md`. Check the exit code, sample size and missing coverage. Stop expansion on missed targets or incomplete evidence. Keep raw logs and trace identifiers in the protected environment.
- Report exactly which steps were local, staged or live, the metrics observed, remaining gates, decision owner and evidence locations.

## Contain an incident

Stop affected access in Accounts or remove the relevant route using the approved procedure. Verify directory, call and held-action denial. If a credential was exposed, follow the issuer's revocation process. Capture trace ids, operation status and journal references without sensitive payloads. Check in-flight operations with the product and provider. Do not delete a submitted reservation, replay a held call, issue a replacement key for an uncertain action or disable a live control to restore availability. Compare both records through `admetos_describe` with `checkProduct: true` when authorized. A conflict requires investigation. Keep durable state and a consistent operation identity revision during rollback. Escalate unresolved effects to the product owner.
