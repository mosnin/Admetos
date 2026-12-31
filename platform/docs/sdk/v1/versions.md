# Compatibility and history

[Architecture](README.md) · [Protocol](protocol.md) · [Evidence](verification.md) · [Research](research.md)

**Architecture 1.25 · SDK 0.10.0-rc.1 preview · 28 December 2026**

Status is proposed for internal development and pilot review. No package release, listing or change in production authority is implied. The three packages move together. The wire and storage rules have their own lifetimes.

## Applying the primary design to live-v6

The launch review starts from `4f5607e36116`. Retain its two Poggle scopes, workspace audit type and Accounts migration 0018. The architecture history and release measurements below refer to the primary development source. Use the dedicated release candidate for this checkout and keep it separate from the primary preview. Rebuild the three packages and schemas together from this checkout.

On 27 December 2026 the local catalog replay was aligned with the four products available here. Importing the primary line’s Candor test source prevented the test suite from loading. The launch exporter and installed CLI now compare ten observations from this branch. The [historical study](verification.md) retains all eleven primary observations. This amendment changes the local test input set and guide only. No public contract, placement rule, feature or migration changed.

## What has a version

| Surface | Current identity | Compatibility obligation |
|---|---|---|
| This decision record | `docs/sdk/v1/`, revision 1.25 | Keep the context, rejected choices, measurements, open questions and dated amendments with the design. Preserve v1 when starting v2. |
| [Project generator](project.md) | `projectVersion: 1` for local CLI results | Preserve file digest order, no-overwrite behavior, exit codes and plan comparison. Changes to generated code require new review. |
| Python caller | `admetos-agent` 0.10.0rc1, profile 1 | Compare the [Python API](python-api.json), credential checks, selected tools, generated types and [journal handoff](evidence/python.json). Live deployments pin the whole private app contract. |
| JavaScript packages | `@admetos/contracts`, `@admetos/sdk`, `@admetos/conformance` 0.10.0-rc.1 | Pin the same release and run a packed consumer. Review the [entry points and declarations](api.json), CLI, defaults and observable behavior. |
| Platform protocols | Manifest v1, Accounts, shared model, negotiated MCP versions, application events | Their owning specifications govern compatibility. The SDK cannot upgrade an issuer, change policy or add permission by itself. |
| [Rollout review](assurance.md) | `assuranceVersion: 1` on `@admetos/conformance/assurance`, `routeReviewVersion: 1` on `/review` | Keep the rule universe, extra requirements, applicability, registry notice evidence, exact ordered routes, bindings and baseline digests with the decision. A pass is local evidence. |
| [Catalog review](adoption.md) | `catalogReviewVersion: 1` in `@admetos/conformance/review` | Preserve coverage, source ordering, separate request and result directions, and the meaning of unresolved observations. No authority or upgrade decision comes from this report. |
| [Service measurements](metrics.md) | `@admetos/sdk/metrics` in preview 0.10.0-rc.1 · OTLP JSON | Keep names, units, upper bounds, role semantics, labels and cumulative temporality stable. A new meter starts a new writer. Private prefix observations have no wire consumer. |
| [Product metering](meter.md) | Private `MeterPlan` format 1, `meterVersion: 1`, three schemas | Keep the service, installation revision, workspace, app, agent, exact action, representation and key together. Preserve the separation between observation and submission. Read unresolved plans before retiring a format. |
| [Product files](attachments.md) | Private `AttachmentReservation` format 1 with the current Drive HTTP API | Preserve the original grant, source, organization, app, canonical base URL and ticket. A ticket is a secret. Reconcile old lifetimes before removing a reader. |
| [Browser sessions](web.md) | `webVersion: 1`, `adm_web1_`, `adm_form1_` | Preserve exact issuer, client, subject and Accounts session routing, current grant checks, end marker retention, handle digest and separate registered origins across upgrades. |
| [Prepared webhook](registration.md) | `webhookVersion: 1`, Accounts migration 0021 and Events migration 0020 | Keep the exact destination, filter, id, generation, one-time key, expiry and body signature rules. Preserve older subscriptions and permit staged delivery only after upgrading all workers. |
| [Pull worker](consumers.md) | `consumerVersion: 1`, Events migrations 0016 and 0017 | Preserve the complete binding, original lease handle, reviewed grant and durable inbox. Identity, position and local reduction have separate lifetimes. |
| [Approval observation](approvals.md) | `observationVersion: 1` on `/status` and `com.admetos/approval-status: 1` on explicit MCP status replies | Only the gateway issues these fields. A missing route or unknown response never authorizes an action. |
| [Held edits](approvals.md) | `holdVersion: 1`, `admetos.record.hold.v1`, caller `attemptVersion` 1 or 2 | Never substitute retained tool output for a decision, weaken an expiry or reset an uncertain claim. |
| [Product records](portability.md) | `archiveVersion: 1`, private `importVersion: 1` | Keep full subject order, Unicode and number spelling, final LF, deletions, both digests, private grant evidence and separate authorization. |
| [Record views](shared.md) | `viewVersion: 1` and `record-view.v1.schema.json` | Require a matching event envelope, owner, subject, event id, permanent revision and complete link set. Keep the adoption position through reinstall, backup, split and delete. |
| Workspace Graph | Existing core tools, optional `view=brief` and `view=related` on the Events read endpoints | Accept regular responses throughout rollout. Require agreement on root aliases, visible identity, source labels, cursor direction and wire budgets. |
| [Workspace discovery](discovery.md) | `catalogVersion: 1`, `com.admetos/catalog` | Preserve strict request echo, one-page membership and digest inputs. Keep the original MCP discovery tools usable without this extension. |
| Web policy publication | Accounts migrations 0019 and 0020, `accounts.web-registration.v1` | A comparison refers to one registration revision. The operator completion and policy activation events have different meanings. Changing the audience snapshot or queue encoding needs a reader migration. |
| Application review | `contractVersion: 1` and `reviewVersion: 1` | Keep private build snapshots and comparison results distinct. Preserve policy interpretation, schema directions and status codes. Fail on incompatible inputs. |
| Placement | `geometryVersion: 1` | Keep framing, accepted identity spelling, exact arithmetic, bit order, home name and full keys stable. A placement change requires a new version and an ownership migration. |
| Load groups | `CellLayout.revision` and `LayoutEntry.entryVersion: 1` | Compare with the current head per app and domain. A reversal advances the revision. Reuse a layout shape only under a new decision. |
| Workload evidence | `windowVersion` and `reportVersion` both 1 | Bind the complete normalized layout and interval. Require an ordered prefix cover, control totals, fixed metric order and independent peaks on the same cut. |
| Fleet admission | `fleetVersion: 1` and `admetos.fleet.window.v1` | Bind a complete, reviewed window to one app, domain, inventory and budget. Count every simultaneous gate and confirm the intermediate state before a second stage. |
| Physical writers | `ownerVersion` and `splitVersion` 1 or 2 under `geometryVersion: 1` | Bind app, tree, writer, prefix and interval. Keep every retired parent. Use mixed readers before introducing an interval. |
| [Independent writer transfer](transfer.md) | `transferVersion: 1` with a v1 prefix or v2 interval decision | Bind new slots, the exact stop and both sealed images. Retain the decision with its stop. Refuse activation without the original source. |
| [Returning to fewer writers](contraction.md) | `joinVersion: 1` under the current owner bindings | Verify actual siblings and identical shared state. Preserve two witnesses and a fresh identity. A complete return to one root starts a fresh tree. |
| [Ordered ranges](ranges.md) | `rangeVersion: 1`, private route stamp 2 for exact routing | Preserve half-open intervals, UTF-16 order and inclusive lower bounds. Keep the home-only route stamp at 1. Admission revisions cannot move data. |
| Planning inputs | `RangeSample` in preview 0.10.0-rc.1 | Use one closed source, a unique snapshot identity and a recorded pricing rule. A run index and a page index provide the same decisions. Derived numeric buffers are local to a process. |
| Access | `snapshotVersion`, `queryVersion`, `decisionVersion` all 1 | Reject incompatible shapes. Match the installed lifetime, revision, source and freshness. Membership and token issuance have separate ordering. |
| [Private directory transport](directory.md) | `batchVersion: 1` | Keep one workspace, application, layout revision and cell per request. Preserve one decision or refusal in order for each question. Neither delivery nor grouping renews a grant. |
| A committed record | `receiptVersion: 1` and the record's increasing `version` | Preserve operation scope, canonical input and receipt interpretation across upgrades and tombstones for the supported retention period. |
| Prepared operation keys | `adm.r1.` and `admetos.record.position.v1` | Enforce the lifetime and predecessor binding on every writer regardless of receipt retention. Carry eligibility schedules with the record and old tombstones across migrations. |
| Owner scheduling | `AlarmPort` in preview 0.10.0-rc.1 | One actor, one timer writer and retry ownership through handler return. Quiesce both producer and scheduler before changing the binding. Reconcile imported queues before reopening access. |
| Model offers | `openModelTurn` in preview 0.10.0-rc.1 | Provider-facing fields are selected by the host per tool. A step is single use and expires with the turn. Keep existing app and gateway contracts unchanged. |
| [Grouped product reads](reads.md) | `@admetos/sdk/reads` in preview 0.10.0-rc.1 | Optional owner queue. No durable state or wire change. Preserve common-view eligibility, current per-caller checks and the exact transaction boundary. |
| [Bound agent reads](residents.md) | `AgentReadBinding` in `@admetos/sdk/agent` preview 0.10.0-rc.1 | Preserve host key propagation, exact review and refusal before projection. Key transport is independent of product replay behavior. |
| Private resident turns | `ledgerVersion: 1` in `@admetos/residents` | Keep turn claims, outstanding effect and local settlement on one owner. A missing version denotes an earlier turn. Drain writers before a change. |
| Capacity history | `reviewLayoutHistory` on geometry v1, preview 0.10.0-rc.1 | A private calculation over trusted requirements. Record input versions, price units, range, controls and outputs together. The final shape has no revision or power to change a layout. |
| Tool error details | `com.admetos/tool-error` v1 in descriptor and result metadata | Strict success schemas stay unchanged. Readers accept the earlier structured error as well. A descriptor marker is required for the gateway to project pending and uncertain results. |
| Local agent | `@admetos/conformance/stdio` in preview 0.10.0-rc.1 | A single-process test adapter. Use a matching kit. Session state has no migration path. |
| [MCP 2026-07-28](mcp.md) | `@admetos/sdk/mcp` and `@admetos/contracts/mcp-wire` | Keep the three handshake revisions by default. Opt in separately by client and endpoint. Migrate pinned callers between operations before reverting a server. |
| Stored rows | SDK private versioned keys and product data schemas | Only one current writer. Product owners control migration, backup, retention, compatible readers and restoration. A package reinstall cannot migrate stored rows. |
| Fixtures and results | [Interop cases](interop.json), [evidence](evidence/summary.json) and [test protocol](experiments.md) | Preserve negative examples, original workloads and raw observations. Record an amended experiment before changing its success conditions. |

Independent versions prevent an application deploy from quietly changing the address of a receipt or treating a stale grant as current.

## From architecture 1.24 to 1.25

The prior primary snapshot is `a1f23cb`. Keep its [observations](verification.md) labeled with their original builds. Version 1.25 adds a 57th import, `@admetos/conformance/assurance`. All 43 existing schema artifacts and wire identities retain their versions. The 44th schema, [qualified-call.v1](../../../schemas/qualified-call.v1.schema.json), describes protected product requests inside `admetos_call`. The 45th schema, [approval-observation.v1](../../../schemas/approval-observation.v1.schema.json), specifies a read that cannot contain product results. Manifest URL validation is stricter. Record schemas now enforce the same 40-character app limit as placement and the Python SDK. Check copied record parsers and any stored identifiers that fail the current grammar. Valid record names keep the same addresses, ordering, receipt keys and ownership. Adoption still needs a [security and migration review](assurance.md).

1. Rebuild all three packages and the Python host together. Compare the public inventories. Use a new environment for the optional Python dependencies. Treat each launch candidate as a separate build.
2. Validate both the schema and the runtime manifest. `parseManifestDocument` and `readManifest` throw on malformed, duplicate, deep or oversized JSON. `checkManifest` handles a decoded value. `fetchManifestAt` accepts a trusted document location. Use a DNS-pinned transport for untrusted destinations. For private fetches, `assertResponse` rejects late, redirected and misdirected responses. Callers still check the status and read a bounded body.
3. Use explicit nonempty scope requests, independent typed dispatch checks, bounded calls and a current key source. A gateway host may inspect the required scopes in the optional second argument to its token provider. Remove dependence on response extensions or raw error descriptions.
4. Use `--compare-routes` against independently approved registration manifests. Run `reviewCatalogViews` for different caller inventories and `runAssurance` over one complete adapter fixture. A missing adapter can make a green subset test insufficient. Preserve product-specific checks alongside the shared rules.
5. Test [signed webhook delivery](webhooks.md#verify-one-delivery) through the real HTTP stack. The sender format stays the same. Receivers require an unambiguous field, valid Unicode, a nonblank key and a whole-second window no wider than five minutes. Check byte limits before parsing. A receiver that previously supplied a wider window will refuse deliveries until reconfigured.

Apply the [server upgrade procedure](assurance.md) before enabling 0.10.0 clients. Accounts provides two version 1 equality preconditions for MCP sessions. Existing users of `exchangeToken` can omit the new `catalogBinding` field. The new gateway requires it for product exchanges. A missing status endpoint, an unbound prior waitpoint or a stale membership can prevent an operation. Use `requestServiceJson` for a single [authenticated service request](protocol.md) to a host-configured address.

For explicit [qualified calls](discovery.md), update the gateway before the host. The optional qualified call extension has version 1. It is independent of catalog version 1. The prior preview could report an indeterminate result for a correctly held call through `admetos_call`. Before retrying any historical request, reconcile it with the approval owner and the product. Check control propagation across the gateway fleet. Direct calls and bounded agent turns use their existing routes.

Compare a trusted, built predecessor and the newly installed consumer with `bash scripts/sdk-compat.sh "$older/platform" "$KIT/field-notes" > comparison.json`. The strict checker quantifies constrained generic types and uses two copies of the predecessor to identify private type identity differences. A changed literal is still a type change. For upgrades from 0.9.0, `SDK_VERSION` on `@admetos/sdk/app` changes its literal string type. Code expecting exactly `"0.9.0"` must be updated. Use a `string` when recording arbitrary package versions and keep protocol checks separate. A nonzero exit always requires inspection. Verify both declaration and runtime strings against the package version and investigate every other entry independently.

The comparison report (`experiment: 2`) preserves all declaration results when behavior changes. Any entry in `behaviorChanges` or `failures` exits with status 1. Indices start at zero within the named fixture group. For `record` use `samples` in [the vocabulary](record-vocabulary.json), for `manifest` use [the contract examples](interop.json) filtered to `admetos.app.schema.json` in order. Check whether the newer host refuses an app name longer than 40 characters or a template which drops its identifier. Keep the approval decision separate from the strict comparison. A successful comparison covers the listed examples and public exports only.

The `delivery` group uses one synthetic key, Unicode body and fixed clock. Index 0 compares sender output with an independent HMAC calculation. Indices 1 through 5 check a fresh message, both time boundaries, a stale message and different text. Indices 6 through 11 cover a repeated field, an extra parameter, a padded timestamp, a window over 300 seconds, an invalid clock and an extra suffix. The 0.9.0 receiver accepted those last six inputs. The current receiver refuses them. Keep those changes visible in the comparison report.

## From architecture 1.23 to 1.24

The 1.23 checkpoint is `db82ffe`. The preview still has 56 public imports and 43 schemas. The [quota decision](protocol.md) keeps the same TypeScript signatures. The [inventory](api.json) adds the private declaration for the deadline index. The behavior of `TokenBuckets`, the memory adapter and the Durable Object changes at capacity and at fractional refill times.

1. Check every counter configuration. Use a positive safe integer capacity at least as large as the widest batch. Supply one to eight limits. Repeated identical names and settings count once. A name with conflicting settings in one decision is invalid. Clocks use milliseconds rounded down. Use nondecreasing time within an instance.
2. Compare [active keys and storage](verification.md). Earlier versions could exceed capacity and reset a busy key. The new implementation can refuse fresh keys until enough other keys refill. A storage wait names the first absent or refilled input key. Retain the existing retry and outage handling. Keep memory for the index. Avoid frequent policy changes. Replacing a rate conservatively rounds an existing fractional obligation up by less than one unit of the new rate's millisecond subdivision.
3. Roll one authority at a time. Never send one workspace's decisions to two full tables. Account for a fresh burst on restart in either direction. Quiesce or gate work through the longest outstanding window before replacement where double admission would matter. The older implementation has both earlier failure modes. Keep the bounded version or stop the affected traffic if a reversal would expose those conditions again. There is no durable table format to migrate.

## From architecture 1.22 to 1.23

The 1.22 checkpoint is `3964597`. [Product metering](meter.md) brings the three preview packages to 56 paths and 43 schemas. The new imports are `@admetos/contracts/meter` and `@admetos/sdk/meter`. The private resident wallet has its own opt-in import in the monorepo. Existing usage and hold routes, database schema and placement are unchanged.

1. Deploy both Billing routes together. Verify inspection on a synthetic key under a permitted installation. A missing endpoint can return 404. Never test this with a debit. Keep old jobs under their existing reader. Never submit a new plan to guess whether old work completed.
2. Have the backend authorize the exact product operation and price. Save the plan before submission. Bind a resident wallet to one verified agent and one workspace. Deploy readers of all three durable phases before enabling paid work. Require an owner for unresolved provider calls, captures and unused funds.
3. To reverse, stop accepting paid work and new reservations. Drain or reconcile each turn, private journal and live reservation under its original scope. Preserve the inspection path until every uncertain write is settled. Keep abandoned and expired holds in the review even if their funds have returned. Reverting a service cannot undo a charge or a provider call.

## From architecture 1.21 to 1.22

The 1.21 checkpoint is `4712ab8`. That build exposed 54 paths. [Product attachments](attachments.md) use the existing Drive service and an additional Accounts link. The application wire protocol, gateway, record placement and 40 application schemas are unchanged.

1. Deploy the reviewed Accounts changes as one unit. Test a separate Drive sign-in. An existing product must redeclare or retain `drive:app`, register its confidential client again to provision the link and obtain a current grant. Adding a declaration alone does not extend an existing installation.
2. Keep the file client, private source and reservations inside the backend. Test the product's current permission for every request. Isolate a workflow by installation id, revision, exact target and product operation. Match the final Drive version before committing a product binding. Retain a reader for the exact saved format during upgrades.
3. Before reversing, refuse new reservations. Drain, cancel or reconcile each original upload. Track uncertain openings and issued tickets through expiry. Disable the client link and withdraw the product grant as needed. Old product code cannot resume a format 1 reservation. No downgrade can recall delivered file bytes, revoke a ticket by itself or move existing files to another installation.

## From architecture 1.20 to 1.21

The 1.20 checkpoint is `5e8ec02`. This revision adds the optional [grouped read handler](reads.md). That build exposed 53 paths. Existing calls keep their wire format, layout, storage version and labels. The server owns the queue. It never changes which principal a request represents.

1. Keep the direct handler for personalized, conditional or effectful operations. Measure overlap by exact job and compare occupied gate positions with and without waiting.
2. To adopt, review the server changes in the generated [read project](first-read.md) or register `group.read` on its own tool. Use one installed copy of the SDK. Recheck the changed project plan. No registration update follows from this implementation choice alone.
3. Exercise ordinary and bound agent reads. Keep the host's operation key on its own decision. Check removal and expiry during the wait, a late arrival after an edit and a transaction failure beside a denied caller.
4. To reverse, drain or close the affected queue and switch the handler back. No data or pending receipt migration is needed. A caller learning no answer still needs its own fresh authorization.

## From architecture 1.19 to 1.20

The 1.19 checkpoint is `0ce4fc3`. Revision 1.20 adds [independent writer transfer](transfer.md), two imports and five private message schemas to the same unpublished 0.9.0 preview. There is no Accounts or Events migration for this feature. The home function and existing split formats remain unchanged.

1. Upgrade the storage administrator, backups, inspection, receivers, history and joining code together. Before the first transfer check that every live product path uses the guarded writer. Never use a file copy as a second authority. Keep a current independent inventory for recovery.
2. Pre-copy only to fresh approved destinations. Require a restartable private channel and explicit agreement on message limits. During development the first implementation understood only 32-row windows and whole-window comparisons. For that comparison use `rowsPerPage: 32` with `strategy: "compare"`. Upgrade both ends together before larger messages or row references. Reject unsupported messages.
3. Before commitment, roll back by canceling the exact stopped attempt, inspecting the source, retiring inert files and reconciling access and queues. After retirement preserve the second private row with the permanent decision. Earlier join code expects a single row. Keep the newer reader and move forward. A later return still needs [a local join](contraction.md) or a separately reviewed transfer of ownership.

## From architecture 1.18 to 1.19

The 1.18 checkpoint is `4aa6111`. Revision 1.19 adds [prepared webhook registration](registration.md), a new import, four message schemas and an offline demo to the same unpublished 0.9.0 preview. The existing immediate route remains available. Neither the old registration nor an existing signing key automatically acquires an installation reference. Do a separate reviewed setup and keep a shared logical consumer during overlap.

1. Follow the [ordered rollout](operations.md). Expand both databases first. Upgrade readers of tokens, grants, removal events, deliveries and private lifecycle snapshots. Keep the original generation counter when restoring from backup. Never reassign a former lifetime to an unrelated installation.
2. `org.installation` on machine credentials for receive access, `installation` on receive grants, `generation` on removal notices and `accountsGeneration` on private installations are optional for older data. New stamped delivery requires matching authority. Closed-schema readers and old workers must be replaced before enabling the relevant writer. First use of the optional generation rotates local access. Reconcile all dependent state.
3. The optional `admetos-subscription` header accompanies signed delivery for standard subscription ids. Keep verifying the same body. Never rely on this header for authentication. Measure directory capacity because each stamped physical send asks again. Preserve the inactive offer, key reference and original binding after an uncertain reply. Reverting the service requires draining prepared work first.
4. The existing workspace ceiling remains 50 active subscriptions per app. Creation, activation and explicit enable now enforce the ceiling on the actual mutation. A racing client may newly observe 409. An activation that loses that race can be repeated before the original expiry. Disabled rows, expired offers and in-flight sends need separate accounting.

## From architecture 1.17 to 1.18

The 1.17 checkpoint is `62d2347`. Revision 1.18 changes the implementation of [webhook delivery](webhooks.md). The SDK surface, contract version, signed event and record address stay the same. Queue ownership is internal to Events.

1. Rehearse [Events migration 0019](operations.md) on a copy. Install the schema before activating new consumers. Prevent the previous generation from returning or settling new work.
2. Read `redelivered` as the ids admitted to the delivery queue. The response may omit some or all of the requested failures. A full queue leaves them unmarked. For an uncertain response, check status before deciding whether to repeat a request.
3. Retain the receiver's durable event markers through upgrades, replays and changes in transport. To revert, fence queue writers, account for current claims and return to the earlier release with the added columns and indexes still present.

## From architecture 1.16 to 1.17

The 1.16 checkpoint is `9e50e38`. Revision 1.17 adds `planGatePair` and `verifyGateConflict` and seven related types to `@admetos/sdk/fleet`. The wire protocols, service deployment and SDK preview number stay the same.

1. Keep using `reviewGateDemand` for one homogeneous observation in workspace order. For a private rehearsal across two versions, prepare [one simultaneous observation](gate-pair.md) with independent row, stage, restriction and hold counts. A held request must identify a single survivor.
2. Review the feasible interval or verify the conflict against the exact original order. Check the true eligibility and movement model before using the result in a capacity decision. Keep the existing full fleet review for the whole rollout.
3. To revert, stop the analysis and remove the two imports. The review changes neither live gates nor persisted state.

## From architecture 1.15 to 1.16

The 1.15 checkpoint is `d991c3d`. The [webhook lookup](webhooks.md) adds `filtersForEventType` to the existing contracts entry point. The public packages remain one unpublished 0.9.0 preview with 49 entry points. The subscription grammar, event format, placement function, grants and inbox identity are unchanged.

1. Existing products can continue to use the forward predicate. New dispatchers can index every subscription by workspace and filter string. Handle the `null` return for historical types explicitly. The order of returned keys is immaterial.
2. Apply additive Events migration `0018_webhook_selection.sql` before the new worker. The [rollout](operations.md) retains a fallback on old and partially migrated schemas. To revert, restore the earlier worker with its original packages. Old clients can keep their subscriptions.
3. A local catalog of 4,097 active rows with one match took 4,098 selection reads in the original D1 run and eight after the change. A lone subscriber and a dense broadcast each cost six extra reads in the revised fixture. A matching historical subscription can still require a removed grant. This decision does not set the worker's capacity.

## From architecture 1.14 to 1.15

The 1.14 checkpoint is `c3146e9`. The new kit can [generate an independent project](project.md) from a trusted archive before installing any sample. It uses the same compiled creator, id rules and templates as the packed CLI. The preview remains 0.9.0 with 49 public JavaScript entry points. The [project response](project.v1.schema.json) has its own local version 1. Existing app, workspace, grant, data and MCP formats are unchanged.

1. A shared project can continue to use its relative dependencies. To make a new one portable, use `node create.mjs` at the kit root, or `--packs` with `--portable` on the updated CLI. The latter needs the new kit’s lock under `packs/vendor/`. A kit from 1.14 cannot supply it.
2. An existing app must preserve its edits. Generate into a fresh directory. Review the lock and licences, compare `package.json` and merge only intended changes. Test from a second checkout with an empty cache, then compare the private app contract and public manifest. Reverting to shared archives requires restoring the corresponding package file, lock and relative paths together.
3. Tools should use `--json` with explicit result-version checks. Human-readable messages can change. Duplicate options and origins with paths that disappear during URL normalization now fail. Review again after repacking. The preview version alone cannot identify the exact reviewed files.
4. The geometry evidence now includes both installed billion-person directory runs alongside the independent calculation. The new counts require no placement or storage change.

## From architecture 1.13 to 1.14

The 1.13 checkpoint is `37125ec`. Revision 1.14 adds an optional host binding to `AgentTurn.read` and `ModelOffer.respond`, a private adapter and a private resident storage transition. Existing calls with no binding continue to work. The public packages remain one unpublished preview at 0.9.0. MCP, app registrations, the agent registry and the v1 placement function keep their existing versions.

1. A caller that needs a bound read deploys the updated SDK, chooses a target and operation, verifies its target at the host and checks the returned structured value. A model sees only the selected output. Check the declared product’s effect and disclosure policy before enabling it.
2. The resident store interface is private and **changes for every host**. Update the host and its storage adapter together. The memory and Durable Object implementations use the same transition function. Custom adapters need equivalent atomic claim, conditional progress, effect reservation and terminal accounting. See [the operational sequence](operations.md).
3. The new host reads predecessors, including a stopped older turn with no outstanding effect index. Keep the old effect listing path available while any such turn exists. An older writer cannot maintain the current index or conditional terminal rules. Quiesce and reconcile before a binary rollback. Disabling the read path must never silently restore broader tool visibility.

## From architecture 1.12 to 1.13

The 1.12 checkpoint including the inbox example is `d7a05e6`. Revision 1.13 adds `PrincipalBatch`, `PrincipalBatchResult` and `MAX_PRINCIPAL_BATCH` to `@admetos/contracts`. The existing `@admetos/sdk/lifecycle` path adds `batchPrincipalChecks`, `bindPrincipalBatch`, `PrincipalBatchOptions` and `PrincipalBatcher`. The 49 entry points, package version, Python API, placement and default checks stay unchanged. There is no storage migration.

1. Keep local enrollment or the single-question directory unless the [service measurements](directory.md) justify grouping. Record actual overlap, time budget and queue limits. Recheck revocation with an agent and a person.
2. Install the authenticated private receiver on each participating owner first. Match its exact geometry and layout revision. Limit request bytes and outstanding work before accepting questions. A missing, reordered, expired or unbound answer must never authorize work.
3. Opt in by sender and destination. A checked response still goes through the normal installation, subject, freshness and grant comparisons. Observe failures and tail latency per caller including time spent waiting.
4. To roll back, stop admission and let the sender drain. Account for callers that have abandoned a still-running transport. Return to the single-question path before retiring the receiver. Do not repeat an uncertain product write to recover a directory check.

## From architecture 1.11 to 1.12

The 1.11 checkpoint is `6f5ebf9`. Revision 1.12 adds `reviewCatalog` and three types to the existing review entry point, plus `admetos-conformance --review-catalog`. The preview remains 0.9.0. The 49 JavaScript entry points, Python client, live requests, authority, storage and placement remain unchanged.

1. Before migrating a server, review its local listing as [one view or an inventory](adoption.md). Retain each private report with the corresponding build and grant assumptions. Coverage is supplied by the reviewer.
2. Compare a possible SDK build under the same app id. Check agent eligibility, conditions, key binding and handlers in the product. Continue using the full `--compare` for two SDK releases.
3. To roll back the review tool, remove the invocation. It installs no service state. A separately approved product change still requires a product rollback plan.

## From architecture 1.10 to 1.11

The 1.10 checkpoint is `f9eaf78`. Revision 1.11 adds optional, offline [gate demand](demand.md) functions to `@admetos/sdk/fleet`. The JavaScript and Python previews remain 0.9.0. The 49 JavaScript entry points, live controllers, stored data, service protocols, rollout windows and credential requirements are unchanged.

1. In a separate review, prepare a private snapshot of simultaneous requests at one boundary, ordered by workspace for `reviewGateDemand`. Keep the gate capacities, lost copies and expected stage totals explicit. Never send row keys or observations to an external model.
2. Compare the result with the actual permitted destinations. `planGateBatch` can rehearse a fresh distribution, including across fewer surviving gates. A live placement can still be impossible. Preserve each ticket until release and authorize any change separately.
3. Stop the review to roll back. Keep any independent decision and source observation in the operator's approved evidence store. No gate needs to restart.

## From architecture 1.9 to 1.10

The 1.9 checkpoint is `9ce8e1b`. Revision 1.10 adds a second [generated project](first-read.md). The JavaScript preview remains 0.9.0 with the same 49 public entry points. No protocol, scope, receipt, SDK storage format or mandatory dependency changes. `admetos-create` with no template keeps the notebook. Explicit `--template notes` and `--template read` require the new generator. Old kits remain usable with their own verifier.

1. Generate Job Desk in a new directory for a product adding one read. Review the new app's name, publisher, target, access scopes, callback, MCP and event endpoints. Register it separately. Never use the sample installation, users, policy or signing material outside the checks.
2. Adapt the authority and source binding together. Compare a person's result and a separately authorized agent's result on the deployed product. Try a missing job, mismatched source row, withdrawal before the transaction and update after it. Review each omitted conformance category. Keep payloads and job URNs out of telemetry.
3. Roll back an existing integration with its own reviewed product build. Withdraw an unused new installation and reconcile signed notifications and retention before removing the service. Changing project templates does not convert identities, data or installed grants. For a later expansion to writes, review the whole declaration and migration.

## From architecture 1.8 to 1.9

The 1.8 checkpoint is `94b729e`. Revision 1.9 adds [local observations](metrics.md) at existing app, router, owner and client boundaries. Updating the packages by itself starts no collector. It changes no stored row, registration, placement, policy or wire negotiation.

1. Set one stable deployed service name. Attach the meter once per instance and keep it through the last release. Start with a private inspection of one cell. Compare the pressure snapshot with the base gate. Confirm separate answers for malformed RPCs, refusals and actual changes. Exercise both deadline and caller cancellation while underlying work continues.
2. Route explicit collections through the host's private exporter after reviewing its access, budget, cardinality and failure behavior. Separate service roles and instance lifetimes. Keep old and new series separate across a change to bucket boundaries or semantics.
3. Roll back by stopping exports, draining each old instance with its observer in place and starting unobserved instances with the same approved base gate and limits. Do not duplicate capacity by replacing a live gate or infer a window from a new meter and an old peak.

## From architecture 1.7 to 1.8

The 1.7 checkpoint is `012a46e`. Revision 1.8 adds an optional confidential [web session](web.md) and a local issuer fixture. The original `signIn` exchange retains its signature, keys and cookie. A current app can stay on it. A new starter declares a back-channel URL in addition to its callback.

1. Review the generated manifest and release snapshot. Approve and regenerate any Python bindings. The [registration comparison](evidence/web-registration.json) shows why the previous full digest no longer matches even though tool policy stayed the same. Keep local consent and enrollment fixtures out of deployment. Provide the app's own fixed return page, membership updates and policy. Enable the exact back-channel recipient and cleanup **before** first issuing browser handles. Confirm that its Accounts registration and consent flow return a matched pair of tokens.
2. Use a dedicated origin with one current registration and one web owner per exact session group. Start with a single store. When moving it, fence all previous writers and preserve pending rows, handles, end markers and due indexes together. A logical product export omits these records.
3. For rollback, stop `begin`, prevent in-flight callbacks from creating handles and stop serving the old handles. Continue processing ends and deleting due rows on all relevant owners. If draining through expiry, allow for the last possible issuance, skew and maintenance delay. Never turn a session handle into an older API credential. Restart with fresh sign-in if mapping, time or end history is uncertain. Coordinate any change of registered callback at Accounts.

## From architecture 1.6 to 1.7

The 1.6 checkpoint is `17d1ccd`. Revision 1.7 adds an optional offline Node import path at `@admetos/sdk/archive`. Existing apps can skip it. There is no automatic export route, product conversion, new gateway permission or Accounts migration.

1. Pin all three packages together. Review the [inventory](../../../schemas/record-inventory.v1.schema.json), [product row](../../../schemas/archived-record.v1.schema.json) and [detached descriptor](../../../schemas/record-archive.v1.schema.json). Reuse each declared kind's exact record schema. Use `npm run test:owners` in a fresh starter to exercise both sides.
2. Update every writer maintenance host first. A successful import creates **one private shared row for the imported workspace at each active writer**. It follows that workspace during split and join. A pre-1.7 mover cannot classify this row and must stop. Preserve it during future storage upgrades. Ordinary registrations, record keys and service protocols are unchanged.
3. Test the [full transfer](portability.md) with independent approval, a new workspace, an empty database and separate access. Record the exact plan before the transaction. Rehearse loss on either side of commit and inspect the isolated file before enrollment. Check the product through ordinary tools.
4. Before activation, an operator may quarantine the new destination and keep the source unchanged. After activation, protect new edits and external effects. An old snapshot cannot roll back a live app. Plan any future reversal as a separate migration.

## From architecture 1.5 to 1.6

The 1.5 checkpoint is `f5c0c63`. Revision 1.6 adds offline contraction for a dedicated SQLite installation. No existing service has to change its writer layout.

1. Require UTF-8 on every participating database. Both movement directions now reject unsupported encodings, malformed raw fields, NULs and oversized text. Investigate a rejected file before maintenance. Preserve supported rollback journal settings.
2. Upgrade every maintenance worker and recovery reader to `writerChange` and `recoverWriters` before enabling the first join. For an audited offline set, `replayWriters` consumes both kinds of fact. Existing `ownerDecision` and `writerDecision` deliberately stop when they encounter a join.
3. Retain a binding-to-file map, original root and independent backup of the whole tree. Exercise a complete recovery, including conflicting reports and a lost success response. Check claims, pending erasure, authorization freshness, copied bytes and disk limits. Preserve all fences even when leaving an earlier deployment.
4. Review the stopped [inventory and budget](contraction.md). Run `npm run test:ranges` from the new generated starter. Only an explicit `joinWriters` call may change these files. A binary rollback cannot reactivate a retired writer. Keep join-aware recovery code after the first commit.
5. The private [join schema](../../../schemas/owner-join.v1.schema.json) and [wire examples](interop.json) add checks for other readers. The public record, home, app manifest, gateway, agent and event semantics are unchanged by contraction.

## From architecture 1.4 to 1.5

The 1.4 checkpoint is `9a22004` on the primary development line. The [Python caller](python.md) uses the existing v1 contract, record, placement and receipt formats. TypeScript services and the original manifest need no upgrade to run the existing TypeScript client. The application runtime remains TypeScript. Building the full kit now also requires Python 3.11+ with `venv` and access to the pinned build wheels. Consumers of the prepared npm starter need only Node and npm.

- Upgrade the host only after running the installed example, regenerating bindings and reviewing the private input. A new digest requires a new host decision. A successful descriptor check is insufficient to adopt a changed release.
- Keep one supported owner of the caller journal. Both languages preserve v1 claims and v2 holds. New Python submits can record a hold. Use the reviewed TypeScript procedure to consider continuation. A v1-only host cannot safely take over v2 held changes.
- To roll back, stop submissions and move the exact current journal with the host. Compare active operation and continuation claims before allowing more sends. Never roll back the journal contents with the binary.

## From architecture 1.3 to 1.4

The 1.3 checkpoint is `cf90ec7` on the primary development line. Revision 1.4 adds [leased pull delivery](consumers.md), `events.consumes` and the `admetos.installation.review.v1` form comparison. The ordinary Field Notes manifest, webhook signature, existing grant scope, inbox key and cursor API stay unchanged. The previous reader can ignore a new manifest field. The new reader still accepts an old manifest.

1. Follow the [service upgrade](operations.md) before using consumer v1. Drain earlier Events workers, apply migrations 0016 and 0017, and deploy Accounts readers and install forms. Existing names keep their id and floor. A rollback must preserve work done after the upgrade.
2. Review every effective filter against the recorded installation. Endpoint-free requests require a current form. A changed permission set produces a fresh review with HTTP 409. Older direct submissions for products without these new filters still work. Neither a failed request nor a successful registration confers a wider installation grant.
3. Inspect the intended position, approve the exact identity and policy, and keep the local commit marker across delivery paths. Earlier services cannot settle through the new instance routes. Preserve that refusal. On older name-only endpoints an expired extension or delayed negative acknowledgement now reports a stale lease. After a competing replay, refresh the failure list on HTTP 409.
4. A generated project gains `src/worker.ts` and `npm run demo:worker`. Merge examples in a separate directory, without overwriting production policy or local state. Run a restart test with a committed change and a lost reply.

## From architecture 1.2 to 1.3

The 1.2 checkpoint is `199d6a6` on the primary development line. Revision 1.3 adds [explicit continuation after a hold](approvals.md). The gateway's existing core tools and MCP profiles are unchanged. Neither a new granting authority nor a schema migration at the record owner is needed.

1. Roll out the optional status endpoint to every gateway instance, including proxy and access rules. A missing route stops inspection. Never downgrade to the generic result endpoint. Keep the existing waitpoint store, Govern integration and policy enforcement.
2. Upgrade all processes sharing a caller store together. Version 1 remains the default row for attempted changes. A new hold with a handle writes version 2 to the same key, retaining the original expiry and optional proposal label. Version 2 can add the irreversible local `claimed` marker. The erasure index is unchanged. The older preview's strict parser rejects these rows.
3. A version 1 hold from an earlier preview has no original expiry. Inspect it or reconcile its receipt with current authorization. The SDK blocks continuation as `legacy`. Never manufacture a version 2 row from the current gateway view.
4. For rollback, disable new reviews, keep a dual-version reader and leave claimed rows intact. Preserve receipt lookup until the product's recovery and retention policies permit retirement. Maintain permission checks and observation after reinstallation. Never restore a pre-claim database as a current caller log.

## From architecture 1.1 to 1.2

The 1.1 checkpoint is `405fdd1` on the primary development line. Revision 1.2 adds the optional [record view and Graph profile](shared.md). The owner coordinate and ordinary event envelope stay at v1. A view-enabled subject makes a durable change. A package downgrade cannot reverse that decision.

1. For read-only adoption, verify the agent grant, gateway label and available byte budgets. Check the [Graph comparison](graph-checks.md) and review the change to visibility filtering. The previous walk could traverse a hidden name. It could also omit a visible name when hidden entries filled the cut.
2. For publication, deploy Events migrations 0014 and 0015 and the protected writer as described in [operations](operations.md). Preserve the installation's record version separately from its permanent owner revision. Back up both. Update all readers of the record, the private writer rows and any pending outbox data.
3. Pilot one subject on a separate service. Confirm a stale revision and ordinary event cannot replace the card. Review audiences, signed delivery, duplicates, reordering, redrive, reinstall and erasure. Keep recovery support in service during rollback.
4. Opt an agent in only for explicitly reviewed fields. A host that does not request a brief uses its previous call budget. A requested brief consumes one call during setup. The transport now counts streamed UTF-8 bytes. A multibyte answer that previously passed a character count can be refused.

## From architecture 1.0 to 1.1

The 1.0 checkpoint is `98b6169` on the primary development line. Revision 1.1 adds exact-key order within a home, placement under explicit migration budgets and independently reviewed version 2 storage decisions. The package version remains 0.9.0 throughout local development. Use the [entry point inventory](api.json), lockfile, source revision and kit file hashes to identify the build. Never overwrite an already distributed artifact under the same version.

1. Existing prefix-only applications need no data change. Read an old deployment with the new mixed reader first. Check the previous writer and exact record route on both sides of each old boundary. Keep copies of every permanent decision and its authenticated file mapping.
2. For an exact route, deploy matched `ownerFor` and `ownsRecord` private services. Drain or isolate the old path. A matched pair can continue to use prefix-only storage during this check. A mixed stamp must fail. Retain a single writer for each record throughout the transition.
3. When storage must change, review [affected records and copies](ranges.md) and follow the [offline split procedure](owners.md). Stop if a binding, live count, current permission or restored file is uncertain. After the first committed version 2 decision the prefix-only reader cannot serve that subtree. Work forward from the retained decision.
4. Test a fresh key and an existing key on each side, access withdrawal, receipt lookup under the original actor and a different one, and scheduled work before reopening. Apply admission limits independently and account for old instances during rollout.

## Adoption from the repository baseline

The previous manifests specified 0.1.0 for contracts and SDK, and 0.8.0 for conformance. This preview aligns them at 0.9.0 and retains the previous package imports and CLI. `@admetos/sdk/agents` manages agents. Singular `@admetos/sdk/agent` hosts a restricted turn. New application APIs use explicit subpaths, so existing products can adopt one boundary at a time.

1. **Keep the working path.** Save a lockfile, current manifest, example discovery replies, downlevel consumer tests and the relevant gateway and schema revision. Confirm you are using the correct branch. Keep registration and installed grants unchanged while preparing the upgrade.
2. **Install the trio.** Use packed tarballs for this preview. Remove overrides to old copies and run TypeScript, application tests and strict applicable conformance rules. Token and event requests now use manual redirects, omit ambient credentials and disable caching. Supply final issuer and service URLs. OTLP reports the aligned SDK version.
3. **Upgrade the gateway before relying on held recovery.** New waitpoints preserve a validated caller operation key when one was present. Existing held rows may lack that field. Reconcile those cases individually with the owner. Never guess a replacement key or replay an unresolved action during the change.
4. **Adapt a read first.** Describe the same object and tool, emit the manifest and compare its discovery output and policy facts with production. Verify audiences, revocation, least privilege and the target product's deny cases. Run a person and a separately enrolled agent through the same route.
5. **Introduce state deliberately.** Choose the record boundary and owner map. Make and restore a backup. Backfill any per-person erasure indexes, trusted lifetimes, revisions, tombstones and operation evidence before enabling a writer. Missing prior evidence is an unknown outcome. Avoid two writers to compare behavior.
6. **Enable one reversible operation.** Bind its original intention before dispatch, keep the same key through holds and timeouts, test interruption and observe the publisher and inbox. Stop on an unexplained mismatch. Use the [operations guide](operations.md) for rollback, erasure and migration.
7. **Expand by workload.** Add directory partitions or more cells after a measured need. Retain the original control measurements. A new grouping must preserve the exact owner and operation keys. Physical movement needs a separate procedure.

For [targeted discovery](discovery.md) coordinate three releases. Add the Accounts index and optional `GET /mcp/apps?app=<id>` filter. Update the gateway to request the filter, recheck the id locally and advertise page support. Finally opt clients into page comparisons. An older directory can ignore the filter and return its previous incomplete inventory. Older gateways can serve individual descriptions. Switching to them during a rollback stops required page checks. See the [rollout steps](operations.md) before opting in.

Coordinate [policy publication](operations.md) separately. Migration 0020 and the provider's metadata writer are a pair. Use the final SQL from `c76528e` or its reviewed successor. No intermediate experiment is a deployment migration. During a rollback, an older service can read grants but cannot safely publish an updated declaration. Finish delivery with its matching reader. Preserve the opaque revision, the workspace audit trail and outstanding groups.

The runtime manifests keep `node >=20`. The checked project and full development workflow target recent Node 22 and Node 24. Durable storage is adapter-specific. The built-in `node:sqlite` experiments require a runtime with that module. The portable entry points also compile against the repository's Worker declarations. Avoid private deep imports, especially `dist/*.js` files outside the export map.

### Deploying success-only schemas

The [error profile](protocol.md) is a change within this preview. The stored private contract captures the successful input and output schemas. An unchanged comparison of those schemas cannot demonstrate error-wire compatibility. Independently pin the package set, public catalog and gateway revision.

1. Upgrade result readers first. Accept one payload in either location. Deploy the new gateway and private routers before new app writers. The older conditional undo path recognizes `precondition_failed` only in structured content.
2. Upgrade all consumers of the affected registered tools, including direct integrations and approval watchers. Keep the old app until they read errors from either location. Existing products that omit the marker keep the gateway's previous reply format.
3. Roll out the new app and matching agent catalogs together. Allow old tool listings and downstream sessions to expire before resuming a pinned workflow. A strict descriptor comparison may stop a mixed-version turn. Test a conflict, a denied call, a held action, a lost reply and conditional undo. Inspect both the default workspace route and the full tool listing.
4. For rollback restore the earlier descriptor and response writers first. Retain dual readers until stale descriptors, pending approvals, reconciliation and undo entries from the newer build are drained or reviewed. If a reader loses the metadata, stop and reconcile the write using its original identity.

## Review one application release

The generated `npm run build` produces two files. Publish only `dist/admetos-app.json` at the discovery URL. Store `.admetos/contract.v1.json` with a trusted release identity and its source revision in a private artifact store. The latter includes every tool, including ones unavailable to a given caller. Keep it out of web roots, prompts and logs. Never let the candidate supply both files in a comparison.

Download the previous reviewed contract as `../reviewed-v1.json` outside a clean candidate project. From inside that project run

```sh
npm run build
npx --no-install admetos-conformance --compare ../reviewed-v1.json .admetos/contract.v1.json --json
```

Remove `--json` for a text summary. This command only reads local files. Exit **0** means unchanged declarations, **1** means some declaration changed, and **2** means no valid comparison was possible. Invalid versions, missing data, distinct app ids and a public manifest in place of a complete contract stop the review. Treat both nonzero results as requiring attention. Replace the protected baseline only after the responsible owner accepts the release.

| Item in the report | Review decision |
|---|---|
| `contractDigest` | Compare the entire normalized build description. Inspect differing manifest paths, tool names and fields in the private sources. Neither a digest nor an unchanged result attests to implementation behavior. |
| `toolsDigest` and `pendingIfPinned` | The first covers the policy declarations only. The second uses the existing ADR 0026 rules **if the baseline is what the workspace pinned**. Check the actual registration, pin, grant and approvals separately. The command has no installation privileges. |
| `agents`, `scopes`, `keyArgument`, `acceptsIfMatch` and description | Confirm that person and agent access, operation keys, conditional writes and user-facing instructions retain their intended meanings. These can change even if both policy digests agree. |
| Input schema | On upgrade every **old request** must fit the new service. On rollback new requests must fit the old service. |
| Output schema | On upgrade every **new reply** must fit old clients. On rollback old replies must fit new clients. |

For example, adding an optional field to a closed request admits all old requests. New callers can send a field the old server rejects on rollback. Adding an optional field to a closed **reply** has the opposite risk. Old callers can reject a new response on upgrade. Ship readers first, constrain emitted values during the transition and test both mixed versions.

`contained` means the producer's declared values fit the reader. `outside` means at least one declared value falls outside the reader. Neither tells how often the value occurs. `unresolved` calls for another check. The comparator covers closed objects with required or optional scalar fields. It recognizes string, number, integer, boolean and null types, matching constants or distinct finite enums, and integer intervals with inclusive safe integer bounds. It never resolves external references. A changed shape involving another keyword such as a pattern, an array, a format or a nested record remains unresolved. Test the actual validators.

A tool added or removed appears in the policy results. For a shared tool, the comparator also checks the tool and schema fields. Validate old and new clients, hidden refinements, local permission checks, agent actions and stored data even after a zero exit. No description can see a changed handler, a lost queue or an expired installation. Run the [verification procedures](verification.md) and [recovery checks](operations.md) before switching writers.

## What was checked across versions

Use the [latest packed comparison](evidence/compatibility-counter.json) for the current surface. Every trial compares against `7b600ce` on the main development branch and a second installation of those original packages. Node 22.24.0 loaded all paths. TypeScript 5.9.3 checked declarations in strict mode with library checking enabled. Both sides used Zod 4.6.7 and jose 6.3.0.

| Change under review | Paths after change | Retained comparisons |
|---|---:|---|
| Initial surface | 34 | [First](evidence/compatibility.json) at `1f1aadc` |
| Joint review and compiled router | 34 | [Compact](evidence/compatibility-compact.json) at `443e490` |
| Prepared positions | 34 | [Prepared keys](evidence/compatibility-position.json) at `444f808` |
| Durable timers | 35 | [Owner alarms](evidence/compatibility-alarms.json) |
| Private release review | 36 | [Application comparison](evidence/compatibility-review.json) at `a2d10c4` |
| Fleet limits | 37 | [Fleet](evidence/compatibility-fleet.json) at `7e096b7` |
| Discovery, bounded model decisions and history | 38 | [Discovery](evidence/compatibility-discovery.json) at `18ab6f9`, [model](evidence/compatibility-model.json) at `66a66a8`, [history](evidence/compatibility-history.json) at `9b6f468` and [portable build](evidence/compatibility-history-light.json) at `66416a1` |
| Local terminal and standard streams | 39 | [Local client](evidence/compatibility-stdio.json) at `31551b6` |
| Per-request protocol, shared names and negotiation | 40 to 41 | [First build](evidence/compatibility-modern-control.json) at `74f5e8b`, [wire helpers](evidence/compatibility-modern.json) at `e35f636` and [profile](evidence/compatibility-negotiation.json) at `e8b1747` |
| Ordered ranges and admission | 42 | [Ranges](evidence/compatibility-ranges.json), [growth](evidence/compatibility-growth.json), [intervals](evidence/compatibility-intervals.json) and [isolated coordinate](evidence/compatibility-intervals-light.json) |
| Dense weight source | 43 | [Page index](evidence/compatibility-pages.json) |
| Graph and HTTP readers | 45 | [Shared records](evidence/compatibility-shared.json) at `1c20482` |
| Leased consumption and on-disk consolidation | 46 | [Pull worker](evidence/compatibility-consumers.json) at `320ee7b` and [contraction](evidence/compatibility-contraction.json) |
| Data transfer and confidential sessions | 47 to 48 | [Archive](evidence/compatibility-archive.json) and [web](evidence/compatibility-web.json) |
| Service observations and two new functions with five types on the fleet path | 49 | [Metrics](evidence/compatibility-metrics.json) and [gate demand](evidence/compatibility-demand.json) |
| Existing catalog review on the release review path | 49 | [Catalog review](evidence/compatibility-adoption.json) at `fb2f03c` |
| Two admission layouts | 49 | [Packed comparison](evidence/compatibility-pair.json) changes the SDK fingerprint. [Bundle check](evidence/bundles-pair.json) includes both new functions. |
| Counter precision and capacity | 56 | [Installed comparison](evidence/compatibility-counter.json), [earlier import costs](evidence/bundles-counter-prior.json) and [current costs](evidence/bundles-counter.json) |
| Product metering | 56 | [Installed comparison](evidence/compatibility-meter.json), [entry costs](evidence/bundles-meter.json) and [indexed reads](evidence/meter-sql.json) |
| Product attachments | 54 | [Installed comparison](evidence/compatibility-attachments.json), [entry costs](evidence/bundles-attachments.json) and [maximum transfer](evidence/attachment-node24.json) |
| One busy record | 53 | [Packed comparison](evidence/compatibility-group.json), [entry costs](evidence/bundles-group.json) and [generated projects](evidence/starter-group.json) at `d0dce92` |
| Private writer movement | 52 | [Installed comparison](evidence/compatibility-transfer.json) and [browser import costs](evidence/bundles-transfer.json) at `4415663`. The generated projects kept the previous bundle sizes. |
| Prepared webhook registration | 50 | [Installed compatibility](evidence/compatibility-registration.json), [browser target](evidence/bundles-registration.json) and [generated starters](evidence/starter-registration.json) |
| Webhook filter lookup | 49 | [Contract addition](evidence/compatibility-webhooks.json) changes the contracts fingerprint only. Existing [bundle sizes](evidence/bundles-webhooks.json) stay within their budgets. |
| Installed creator and kit plan | 49 | [Packed creator](evidence/compatibility-project.json) adds an internal module. Only the conformance package fingerprint changed since the agent read binding. |
| Agent read binding on an existing preview path | 49 | [Public compatibility](evidence/compatibility-resident.json) for `c3c5930`. Compare the two optional method parameters and new type with the previous preview separately. |
| Optional membership checks on the existing lifecycle path | 49 | [Private directory transport](evidence/compatibility-batches.json) recorded at `65b24a1` |

| Check | Result |
|---|---|
| Entry points and exports | Retained 20 paths, 1,122 runtime names with matching JavaScript kinds and 1,373 declared names. The first preview added 14 paths and 17 names on the retained paths. The pull comparison adds 26 paths and 56 names to the baseline. The contraction comparison adds 26 paths and 59 names to the baseline. The archive comparison adds 27 paths and 62 names to the baseline. The web comparison adds 28 paths and 64 names. The metrics comparison adds 29 paths and 64 names. The directory comparison adds 29 paths and 67 names. The webhook lookup adds a 68th name. Prepared registration brings the totals to 30 additional paths and 77 new names on retained paths. Writer transfer adds two paths, the grouped handler adds one and product attachments add one. Metering adds two more. That gives 36 additional paths with the 77 additions on earlier paths unchanged. The reports above preserve intermediate builds. Counts include re-exports per path. |
| Source shape | Compared new values to prior value types and exposed types both ways. Checked ten generic types with a shared type parameter and nine generic callables. No prior top-level export had an unconstrained `any` type. |
| Controls | Detected a removed declaration, a changed function result, a changed field type and a generic result independent of its input. Nine other comparisons failed identically with two original installs and unchanged declarations. |
| Inspection | The earlier fleet comparison recorded property order changes in two inferred Zod enums. Both passed the type check. Keeping the existing order in the declaration build removed all differences in the compared bodies on `18ab6f9`. The pull build adds optional `AppManifest.events.consumes`. In `TurnEventData.wake` the emitted enum keys `answer` and `event` exchanged order. Both changes passed the assignment tests. Generation-aware registration also changes the declaration text of the org claim, access, ID and agent claims, installation grant, removal data and Accounts event descriptors. All passed the assignment checks. Test any closed readers separately. |
| Behavior | Matched all 49 original cases and six additional serializations including prepared positions, fleet budgets, catalog observation and metering across URN parsing, hashing, canonical JSON, manifests, event validation, trace parsing and publishing verdicts. |

Keep a **single installed SDK instance** for symbols, private classes and values using them. Even two copies of the same release can have distinct identities. The report lists each case and the affected direction. This check cannot prove compatibility for all generic instantiations, defaults or consumers. Test the application and heed the transport and held-operation changes above.

To repeat against the default branch, set `KIT` to the absolute path of an installed kit and run from `platform/` in a trusted Git checkout containing the indicated commit. The comparison packs the base and installs it offline with the same two runtime dependency archives as the preview.

```sh
older="$(mktemp -d)/original"
git worktree add --detach "$older" 7b600ce579038d2934da151039b18c8d3190d6a5
(cd "$older/platform" && pnpm install --frozen-lockfile --ignore-scripts && pnpm build:packages)
bash scripts/sdk-compat.sh "$older/platform" "$KIT/field-notes" > comparison.json
```

A port must compare against its own base. The retained report remains the historical default-branch measurement. The fingerprints identify the reviewed package manifests, emitted JavaScript and declaration files. The packer can emit the two resolved workspace dependencies in a different order. Inspect the manifests and file changes before attributing a different byte fingerprint to an interface change.

## How to change this version

Treat all four dimensions as review questions. Can an existing caller still compile and run? Can both directions read old and new bytes? Will a previously valid call still have the same meaning and authority? Can a restarted process safely interpret every active key, queued event and unknown result?

- A documentation clarification, compatible repair or narrower implementation of an existing guarantee can use a patch. Record changed error handling, credential transport or telemetry explicitly.
- Add optional APIs through named subpaths with a minor release. During preview, require a new minor release and a migration note for an incompatible source change. After 1.0 use a major release for source or behavior breaks.
- A strict reader can reject an extra field. A new required field, enum value, canonicalization rule, receipt hash, subject scope, default effect, retry behavior or previously unknown success meaning can break consumers even if TypeScript compiles. Introduce distinct wire versions and an explicit compatibility plan when needed.
- Never silently accept an unfamiliar authority, owner or outcome. Roll out readers first, prove both directions, then opt writers into the new shape. Preserve old decoding through the longest valid retry, hold, retention and restore window. Announce deprecations with an owner, replacement and evidence that old traffic has drained.
- Document unresolved choices with a decision owner and the evidence required for resolution. A review date or target version alone cannot demonstrate readiness.

## Rebuilding the baseline

Work from `platform/`. Compare a clean checkout's checks with the proposed diff. Run `pnpm sdk:check` first. If a declaration, schema or example must change, inspect the generated delta and migration impact before refreshing that baseline. Regeneration is an explicit action.

```sh
pnpm build:packages
node packages/contracts/scripts/json-schema.mjs
node scripts/sdk-api.mjs --write
node scripts/sdk-wire.mjs --write
git diff -- schemas docs/sdk/v1
pnpm sdk:check
```

Re-run the packed project, independent schema and receipt checks, relevant integration tests and [verification procedures](verification.md). Test mixed versions and restart with stored fixtures. Regenerating digests only records the interface. It cannot judge compatibility. If changing the release number, update the three manifests, `packages/sdk/src/version.ts`, templates, tests, example paths, inventory and release notes together. Preserve historical evidence under the version measured.

The existing release workflow requires a supported ref and repository owner for the `@admetos` scope. The source repository at this snapshot is owned by `mosnin`. Local preview archives have a file inventory and lack the provenance attestation of a published build. Keep private review materials out of the product tarballs.

## Decision history

Commit references follow the development line based on `7b600ce`. A port may have different commit identifiers. The decision, source paths, wire examples and measured inputs travel together.

| Checkpoint | Change and reason |
|---|---|
| `6d1db76`, `4fdcae7`, `a1c4a6e` | Specified controls, separated the permanent address from transient load and reproduced the billion-profile census independently. |
| `af97673`, `639e879`, `74cd725` | Retained keys across held calls, shared policy derivation and committed ordered records, receipts and queued events in one transaction. |
| `06e899a`, `c4771b8`, `d9e0793`, `3d16db1` | Generated the first consumer, tested a real installation and a restartable owner, added the bounded model and tested OAuth against Accounts. |
| `827e536`, `0682f02`, `fa81d68`, `687814b` | Required live agent proof for attribution and retained an independent pre-dispatch expectation after finding ambiguous receipts insufficient. |
| `9959074`, `dffd773`, `d1bfbb6`, `74c7f2a` | Measured minimal refinements, removed schema runtime from placement and checked every resulting histogram again. |
| `ddb410c`, `5ddbb30`, `5274b71` | Separated lifetime from row id, added bounded receipt cleanup, then separated per-principal enrollment from record partitions. |
| `9b96aa1`, `bae9cca`, `0ba2830` | Tested every applicable starter rule, assembled a relocatable kit and limited an agent turn by target, identity, time and submission. |
| `7a8ded3`, `4f6ba5b` | Repeated independent storage trials in alternating order and required active requests to remain charged during a change. |
| `345424f`, `2f4e8eb`, `bdd0d88` | Captured operational procedure, cross-checked retained evidence and provided portable wire examples. |
| `b105364`, `9f86149` | Verified lockfile archives for empty-cache installs and built an offline guide from installed declarations, product assets and retained results. |
| `f5f600d`, `d9f3aca`, `e032f19` | Counted pending verification and body work, required complete private decision agreement, and unified rate-limit replies across runtimes. |
| `7b85edb`, `0a4ccb6`, `7ab8358` | Bounded compatible publisher requests and measured savings and counterexamples against copied SQLite files. |
| `0254e56`, `75b6f16`, `d401760`, `6d2e550` | Specified, implemented and interrupted a local physical move. Recounted the billion from an offline Node 22 kit. |
| `1f1aadc`, `972b043`, `de78605` | Exercised a generated project on two local writers, compared previous package exports and recovered a lost response in two independent Python clients. |
| `b6b113d`, `5728a9c`, `de1b133`, `06ac9c3` | Bound distributed workload reports to a closed window, tested joint refinements and independently reconstructed the complete billion-profile review. |
| `dd015a9`, `f528da4`, `443e490` | Specified the lookup experiment, aligned the type-only import inventory, then bounded prefix search and reused labels while preserving v1 coordinates. |
| `6cdf53f`, `11cd7cc` | Cross-checked four complete cuts, retained both runtime trials and added the joint evidence viewer. |
| `c3e59da`, `07097d8`, `338b2c3`, `444f808` | Registered receipt controls, separated position safety from evidence lifetime, measured delayed and rolling cleanup and exercised a bounded agent on an installed project. |
| `2248084`, `298ef41`, `380b3fb`, `4fdc4f9`, `312308d` | Specified one-actor alarm coverage, tested the generated worker in Miniflare, checked safety and quiescence in TLC, interrupted a real SQLite writer and added a login expiry selector. |
| `99363ec`, `a2d10c4` | Specified private release comparisons, checked changes outside policy pins, tested both schema directions and made invalid manifest URLs return ordinary validation failures. |
| `2d56c60`, `fe7d182`, `4704de1`, `7e096b7` | Measured rolling limits across nonuniform cuts, derived a common intermediate grouping and required explicit retirement and confirmation between stages. |
| `d73efc2`, `d1797d6`, `57e81bd`, `3dbe3ff` | Added scoped discovery and a negotiated single-page comparison after reproducing contradictory observations across a cache expiry. |
| `f049143`, `647e2ac`, `9cca182`, `18ab6f9` | Reproduced an incomplete directory above 100 installations, measured both paths, batched the inventory and preserved baseline declarations. |
| `561f2ef`, `1d3c168` | Exercised a changed selection in the generated agent and recorded the negotiated gateway capability in the two MCPJam snapshots. |
| `9acaf77`, `57fa24e`, `700b07a` | Reproduced the reverse installation limit, measured 3,996 missing notices and captured group work at operator completion. |
| `0948df0`, `949e920`, `ee29b79`, `07d4b80` | Forced a later step to fail after policy publication. Moved capture into the declaration update and checked both form and database revisions. |
| `50dd7eb`, `bab1146`, `eefa899`, `a02c207` | Measured the cost of sorting wide declarations and required an all-distinct control with database space accounting. |
| `74e96b4`, `3e8a7c2`, `c76528e` | Compared three compact alternatives. Retained the one that frees temporary pages before copying the policy of each group. |
| `4de955f` | Recorded all four capture plans and surfaced partial provider failure to the operator. |
| `c0a0624`, `66a66a8` | Gave the host a one-use tool offer with explicit field selection. Exercised the resident adapter against a local provider, the gateway and a real app handler. |
| `989306f`, `9b6f468`, `0fc9f51` | Compared four strategies for retaining capacity. Counted changes by the gaps between requirements and checked the minimum with independently enumerated cuts. |
| `ef3abb4`, `66416a1` | A first import cost 473,579 minified bytes. Shared lexical rules and isolated the pure calculation. Rechecked the same histories and the installed interfaces. |
| `ee68b6e`, `33abeeb`, `a1d72dc` | Reproduced an official client turning a key conflict into a schema error. Compared four wire choices with false-success controls. |
| `522b0ce`, `31551b6` | Added a local terminal and stdio agent. Kept successful outputs strict and carried failures in metadata with readers for the previous format. |
| `83944a4` | Exercised the packaged project under four client versions and checked one common receipt binding across both languages. |
| `dd94958`, `82b29cf`, `74f5e8b`, `5cc8456` | Kept handshake defaults. Added the per-request tools profile, reserved code translation, local cancellation and comparisons with both generations of each client. |
| `73e51d2`, `e35f636`, `485782a` | Separated shared wire values from schemas. Measured standalone helpers and generated applications, including four languages. |
| `d567ed2`, `034a0a0`, `e8b1747` | Reproduced a false positive in the handshake fallback check. Tested both authorized paths, corrected error framing and checked receipt recovery across revisions. |

### Revision 1.1

| Checkpoint | Change and reason |
|---|---|
| `719f879`, `cdfa9ce`, `1489fe7`, `b468a58` | Compared whole homes with exact records while assigning cumulative target ranks. Archived a case with higher peak after refinement. |
| `2978313`, `2b76009`, `dc966f6` | Separated the peak objective, recorded the first failed threshold and checked exact adjacent keys. |
| `c86e2f9`, `aab3b1d`, `75fc19e` | Retained original prefixes and introduced interval storage, exact private routing and a two-workspace starter. |
| `37c6b94`, `f016a00`, `490bf19`, `544d5e5` | Forced three process stops, reconstructed every transferred row and checked live interval pressure independently. |
| `53f2e13`, `f7a4cfc`, `00152e0`, `71ad600` | Preserved old boundaries, bounded movement and reduced copying without increasing maximum depth. |
| `595e1b0`, `4ec4249`, `090af2a` | Executed all seven decisions on the busiest home. Recomputed migration prices with independent per-writer optimizations. |
| `87ea3d3`, `8b439f5`, `76dcf5f` | Checked every position assignment of the billion-profile count plan and recovered both neighbors of optimal weighted boundaries. Combined the independent evidence checks. |
| `99be9f8`, `d2e3a87`, `b4d43ca` | Published the private wire shapes in the source tree. Tested UTF-16 order independently and retained a small standalone home function. |
| `dd0bad2`, `c3b53c6`, `e6f74d9`, `fb7f839` | Reused ordered observations across reviews and measured a dense file containing one different weight per neighboring record. |

### Revision 1.2

| Checkpoint | Change and reason |
|---|---|
| `7c01651`, `8849e1c`, `1035059` | Check complete views under reordering, clock disagreement, legacy updates and deletion. Add a separate receiver and an atomic index update. |
| `14d3aae`, `653d6fe` | Bind typed Graph replies to the exact name, issuer and label. Recheck current agent grants on exchange. |
| `bbe4a47`, `7ccced1` | Retain the trusted host's exact source and target when a model proposes text. Exercise the linked app under both gateway profiles. |
| `81f1b90`, `9b31f64`, `75b6085`, `d48b1fa` | Measure unrelated histories and repeated identity work. Filter before traversal and compare visible distances exhaustively on four names. |
| `bdbaa7e`, `af09ece`, `a47c233`, `3f3dd4a` | Count streamed bytes, offer a smaller response for briefs and account for removed items once. Retain redacted transport diagnostics. |
| `4225cae`, `74f3318`, `1c20482` | Measure late pages and switch to pair seeks, retaining the full response for ordinary readers. |

### Revision 1.3

| Checkpoint | Change and reason |
|---|---|
| `6d82c89`, `7d74476` | Define a status-only observation with a request binding. Retained app content can have the shape of a decision. |
| `b8dc216`, `d01d74f` | Read the authenticated receipt before review, then claim the continuation in the caller log. Reverify the original agent on every request. |
| `0d51bcf` | Compare a successful continuation, lost reply, policy refusal and local floor under both MCP profiles. |
| `7db95c0` | Detect a changed deadline, retain the original proposal label alongside later provenance and block execution of an unversioned expiry. |

### Revision 1.4

| Checkpoint | Change and reason |
|---|---|
| `ba2d0c7`, `0ec719b`, `84317e9` | Measure candidate selection and put room, subject order and receipts in a guarded batch. |
| `be1e31b`, `edadd64`, `0b0a185`, `f5f51f2` | Bound type enumeration, index the log and let an installation review a type without declaring a delivery URL. |
| `b01fc03`, `73a4cac`, `c01f45e` | Pin a position instance in the schema, HTTP handlers and package client. |
| `c1ffb67`, `320ee7b` | Share an inbox across delivery paths and interrupt acknowledgements in a generated application. |
| `6b24d1b`, `6325344`, `0a27e09` | Upgrade local D1 with a working lease and avoid repeated sorts during an incomplete rollout. |
| `e5d8e39`, `d0be2e9` | Compare reviewed installation terms on submission before writing the grant. |

### Revision 1.5

| Checkpoint | Change and reason |
|---|---|
| `fa1f665`, `4c304f4`, `89c39a2` | Set the caller criteria. Compare canonical bytes, record placement, receipts, shared SQLite claims and interruption across languages. |
| `15a39c4`, `9296a14` | Select tools from a reviewed contract, check a credential on every POST and expose a bounded, serial turn. |
| `93ee941`, `6e4db76` | Pass a held edit from Python to TypeScript through local platform services. Generate a typed client with a complete release pin. |
| `f162892`, `000dd45` | Build from pinned dependencies, test the installed wheel, preserve claims across closure and make generation independent of object member order. |
| `023c0da` | Check the 28-name API and protocol version and retain a replayable interop result. |

### Revision 1.6

| Checkpoint | Change and reason |
|---|---|
| `600e3fc`, `03f4822`, `14c601f` | Establish the criteria, specify a sibling join and reconstruct the active cut after either kind of change. |
| `33049c9`, `761d4c9`, `181750d` | Commit both witnesses with the new writer. Stop four processes during a return and check all small histories against the installed SDK. |
| `6cbb09d`, `83d3b23`, `b0f60b7`, `1de85be` | Share bounded raw scans and recover each file once. Exercise the starter and the 65,535-level limit. |
| `b2a282f`, `bc45ec6`, `781823d`, `2b2343f` | Measure stopped files, price every prefix and challenge the planner on small cuts and two histories of the same billion keys. |
| `e13d848`, `5130f7c`, `179c09f`, `40f24db` | Verify actual copy totals and grant refresh prices. Reject an unexpected count under lock or after a lost result. |

### Revision 1.7

| Checkpoint | Change and reason |
|---|---|
| `c9c231a`, `1b98aed`, `351dec7` | Register product portability, specify canonical lines and verify against an independently approved description. |
| `1b8af56`, `325b7fb` | Challenge observation with equal product states. Bind the accepted source and actual grant atomically. |
| `82a1e95`, `7247b64` | Exercise one and eight writers, recover after three process stops, and import actual notes in the generated project. |
| `4e16a0a`, `ab9f979` | Register a 512-writer merge under a heap limit. Compare each pass with a separate file and database reader. |
| `fc86c26` | Refuse invalid plans before opening files. Exercise deletion, recreation and independent edits across two local kinds. |

### Revision 1.8

| Checkpoint | Change and reason |
|---|---|
| `4c56d0d`, `bd4c696`, `c553e34` | Register the browser timing, ownership and evidence questions. Exercise installation and consent through the in-process Accounts service. |
| `974948d`, `d4e3be5` | Keep the confidential exchange. Add live, short browser sessions and a generated product form with independent local and Accounts ends. |
| `e5ea1c7` | Isolate the stalled gateway fixture and give its full cold discovery sequence a separate test deadline. Keep the production deadline and observed cancellation. |
| `322904d` | Run the web guide from installed declarations and compare signed SQLite sessions and a separate placement stream across runtimes. |

### Revision 1.9

| Checkpoint | Change and reason |
|---|---|
| `f0da9ae` | Register the relationship between replies, outstanding reservations and pressure, the memory bound and the independent transport checks. |
| `a0789c8`, `3ec6242` | Isolate observers, count real overlap at each prefix and separate a nested timeout from local expiration. Keep malformed tickets out of the pressure totals for known cells. |
| `88af43d` | Compare installed and independent placement streams, check OTLP JSON through the protobuf reader and repeat the installation comparison. |

### Revision 1.10

| Checkpoint | Change and reason |
|---|---|
| `2362a4c` | Define an existing-product read, the release boundary, wrong-row controls, measurements and failure cases before implementation. |
| `d7707bd` | Generate one job lookup. Check both principal kinds through the workspace gateway and recheck each product observation on memory and SQLite. |
| `7b3f44f` | Ship both projects offline, check custom generation and measure the two installed starters with the same compiler. |

### Revision 1.11

| Checkpoint | Change and reason |
|---|---|
| `0e94710`, `1d1160b` | Set the capacity, integer assignment and distinct-workspace comparisons before measurement. |
| `267d119` | Provide a one-pass count plus a bounded construction with exact integer shares. Leave live routing unchanged. |
| `0ff68c4` | Compare 123,552 minima, replay every unit at a real gate, verify a large alternating cycle and independently count a million workspaces. |
| `1f35c04` | Record two more billion-profile directory and two more peak comparisons with complete independent outcomes. |

### Service tests on 1.11

The [service observations](verification.md) extend the 1.11 decision record. They add no runtime interfaces. Rollout and rollback continue to use the same operation keys, event identities and recovery rules.

| Checkpoint | Change and reason |
|---|---|
| `bf217be` | Publish the fixed-demand interpretation and the offline rehearsal in the 1.11 guide. |
| `44f24fb` | Fix the save, observation and publish cases before measurement. |
| `b6e903c` | Repeat an installed change across eight service boundaries with a person and an agent under both protocols. |
| `66e3ed8` | Preserve full-delay results, separately count service work and check the final effects. |

### Revision 1.12

| Checkpoint | Change and reason |
|---|---|
| `6f5ebf9` | Publish the service observations and the offline recovery exercise for 1.11. |
| `33a36a2` | Specify observations, counterexamples and the comparison with existing products. |
| `fb2f03c` | Add the private catalog review and directional checks. |
| `b301ac6` | Compare eleven catalogs through the installed CLI and library and retain totals across runtimes. |

### Message recovery on 1.12

This amendment adds a local `demo:inbox` to new Field Notes projects. Existing installations keep their contract and permissions. To adopt, copy `src/mailbox.ts`, confirm that the authorized source can mark separately and test with a disposable local store. Stop and reconcile the old reader before allowing another to process its backlog. On rollback, preserve markers and local effects through the redelivery horizon. A reader that ignores existing markers can repeat committed work.

| Checkpoint | Change and reason |
|---|---|
| `0c11926` | Publish the migration guide and caller-view exercise for 1.12. |
| `27d6da0` | Specify the consuming read and two independent acknowledgment channels. |
| `b66c60e` | Recheck the 54 placement windows against independently rebuilt inputs on both runtimes. |
| `9286c54` | Review the two Messaging declarations and record what a second observation can recover. |
| `09d42d4` | Demonstrate a single local commit across interruption, restart and overlapping readers. |

### Revision 1.13

27 December 2026. The measurements separate logical placement, requests reaching an owner and the time to return one tool result. Changing a measurement never switches the default transport.

| Checkpoint | Change and reason |
|---|---|
| `d7a05e6` | Complete the inbox recovery amendment on 1.12. |
| `61ef139`, `4c1df89`, `904255a` | Define paired reads and count record and principal contacts in opposite orders. |
| `8747fa4`, `e0ed07a`, `30d3ad1` | Set the exact pairing objective, verify it independently and replay moves on small and million-person inputs. |
| `67df5b8`, `0b24687` | Specify the limits on sharing one private request and measure overlap by destination and workspace. |
| `3d6d3dc` | Compare a billion distinct workspace keys and price the busiest cell. |
| `dafb59c`, `02d7d0f`, `a8bb247` | Bind each group, declare the service comparison, implement the private adapters and test individual refusal and cancellation. |
| `fb6e883`, `65b24a1` | Replay installed Field Notes calls and reconcile decisions, bytes and request counts with independent bounds. |
| `1bf80eb` | Check the optional inbox module in the full project and keep the smaller project independent. |

### Revision 1.14

27 December 2026. A single-record control exposed three fields to the model. The new option shares one. An overlapping recovery control exposed duplicate terminal accounting. The new transaction applies to ordinary and projected resident calls.

| Checkpoint | Change and reason |
|---|---|
| `37125ec` | Complete 1.13 with the installed directory comparisons. |
| `85b1ed6`, `9d61598` | Define the installed read study and run the ordinary resident control. |
| `c3c5930`, `7d3c3e9` | Give the caller a read key and comparison and bind the private resident port. |
| `3d1a1f2`, `ea99706` | Specify overlapping recovery, then reproduce duplicated local decisions. |
| `79abf50`, `18b9f28` | Apply one conditional settlement on each store. Requeue only eligible wakes in that settlement. |
| `1b0c80e`, `c226baa`, `d79eb12` | Trace disclosure, refusals and two further timing cases through both revisions. |
| `ac58c68`, `f816a00` | Exercise the installed caller and recount every retained resident comparison. |
| `f9d6246`, `de05659` | Check the private selection and compile the public guide example on an installed app. |

### Revision 1.15

| Primary checkpoint | Evidence and change |
|---|---|
| `f922554`, `96b5b30` | Define independent setup and preserve four failures after moving a shared starter. |
| `cb4c41f`, `9c7b60b` | Use the installed generator in the kit, carry the six archives and verify the reviewed files and CI consumer. |
| `8803fad` | Compare two locations and runtimes, count the offline cost and check the packed API. |
| `bec85fc` | Complete both installed paired censuses and verify the independently priced placement. |

### Revision 1.16

| Primary checkpoint | Evidence and change |
|---|---|
| `b7c17db`, `8f3a2db` | Register the filter and cost comparisons, then capture the previous queue on two Node releases and local D1. |
| `801511b` | Add the contract helper, partial indexes, guarded fallback, queue use and per-endpoint regression test. |
| `bbf4ff4` | Compare the installed contract and six SQL alternatives, then reconstruct the expected recipients of every case independently. |

### Revision 1.17

| Primary checkpoint | Evidence and change |
|---|---|
| `c678b3f` | Register the two-layout comparison and boundary conditions. |
| `616d374` | Add the interval, conflict checker, joint assignment and shared bounded circulation. |
| `26c34c9` | Replay both installed packages, independent assignment masks, single losses and a minimum change construction. |

### Revision 1.18

| Primary checkpoint | Evidence and change |
|---|---|
| `c2e1ef4`, `72c75e3` | Record the repeated offer and last-place controls. Four mixed fixtures are superseded below. |
| `cfc5ea6` | Fence sends, probes, replay and terminal mutations. Add the ordered lookup, measured waiting count and transaction tests. |
| `87ae5cf` | Correct the numeric fixture identifiers. Recheck all queue outcomes independently. Switch Workers with messages in progress and drive a signed inbox on disk. |

### Revision 1.19

| Primary checkpoint | Evidence and change |
|---|---|
| `38a8371`, `fd32459`, `ed269e0` | Reproduce immediate delivery before key retention and a 51st subscription. Specify the reinstall tests. |
| `16e9138`, `9b470e7` | Stamp a return to active in Accounts. Carry the reference to trusted readers. Define the database populations. |
| `c800c13`, `a3b3efc` | Isolate preparations, add an installed caller and replay first contact through the local Worker. |
| `789e13d`, `b399a0c`, `562f723` | Keep delayed decisions within a lifetime. Check each staged send and measure the cost of reclaiming predecessor positions. |

### Revision 1.20

| Primary checkpoint | Evidence and change |
|---|---|
| `b8d1b5a`, `2267f16` | Specify independent files, renewal and the peak population before the installed test. |
| `1e59e03`, `27d01be`, `9ef1277` | Separate stop, copy, retirement and activation. Reconstruct all rows and costs with the original 32-row messages. |
| `e4eb34e`, `615740c`, `e24c470` | Specify process failures. Group windows and check each reused tuple inside its local write. Compare all peak records again. |
| `b30b255`, `4415663` | Interrupt three real storage processes and replay agent and person receipts. Extract five wire schemas and validate disjoint byte totals. |
| `977af76`, `6ddba08` | Model two attempts and verify safety and conditional progress. Retain package comparisons and independent traffic reconstruction. |

### Revision 1.21

| Primary checkpoint | Evidence and change |
|---|---|
| `bf04897`, `c1d6bd7` | Define the overlap question and test the first shared observation against independent reads. |
| `611bd2a`, `bcbd1fc`, `70a71f3` | Compare installed readers, protect denied callers during a failed load and separate the queue import from the default server. |
| `76b97c1`, `b2509f3`, `d0dce92` | Check Accounts and both gateway profiles. Reproduce and repair the bound resident call. |
| `f9522f9` | Retain overlap, timing, compatibility and independent scheduling checks. |

### Revision 1.22

| Primary checkpoint | Evidence and change |
|---|---|
| `d7d346e`, `fb87b43` | Reproduce the missing attachment audience and restore the authorized machine grant. |
| `362105c`, `7797ad7`, `93d3ac7` | Implement the optional backend client, exercise empty and interrupted uploads and adopt it in Candor. |
| `ad13d9a`, `fc9714a` | Check the installed export and a product and Drive running in separate native Workers. |
| `ed0c874`, `8440ecb` | Reproduce premature reuse of a busy ticket. Keep its bounded place through transport settlement. |
| `279d2a2`, `837cfb6` | Reconstruct generated input, request counts and checksums on both runtimes. Set the local storage trial before running it. |
| `dcf39e0` | Drive all 640 parts through a local Worker and verify the whole download after two dropped replies. |

### Revision 1.23

| Primary checkpoint | Evidence and change |
|---|---|
| `9f97ca0`, `204c96f` | Separate observation from repeat submission. Check the current budget and distinguish two captures with the same price. |
| `4b80a77`, `c985c14` | Bind the saved request to a product grant. Preserve unfinished resident steps through restart and keep them out of automatic retry. |
| `0186316`, `05602d9` | Register and measure point reads, full ledger walks and the effects of concentration at three million-job layouts. |
| `e17644b` | Compare 43 schemas and 17 request and response pairs with an independent implementation. |
| `b556abd` | Exercise concurrent clients in two local Workers with four app installations and two wallets. |
| `c5f88e9`, `adcd92d` | Register the admission test. Compare 28 schedules on both installed runtimes with independent time bounds. |

### Revision 1.24

| Primary checkpoint | Evidence and change |
|---|---|
| `0e4332f` | Record the two original counter failures and the checks for work, capacity and timing. |
| `66a69aa` | Retain active keys, carry exact fractions and decide the whole batch before updating the index. |
| `f817038` | Check shared limits, refusal time and a fresh object in the local Worker runtime. |
| `9256230` | Retain original controls and compare both installed runtimes with integer work, reachable decisions and index access counts. |
| `f37b776` | Compile the example in the application protocol and run the exact checks in the packed consumer. |

### Revision 1.25

| Primary checkpoint | Evidence and change |
|---|---|
| `c4c190e` | Reconcile HTTPS URI templates with generated schemas and test runtime policy. |
| `8263e7a`, `02f4c41` | Update the optional Python gateway and platform HTTP dependencies, then align workspace test tooling. |
| `e24e07c`, `c1a1e44`, `3bc1e3e`, `4b343f9` | Check scope names, constrain token and manifest handling and exercise service clients against platform handlers. |
| `348cb04`, `95582d1` | Add the stateful application profile and distinct catalog views. |
| `219cfa0`, `7bc452b` | Check dispatch authority on every typed agent call and retire signing keys in the Python verifier. |
| `9e20963`, `8b0fe8c`, `43ccc5b` | Retain versioned measurements, validate declaration output and require clean release inventories. |
| `3fe0028`, `117c5fd`, `c3ea86b` | Constrain token replies and gateway dependencies, then check signing snapshots during cross-language calls. |
| `7f9c76e`, `ab067f1`, `53d9db0` | Constrain production writes and review requirements. Separate agent registry notices from token revocation. |
| `a462b5c`, `e13feb6`, `860b374` | Check response sources on Workers and browsers, exercise installed client profiles and compare registration routes offline. |
| `8e56f55`, `b74b820`, `90eb670`, `a7df1f9` | Exercise grant narrowing against a persisted record, separate client and issuer refusals and freeze public inventories. |
| `e937663`, `05b10f3`, `89495fb`, `5cb67e3` | Update build tooling, compare constrained type parameters and bind key retirement to trusted issuer configuration. |
| `48bb577`, `cb2b276` | Apply the record name limit to schemas and agents. Verify canonical UTF-8 delivery bytes, clocks and signature fields. |
| `ffd1be1`, `f7171bb` | Pin the optional guide toolchain. Capture each delivery effect before a session check can record activity. |
| `5570141`, `5f887d5` | Update the review evidence and retain the helper declaration digest. |
| `5777ab1` | Bind qualified invocations to the product request. Guard labels and keys through mixed gateway releases. |
| `5d55370` | Separate approval observation from execution. Bind service response checks to a deadline and persist unconfirmed outcomes. |
| `9943da3`, `e3c60c9` | Check grant, descriptor and installation continuity, couple both undo routes and recover reports after the journal closes. |
| `3151ec2`, `8cba57d` | Exercise bounded alarm recovery in a local Worker, check the two concurrent protocols and account for retained session bytes. |
| `55d1ff4`, `2291a91` | Record the service request and approval interfaces. Separate catalog refusals from uncertain outcomes. |
| `8b377c9`, `7dc81e9`, `7643ab6` | Require live authority for observations and journal recovery. Check renewed agent credentials, vetoes, and stale human sessions. |

## Graduation criteria

**Proposed decision for v1.25** — use the kit for isolated development and require [review evidence](assurance.md) before a pilot. External distribution still needs an independent product, a supported release channel and operating evidence.

| Decision | Evidence already available | What the team still needs |
|---|---|---|
| Can a developer build a product? | [Job Desk](first-read.md) reads an existing record. [Field Notes](quickstart.md) changes one and recovers its receipt. Both install offline. | Have a team outside the SDK implementation build from the packs. Record its time to a first permitted call, the issues it hit and the code it had to write outside the SDK. |
| Who can act? | A person, an agent and a product have distinct grants. The tests cover changes in membership, agent authority and installation. | Have the product and platform owners approve the actual catalog, side effects and authority boundaries. Rehearse withdrawal during a long operation. |
| Can a change be reversed? | The [compatibility study](evidence/compatibility-counter.json) and recovery tests exercise prior builds, interruption and incomplete results. | Rehearse mixed readers, a lost reply and a rollback with unresolved work on the target service versions. Assign each outstanding effect to a recovery owner. |
| What survives deletion? | The [operations guide](operations.md) separates current access, receipt retention, recovery and erasure. | Demonstrate erasure on the chosen product, replicas, backups, logs and any downstream stores. Record retention and restore behavior. |
| Where does growth stop? | [Measurements](verification.md) cover a billion synthetic placements, exact record movement, concentrated demand and local failure trials. | Measure sustained throughput, latency, regional loss, overload, recovery time and cost on the intended deployment. Name an operator for each shared limit and publish the objectives. |
| How will others install and upgrade? | Three version-matched npm archives, a Python wheel, public inventories, schemas and replayable fixtures are available for review. | Resolve the registry owner and publishing identity, approve distribution terms, attest released bytes and define support and deprecation windows. Test an upgrade from the first supported release. |

Record the decision, exact source revision, package digests, applicable service migrations, observations and unresolved questions together. Preserve failures and the earlier interpretation. A new claim should identify which measurement or product requirement changed it.
