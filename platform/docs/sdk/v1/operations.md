# Pilot and operations

[Architecture](README.md) · [Protocol](protocol.md) · [Geometry](geometry.md) · [Version policy](versions.md)

**Decision for v1.25** — use isolated local development. Complete the [security review](assurance.md) and get separate approval for a bounded pilot. No hosted app or organizational grant comes with the SDK. The example uses a test issuer, example domains, test grants and synthetic data. Replace all of them before an installation.

## Minimum deployment

Start with a single Web Request/Response service, a dedicated SQLite owner, a protected credential store and a scheduler that survives process failure. One single-record change needs no cluster lookup. Grow past this configuration only when measurement or fault isolation calls for it.

| Responsibility | Smallest useful implementation | Before adding owners |
|---|---|---|
| Installations and sessions | Commit the verified grant in the owner transaction store. Set an opaque server session after verifying the callback and current membership. | Separate an authoritative installation directory from its short-lived observations. Bound withdrawal lag and monitor clock drift. |
| People and agents | Explicitly enroll verified members and admit only currently authorized agents. Recheck product and record access synchronously. | Choose colocated authorization or the [optional partitioned directory](protocol.md). Keep one exact identity and deny stale or unknown grants. |
| Writes | Single dedicated SQLite file with backups, a connection busy timeout chosen for the deadline, durable commits and capacity monitoring. | One fenced writer for each exact record. Maintain authoritative private writer bindings by home or exact interval. Never choose another owner because the first is slow. |
| Applications | Serve the declared manifest, HTTPS callback, tool endpoint and signed webhook endpoints. Keep private operations inaccessible from this router. | Use `routeApp` only with private bindings. A downstream `serveApp` must compare `owns` with the runtime binding's identity. Both services verify credentials and current authority. |
| Delivery | Per-owner scheduled publication, erasure and reconciliation. Persist subscription bindings and dead letters. | Stagger work, cap concurrent drains, isolate critical control traffic and ensure every owner with pending work has a durable wake. |
| Caller state | Persist `commitLog` in a private transactional store shared by processes for the same workflow. | Route attempts by their full caller scope. Keep independent erasure and recovery paths. Never let a public caller select another caller's log. |
| Changes | Keep a reviewed code version, storage schema version, active configuration and restore plan. | Retain the authorized, versioned layout at one control owner. Roll out to the fleet independently of the record path. |

`memoryStore` is an offline fixture with default limits of 10,000 rows and 16 MiB of key, value and queue payloads. Its snapshots can reveal **all** data. Use `sqliteStore` for a dedicated `node:sqlite` or compatible synchronous connection. It takes `BEGIN IMMEDIATE` before local reads, including the current grant. Busy waiting blocks the owning JS thread. Measure contention and keep unrelated event loops separate. For a SQLite-backed Durable Object, `durableObjectStore` uses the host's `transactionSync`. The host still supplies alarms, backups, secrets, private service authentication and refresh.

### Read an existing job

A [single read](first-read.md) can use the existing product owner. It needs an installation, verified workspace identities, a local source of current permission, signed access subscriptions and product erasure. It needs no publisher, save receipt, migration of job rows or separate queue. Document where the product can check the active installation, principal, product rights and exact source row in one serializable observation. If the answer crosses stores, resolve that ownership boundary before launch. Stop reads on stale access or an inconsistent binding. Use separate alarms for ordinary absence, changes in permission and service errors. Never log the raw row or the bearer.

For [overlapping reads of one job](reads.md), measure per-owner demand by the exact key inside a controlled study. Do not export the key in metrics. Compare source work and refusal rates under the same admission limits, including one quiet workspace and one busy job. Enable grouping only where the product returns an identical public view to all authorized callers. Test the full resident and human paths together. Avoid pausing writers for long groups. To revert, stop new traffic to the instance, close its read queue and resume the direct handler with the same stored grant.

### Keep a quota together through a split

Suppose a workspace allows 20 status reads per minute. Creating a second record owner with its own copy of the allowance would permit 40 at once. Keep this decision upstream. Derive the subject and scope from verified identity. Route both limits to the same `RateLimiter`, including calls made by an agent. Only after a grant should the app consume a concurrency slot or join a group of simultaneous readers.

1. Start locally with `memoryLimiter`. Create it once per process. The memory adapter shares one table across scopes, so each key must include its full identity. Use the [compiled example](protocol.md) to check a separate person and agent with the same local label.
2. When multiple isolates serve the product, bind `durableObjectLimiter` and re-export `RateLimitCounter`. Route one workspace's decision to the same object through a move or rollout. Verify this on the actual service binding. Each object keeps its own counters in memory. A new instance starts full. A deployment, crash or eviction can restore an allowance early.
3. Price the number of simultaneously active keys for that authority. At the default 50,000 places, one shared limit and one principal limit per caller leave 49,999 distinct active callers for one class. Additional classes consume more places. A key remains active until its last charge fully refills. Size the process for the [storage and index overhead](verification.md) as well as key bytes. Never log raw keys.
4. A 429 means a capacity or quota decision. Respect the retry delay, then check current authority. Do not move to another scope or resubmit an uncertain write. A rejected promise is an availability failure. Retain the product's explicit outage policy. ADR 0023 separates unauthenticated and authenticated routes. A limiter alone cannot enforce a contractual spend cap.
5. Keep each multi-key decision on one owner. If a workspace needs more active keys, measure an adequately provisioned owner or design an explicit division of its allowance with conservation and recovery tests. Unrelated workspaces can already use separate owners. Moving record homes does not divide the allowance.

### Storage contract

Implement `AtomicStore` only on a synchronous, serializable owner. Never make network calls, perform external side effects or return a Promise inside the callback. A throw must roll back all operations. The adapter should invalidate captured handles at return. UTF-8 keys are nonempty, at most 4,096 bytes. Values are at most 256 KiB. All times in `Schedule` are nonnegative safe integer epoch milliseconds. A row has zero or one schedule. Overwriting without a schedule removes the old one. `due` returns 1–500 results at most, ordered by time then binary UTF-8 key, strictly after its optional cursor. Test ties across supplementary Unicode characters.

The SQLite implementation stores rows in `admetos_sdk_v1` with a partial index on `(queue, at, k)`. JSON array keys beginning with `["admetos",1,…]` are reserved. Use a separate product prefix such as `app/`. A scheduled row can represent a pending event, a dead letter, a pending sign-in, an erasure job or a receipt index. Count by queue purpose. A count of all scheduled rows is not an event backlog.

## Before charging a wallet

1. Test [application metering](meter.md) against an isolated Billing service with synthetic funds and external payments disabled. Register and install one product. Check ordinary machine authorization, permission loss, a private receipt, a late arrival and a closed hold. Keep the ledger and top-up scopes out of the product worker.
2. Protect one journal per product operation. Bind price version, unit, purpose, acting principal, installation lifetime and dispatch claim before any send. Make a change of intent a separate decision. Track replies with low-cardinality outcomes. Never log plans, descriptions, bearers or raw ledger data.
3. Keep a review queue for pending sends, conflicting keys, indeterminate provider work, unresolved charges and holds approaching expiry. Name an owner per workspace. Alert before the expiry margin is used up. Check the original provider and Billing evidence independently. A positive charge says nothing about the success of provider work. A missing charge can arrive later.
4. Set admission limits per workspace and app. Separate fresh work from recovery. Track the oldest pending receipt, remaining TTL, throttle time, journal backlog and reconciliation lag. Respect `Retry-After`. The verified request limiter can fail open on counter failure. Budget enforcement stays in the wallet transaction. Never depend on rate limits for authorization.
5. To stop, disable new pricing decisions, freeze provider dispatch and keep a compatible reader for old plans. Account for submitted commands before releasing reservations. Drain or reconcile all resident checkpoints before installing code unaware of them. A reversal belongs to the established operator process.

## Before attaching product files

1. Test [Drive](attachments.md) with a confidential product in an isolated workspace. Re-register older clients that lack the Drive link. Verify the app id, exact resource, one scope, granted installation and effect of removing that installation. Keep the file workflow and access decisions inside the product.
2. Measure preparation reads separately from actual transfers. Limit active preparations, reservations, changes, status calls and streams at the host across processes. The SDK's per-client bound applies to advance and cancel only. Track open reservations, reserved bytes, unknown opening outcomes, time to completion, held scans, superseded versions and recovery by category. Omit file names, URLs, stable user identifiers, source bytes, secrets and ticket bodies from metrics.
3. Store the source immutably and privately for as long as a retry is allowed. Run a single durable driver per reservation. Test lost replies, short reads, denied content, canceled clients and a transport ignoring abort. Review pending and orphaned uploads with the Drive operator. Preserve evidence of the original report decision. Deletion or replacement needs a separate authorization.
4. To stop, refuse new uploads, withdraw the product workflow and close or reconcile in-flight transfers. Account for issued tokens and tickets through expiry. Remove the grant and client link as appropriate. Reconcile existing records before a reinstall. An older SDK cannot resume a managed reservation. Keep its compatible reader in the authorized recovery process until reconciliation is complete.

## Installation checklist

1. **Set ownership.** Name the service operator, policy approver, data rights owner and escalation path. Record the supported users, peak workload, data categories and largest individual record. Choose a deployment and an isolated test tenant.
2. **Review the manifest.** Pin product id, domain, callbacks, object URLs, scopes, agent tool subset, effects, targets, compensation, webhook filters and publisher identity. Compare emitted discovery with the served catalog. Test normal and unknown tools from an installed workspace. Do not request first-party treatment for an external app.
3. **Register and bind.** An authorized platform operator registers the app with Accounts. A workspace owner or admin installs it. Read actual grants from an authorized source. Use `install` with the current revision. Use [prepared delivery](registration.md) where supported. Persist each subscription secret bound to its workspace, filter, endpoint and application-local installation lifetime. Rotate after every reinstall. Do not use a bearer as enrollment evidence by itself.
4. **Complete sign-in.** Review the [generated web routes](web.md) or implement an equivalent host policy. Keep secrets, PKCE verifier, state records, tokens, pending attempts and sessions on the server. Verify the exact callback, issuer, workspace, session and role. Enforce session expiry, request origin checks, CSRF protection, local logout and replay-safe back-channel logout. Consume signing-key retirement and invalidate the verifier's cached key material. Use the existing platform rate limiter ahead of costly verification and body handling.
5. **Set agent boundaries.** Provision identities through the existing authority. Bind an agent to a workspace, target set and budget. Require a trusted host rule for `openAgentTurn` or `openModelTurn`. For a model, review the exact fields and nested data reaching the provider. Check retention, spending limits and the behavior on provider timeout. Carry untrusted input from messages, memory and tool returns. An application cannot authorize itself by holding a registry reference, policy receipt or approval id.
6. **Install withdrawal and erasure controls.** Deliver the declared Accounts events. Reconcile membership, team, agent, installation, key and organization state from the authority after any gap. Record the last current observation. Deny new work while its freshness is uncertain. Verify access closes at every active binding before expanding the pilot.
7. **Exercise the service.** Save as a person and an agent, lose the reply, look up the receipt after restart, redeliver the event, remove a member, withdraw an agent, erase a test person, remove and reinstall the app, then restore from a backup in isolation. Verify the old credentials, receipts, subscriptions and private bindings cannot resume work.
8. **Set a go/no-go rule.** Require successful packed-consumer tests, critical service drills, a reviewed rollback path, production-representative measurements and explicit operator approval for the chosen traffic ceiling. Halt expansion on an authority gap, duplicate effect, recovery discrepancy or exhausted error budget.

### Roll out one resident read

The public [agent read](residents.md) can be deployed by an app. The following applies to the private Admetos resident runtime, including ordinary calls on its older gateway port.

1. Inventory stores, writers and current `running` turns. Stop new wakes, timers and host workers for one owner. Drain in-flight work or reconcile it under the current host. Preserve resident, turn, effect, alarm and pending wake rows together. Confirm the wallet expires abandoned holds and the operator can identify a capture by its original key.
2. Update every writer on that owner to the transactional interface. On Workers, the trace context needs `nodejs_als` or full Node compatibility. Test the binding with the target compatibility date. Never mix writer versions on a resident. A predecessor with an outstanding turn can require a scan of earlier effect entries on recovery. Budget time for it.
3. Test normal service and lease expiry with a stopped caller first. Review its one claim, one active effect, local charge, final decision and publication record separately. Resolve missing or stale rows with the owner. Never clear a sending marker manually to make a retry possible.
4. Enable the selected gateway for one explicitly configured identity only. Confirm the exact provider fields and approval handling for that app. Recheck permission on every call. Measure observed gateway and product work separately from catalog checks. Record aggregate outcomes, late replies, pending holds, unconfirmed releases, reconciliations and the oldest running turn. Exclude message contents, tokens, operation keys and identity values from metric labels.
5. To disable, pause the resident and let work settle. Keep the updated store and host. Returning to the general gateway can increase visibility and must be a separate reviewed decision. For a binary rollback, quiesce, snapshot and demonstrate reader and writer compatibility on a private copy with no active turns or pending effects. Reconcile wallet use and external messages before resuming. Restoring a snapshot cannot undo external actions.

### Roll out the Python caller

Start with a read-only selection. Pin the [wheel, generated module and reviewed release](python.md). Use an agent granted the minimum current access. Check resource limits, current signing keys, revocation behavior and how a failed provider behaves. Measure setup time separately from application time. Each selected name adds a descriptor call. Never relax a mismatch to keep an agent running.

Before writes, provide one recoverable private journal on the caller machine. Record its data owner, mount, backup, retention and incident policy. Test process death before dispatch, after a service commit and after a hold. A local SQLite transaction prevents a competing local host with that same log from acquiring a second first-send claim. It cannot arbitrate independent machines, logs or stale snapshots. Keep one owner for submission or first design an equivalent shared authority.

Track counts for each category including `observe`, `conflict`, `discrepancy`, `indeterminate` and `storage_busy`. Keep operation identifiers, raw prompts, inputs, receipts, holds and tokens out of metric labels. On migration, withdraw the old sender, confirm the exact journal and latest durable state on the new machine, verify reading prior and held claims and only then admit new submissions. On uncertain storage, stop both hosts. Preserve evidence and ask the service owner to reconcile. A rollback must preserve the journal and the ability to read v2 holds.

The private Python distribution has no public publishing workflow. Before any external distribution, settle namespace ownership, licence, signing, dependency policy and support windows with the platform team. Review the private classifier as part of that separate release decision.

### Roll out workspace discovery

1. Confirm the migration history on the target branch. `apps/accounts/migrations/0019_mcp_catalog.sql` adds an index on registered software and application type. The launch branch also has `0018_platform_access.sql`. Follow the service's normal migration order. Review D1 index-build cost and the maintenance window separately. The local tests use SQLite.
2. Apply the index before relying on lookup cost. Existing readers can use it. Deploy the Accounts reader and compare the complete inventory with known active grants, including a product beyond position 100. As both a person and a separately enrolled agent, check that `GET /mcp/apps?app=<id>` gives exactly the matching subset. Include an installation just withdrawn.
3. Deploy the gateway. Check full discovery, an ordinary description and a [page comparison](discovery.md) through the same route. Verify the capability on each running version before requiring it. Check that current policy can refuse an action even when the cached description matches.
4. Enable page checks on one reviewed workflow. Monitor call limits, setup duration, descriptor mismatches, unsupported peers and incomplete lists. The gateway can reuse a downstream list for 30 seconds. A full inventory still returns all visible products and makes no snapshot guarantee across chunks.

To roll back, pause workflows requiring the extension before removing gateway support. Keep checks in place when they guard an operation. An intentional switch to individual descriptions requires review of mixed releases. Returning to an older Accounts reader can hide later installations again. The added index can stay during a code rollback.

### Run a held edit

Deploy the gateway's [status endpoint](approvals.md) before the host. Drain earlier hosts sharing a caller store. Keep the ability to read version 2 rows when rolling back. Use one durable log for a workflow and preserve erasure and backup coverage. Confirm that every gateway instance routes `/<slug>/approvals/<handle>/record` without dropping the suffix. Disable shared caching and avoid recording handles or operation keys in request logs.

Track counts by reason, age of outstanding holds, time between approval and host review, refused attempts, indeterminate outcomes and time to receipt confirmation. Keep identities and arguments out of metric labels. If a write stays uncertain, stop automated execution, retain the caller log, read the authenticated receipt and reconcile the exact decision with the gateway and app operators. A rollback does not release a reservation. An operator must resolve missing evidence, withdrawn permission, partial restoration or a missing caller store before starting any replacement workflow.

### Roll out the shared Graph

Readers and publishers can adopt the [shared record profile](shared.md) independently. Prepare the Events database even if initially testing reads alone. The updated ordinary publisher checks the new ownership column.

1. **Prepare the bus.** Rehearse a restore, capacity and migration time with representative data. Apply `0014_record_views.sql` to add the position index, triggers and ownership columns. Then apply `0015_graph_aliases.sql` for reverse lookups. Compare the new and old plans, storage growth, load during index creation and room for retries. The reverse index is optional for correctness.
2. **Replace all writers.** Upgrade every Events writer that can change an object's card or links, including maintenance and replay paths. A legacy writer can still replace an adopted card. Before enabling a new publisher, check both endpoint version orders, ordinary subjects and that only `/v1/record-views` accepts the marker. A 404, 422 or malformed acknowledgement needs investigation. Never re-send a view as an ordinary event.
3. **Check read behavior.** Deploy Accounts' live agent grant check, Events' visible identity walk and the gateway's labelled reader. Confirm that removing the last agent grant blocks a new exchange. Allow for existing credentials until expiration. Exercise hidden and bare names, a hidden bridge, a busy record, a page continuation, a truncated brief, an unavailable label store and a response over budget. Keep the ordinary full endpoints working while versions overlap. A new gateway can accept the old full response only within its byte ceiling.
4. **Select a publication.** Document the retention basis, event types, downstream recipients and every public field. Choose a new subject or migrate the entire subject with its history and pending changes. Complete or reconcile old work before switching. Provision an authorized publisher and a product-level withdrawal procedure. Adding `events:read` to a manifest requires separate installation and agent review.
5. **Preserve order.** The private `view` position is keyed by workspace and subject across installations. Include it in the record owner's backup, move and repair. New clients must read old record rows. All owners must understand view rows and the scheduled queue. Stop if a revision is missing or a replay conflicts. A stale restore must not reuse an old number.
6. **Operate and withdraw.** Monitor conflict and refusal counts, oldest pending and dead entry age, delivery lag, projected response sizes, SQL work, cut flags and host refusals. On a permissions incident stop reads and sends at the authority. Reconcile subscribers independently. A delayed deletion cannot retract previous deliveries. To withdraw the feature, pause writers, preserve revisions and retain the upgraded bus and recovery paths. Reverting an adopted subject to legacy ownership requires its own reviewed migration.

See [local measurements](graph-checks.md) for adverse cases. Profile the actual graph sizes and publication volume. A split at a product's owner does not distribute work inside the event log or the Graph database.

### Roll out pull consumers

1. Rehearse the upgrade on copies. Preserve the log, pending rows, positions, active leases, dead letters, receipts and audit. Disable **all** writers of pull state during the transition, including old clients of name-only routes and background jobs. A process running the old store code cannot invalidate a later writer's position token.
2. Apply Events migrations `0016_pull_positions.sql` and `0017_event_topics.sql` in order on top of 0015. Confirm the two new columns, defaults for existing positions, `pull_active` and `pull_topic` with the real database and its query plans. Budget for building the log index and its ongoing writes. The missing-index fallback avoids recursive sorts, but the ordinary log can still be costly. A missing required migration is a rollout failure.
3. Use the updated service on every writer. Check a lease from before the change, prior pending and replay work, the first new lease, split settlements and name reuse. A pre-upgrade lease can be settled after the change. Keep rollback data. A rollback needs another drain and reconciliation of outstanding work. Never let two generations of writer race or restore an older floor over later effects.
4. Deploy the Accounts readers and administration pages before accepting `events.consumes`. Compare registry, effective service grant and installation. New form comparisons cover the observed declarations. A 409 requires renewed review. Refresh the local projection on each owner. Neither discovery nor an unexpired machine token is sufficient authority.
5. Approve and pin each [worker position](consumers.md). Start with a small batch, a dedicated store and one scheduler. Observe pull contention, leased and delayed counts, oldest unresolved age, settlement uncertainty, local withdrawal, conflicts, dead letters and cost per committed event. Account separately for logs, selection, active leases and replay. Limit idle polls and the total number of workers. The ordinary workspace quotas still apply.

For a webhook migration, use the same event identity and local inbox on both paths throughout the overlap. Confirm delivery under the new grant. Turn off the earlier channel only after checking gaps, old outstanding work and the product's recovery horizon. The API for removing a position also clears pending and failed work. A new position at the head would skip its backlog.

### Upgrade webhook selection

1. On a database copy after migrations 0016 and 0017, rehearse `0018_webhook_selection.sql`. Measure index build time, additional pages and the cost of adding and disabling a subscription. Check both partial indexes, `subscription_filter` and `subscription_filter_final`. The script adds no columns and rewrites no endpoint secrets.
2. Use the updated worker with its matching contracts package. Compare [queue outcomes](webhooks.md) for a permitted app, restricted type, revoked grant, paused endpoint and removal notice. Confirm both the active and final query plans. Watch selection reads, number of matching endpoints, directory calls, queue delay, retries and dead letters separately.
3. For a missing required index, the first statement fails and the worker retries once with a statement that leaves index choice to SQLite. Other database errors still reach ordinary retry handling. Install both indexes before rollout to avoid the extra attempts. A persisted unknown event shape uses the original forward comparison.
4. If the behavior changes, roll the worker back first. The previous worker can read the same tables with both indexes present. Keep the rows, grants, hold queues, disabled history and migration ledger intact. Retire either index only after reviewing all readers. Avoid using a benchmark result as a production threshold.

### Upgrade webhook admission

Events `0019_delivery_claim.sql` adds three nullable columns, one index and three triggers. Roll forward on a restored copy first. The script in [verification](verification.md) migrates an active delivery, one waiting behind it and a probe already in the queue.

1. **Measure the copy.** Check the database size, spare pages, time to build `held_delivery_order` and write costs under the previous Worker. For 1,024 empty destinations local D1 reported 6,144 writes before the migration, 10,240 during this interval and 5,131 under the new code. Keep this interval short. Stop if the migration, additional storage or write amplification exceeds the cell's budget.
2. **Plan a single writer generation.** Include queue consumers, dead-letter consumers, delivery management routes and cron. Pause intake to those handlers and let old invocations finish. Keep durable queue messages. Preserve event outboxes, retry schedules, signing keys and dead letters. Set a restore point. An earlier release ignores private claims and cannot safely settle new work.
3. **Apply 0019 after 0018.** Check `held_deliveries.delivery_claim`, `subscriptions.probe_claim`, `subscriptions.delivery_waiting`, `held_delivery_order` and the `delivery_waiting_enter`, `_leave` and `_move` triggers. A null waiting count means the worker must count actual rows until the next waiting transition. Do not assign zero to unknown counts. Do not use replace-on-conflict for these queue rows.
4. **Activate and sample.** Enable one generation of the new handlers. Rehearse a valid subscription with no backlog, a paused subscription, an unmarked retry and an expired dispatch. Check that a successful probe actually resumes its subscription. D1 can count a trigger's write in `meta.changes`. Check for drift with a bounded sample of subscription ids. Run this query with one trusted workspace and subscription at a time.

```sql
SELECT s.delivery_waiting AS measured,
       count(h.seq) FILTER (WHERE h.inflight_at IS NULL) AS waiting,
       count(h.inflight_at) AS active
FROM subscriptions s LEFT JOIN held_deliveries h
  ON h.orgid = s.orgid AND h.subscription_id = s.id
WHERE s.orgid = ?1 AND s.id = ?2
GROUP BY s.orgid, s.id
```

5. **Watch the slow path.** A non-null count must match. If it differs, fence the affected writers, inspect the trigger definitions and queue, then invalidate the cached count with `NULL` after correcting the cause. Monitor the age of the oldest waiting entry, dead letters, unconfirmed sends, retries, grant-directory errors, binding limits and the cost of the scheduled sweep. A slot becomes stale after an hour. A sweep can release at most 100 subscriptions per tick and examine up to 500 expiry victims. Finding them can scan additional rows. The local tests establish no maximum sustainable arrival rate.
6. **Roll back under a fence.** Stop new sends, finish or account for every new claim and outstanding probe, and reconcile retries and audit rows. Keep the added schema for older code. Do not rely on an old handler to honor a new generation marker. Restore new code before resuming normal service if the earlier replay, overflow or stale-completion behavior would be unsafe. A database restore also needs a plan for every later write and any webhook that has already reached an app.

### Roll out prepared delivery

1. **Expand storage.** Back up Accounts and Events. Rehearse Accounts `0021` and Events `0020` on copies after each service's previous migrations. Check default generation 1, the activation trigger, the partial live index, the separate preparation table, both expiry indexes and the cost of index construction. Existing subscriptions have a null installation reference. Leave registration traffic on its current path.
2. **Ship readers.** Upgrade the consumers of Accounts grants, machine tokens and removal notices, including any closed-schema parsers. Update **every** Events HTTP, queue, timer, retry, cleanup and purge process before allowing any app to prepare a registration. Test immediate and pending rows together. An old queue worker can treat a generation-bound row as an ordinary subscription. An old writer can still exceed fifty positions.
3. **Upgrade authorities.** Deploy Accounts issuance, the directory and removal writers. Exercise a live refresh and an uninstall followed by immediate reinstall. Compare token and directory references. The id stays the same, the generation advances once. Check a stale administrative decision, a queued delivery and two delayed final notices. Let credentials issued by an earlier version expire or replace them.
4. **Update app readers before producers.** Upgrade all lifecycle readers, including persisted rows, snapshots, replicas and recovery tools, before the first `accountsGeneration` write. The field is optional on v1 input. An older strict reader can reject a record that includes it. Changing from a local unversioned installation to a versioned one creates a fresh lifetime. Plan new enrollment and reconciliation in advance. Inspect ongoing attempts, sessions, local grants and retained keys.
5. **Canary one workspace.** Pin the actual grant and manifest. Make the vault and preconfigured receiver ready across the intended deployment. Save a prepared binding. Lose the activation response on purpose in a test tenant. Inspect it, process one signed delivery twice, verify one effect and then retire it. Test a full workspace, a rate limit, an unavailable directory and the expiry boundary. A previously registered endpoint can overlap during migration only if its lookup remains supported and the logical consumer and store match.
6. **Watch the backlog.** Measure pending creations, expiries and purges, retired private entries, vault misses, signed refusals, directory requests, activation conflicts and D1 work. Keep setup tokens, key material, endpoint paths and customer identifiers out of metric labels. Each maintenance pass prunes at most 500 expired preparations. Check actual expiry age and compare arrival and drain rates. Expired records cannot activate. Physical erasure still needs a running maintenance path.

**Rollback.** Stop new setups first. Reconcile each recorded binding, retire active and pending enrollments, close local access and drain or fence old messages and timers. Let unknown preparations expire and verify cleanup. Keep workers that understand generations until no such subscription can dispatch. Keep the expanded schema, stamped directory, snapshot readers and generation counter. Reverting those while stamped data remains can re-enable stale delivery or prevent a reader from starting. A return to immediate registration needs a new key, its own review and a plan for first contact. An old token cannot retire a replacement.

### Publish a reviewed tool policy

Use the private [build comparison](versions.md) before the operator reviews a public manifest. The review form captures the current web registration. A fresh revision, including one that restores identical policy bytes, requires a new review. The form value grants no permission. The operator route and provider still authenticate the operator.

**Rollout.** Pause changes to existing registrations while upgrading Accounts. Use the final `0020_tool_release_audit.sql` from this preview after `0019_mcp_catalog.sql`. Rehearse the migration and restore on a copy. Verify that the deployed provider stores web metadata as JSON in `oauthClient`, including the opaque top-level `admetosReview` revision. Verify the five-minute service comparison and trigger in staging. A provider that strips the revision or changes the declaration representation requires a compatibility review. An older worker cannot safely publish changes through this migration. Keep registration paused if reverting and drain the existing jobs before any database restoration.

**Which write succeeded?** The following observations refer to an existing, registered web client.

| Observation | Interpretation and response |
|---|---|
| Review rejected, current policy unchanged | Refresh the registered product, compare the build again and review the current manifest. An abandoned database review expires in five minutes. |
| `operator.tools_published` | In one SQLite statement Accounts changed the web declarations and captured the active installation ids and their approved policies. Read the current tool policy and compare it with the intended release. The workspace entries may still be pending. |
| Publication without `operator.app_registered` for the same operation | Resource links, rotation or native client work may have failed. Inspect the provider state and trace. Reconcile credentials through the approved operator procedure. Repeating the whole registration can rotate an already changed secret. |
| `operator.app_registered` | The provider operations finished. Unchanged policy and initial registrations need no policy change notice. Every workspace still needs its own approval for a wider grant. |

**Catch up.** The request processes up to eight pages. The existing Accounts scheduled handler resumes outstanding work. Each page selects at most 32 groups and 256 KiB of policy text, with one large pin allowed by itself. Each group has at most 256 installation addresses. A pass uses at most 24 delivery statements and reserves 128 queries of headroom. The schedule also expires up to 128 abandoned reviews. A scheduled handler, continued availability and sufficient capacity for the arrival rate are required.

A database operator can track backlog with the following aggregate query. Retain no raw grants, actor addresses or installation lists in diagnostic output.

```sql
select count(distinct r.id) as releases,
       count(g.seq) as groups_remaining,
       coalesce(sum(json_array_length(g.members)), 0) as notices_remaining,
       min(r.at) as oldest_publication_ms
from toolRelease r join toolReleaseGroup g on g.releaseId = r.id
```

Investigate rising age or repeated delivery failures. Restore access to the database and check the schema and scheduled invocation. Resume the normal handler. The append and consumption of a group commit together. Competing resumes cannot duplicate a consumed group. Do not delete the queue or recreate it from current installations. A deinstallation, approval, reinstall or workspace deletion may have happened since publication. Address erasure still applies during catch-up. An audit entry uses the publication timestamp but can be appended after newer activity.

**Size the change.** Capture is synchronous and reads the active installation set. Check the [SQLite workload measurements](verification.md) before selecting a pilot ceiling. Reserve room for the original grants, an exact copy per captured group, both indexes and audit rows. A different large policy in each workspace can require a second copy of nearly all the declarations. A wide release that exceeds database time or space limits must fail at capture. Do not split a single policy publication across unaudited manual updates.

## A bounded maintenance pass

For `webSessions`, schedule pending attempts, browser handles and recorded ends together. At every web owner, include `web.nextExpiry` among the earliest additional deadlines and pass the local store to `web.clearExpired(store, 50)`. Arrange a wake before a producer can leave behind a due row. Keep the registration's mapping to an authoritative owner stable until retirement. Check stale reads, clock offset, missed notices, time to apply membership changes, pending rows, local limits and cleanup lag. A notification is best effort. Registration review must consider whether the product can tolerate the entire remaining session lifetime after a missed notice.

Set host limits on pending attempts and the rate of browser requests, before token exchange. Cap body and header sizes, avoid access logs with query strings and preserve the correct public HTTPS origin without trusting client-supplied forwarding headers. Exclude private replies from the cache. Use a host per product. Protect all applications sharing the origin as a single trust boundary. For erasure, stop admission immediately. Remove private records and preferences through the product's policy. A denial, an expiry check and the eventual physical deletion of a row are different events. Include inactive owners, backups and browser state in the review.

The following checked example uses the same store for the example login and application. In a real deployment perform each step on its actual owner. The host controls the deadline, logs, alarm and periodic fallback scan. Ensure control cleanup can still run during bus outages.

```ts
import type { Outbox } from "@admetos/sdk/outbox";
import { retireReceipts } from "@admetos/sdk/records";
import { notes } from "./contract.js";
import type { signIn } from "@admetos/sdk/signin";
import type { AtomicStore } from "@admetos/sdk/storage";
import { registry } from "./server.js";

export async function maintainOwner(
  store: AtomicStore, login: ReturnType<typeof signIn>,
  publisher: Outbox, signal: AbortSignal, retirementApproved = false,
) {
  const expired = login.clearExpired(50);
  const erased = store.transaction(tx => registry.eraseReceipts(tx, 50));
  const retired = retirementApproved
    ? retireReceipts({ appId: notes.manifest.id, store, limit: 50 })
    : { deleted: 0, more: false };
  const report = await publisher.drain({ limit: 5, signal });
  const nextPublish = publisher.nextAttemptAt();
  return {
    expired, erased, retired, report, nextPublish,
    continueCleanup: expired === 50 || erased.more || retired.more,
  };
}
```

With a periodic scheduler, repeat promptly while `continueCleanup` is true. Respect `nextPublish` even after a timeout. An empty pass cannot rule out a write arriving just after the check. Starting a timer only after commit can also strand a job on process loss. The SDK supplies a coordinator for the single-actor case below. The host supplies durable execution.

## One alarm for an active owner

Use `@admetos/sdk/alarms` when a single actor owns the store, a durable replaceable timer and **all** writes to that timer. Construct the coordinator once per actor instance. In a SQLite-backed Durable Object pass `durableObjectStore(state.storage)` and `timer: state.storage`. Leave default durability on. The Field Notes starter's `src/owner.ts` shows a private record actor behind `routeApp`. Its `fetch` handler verifies the caller and binding again. Keep maintenance and operator functions off public routes.

This example extends the preceding pass on one actor. It includes pending sign-ins for one callback binding. A separate login service should schedule those on its own store. Keep startup read-only until an explicit import or repair. Calling `repair()` unconditionally in the constructor can interfere with a firing alarm.

```ts
import { ownerAlarms, type AlarmPort } from "@admetos/sdk/alarms";
import { createService, type Host } from "./server.js";

export function scheduledService(
  host: Omit<Host, "alarms">, timer: AlarmPort, login: ReturnType<typeof signIn>,
  publisher: Outbox, retirementApproved = false,
) {
  const alarms = ownerAlarms({
    appId: notes.manifest.id, store: host.store, timer,
    includeRetirement: retirementApproved,
    additional: login.nextExpiry,
  });
  const service = createService({ ...host, alarms });
  return {
    fetch: service.fetch,
    beginLogin: () => alarms.protect(() => login.begin()),
    alarm: () => alarms.wake(() => maintainOwner(
      host.store, login, publisher, AbortSignal.timeout(25_000), retirementApproved,
    )),
    repair: alarms.repair,
    redrive: (org: string, id: string) =>
      alarms.protect(() => publisher.redrive(org, id)),
  };
}
```

Await `alarm()` in the runtime handler. Apply ingress limits before starting a login. Authorize each operator before repair or redrive. Attach the same coordinator to every producer. The generated `createService` covers saves inside authenticated tool handlers and gives `webhookInbox` the guard for verified deliveries. Wrap other changes that enqueue or move work in `protect`, including erasure triggered by reconciliation. Never put a network call in a storage transaction.

| Observation | What a host can conclude |
|---|---|
| `AlarmError` with phase `busy` or `arm` | This wrapper did not enter the callback. Apply backpressure. A previous attempt can still have committed. |
| Callback error | A change may have happened. The original error propagates. Preserve the alarm and reconcile against the original receipt or inbox entry. |
| Phase `settle` | The callback returned. Timer reconciliation failed. Treat effects as possible, check the timer and repair the owner. Never issue a replacement write from this error. |
| Phase `repair` | No reliable conclusion about the timer. Alert, inspect delivery and retry the private repair. |

Before a callback, the coordinator confirms an alarm at most `recoveryMs` ahead, default 30 seconds and maximum one day. It keeps an earlier wake. A firing handler installs cover again because the runtime can report no future alarm during delivery. The coordinator serializes timer changes and a bounded local read. Application work and publication may overlap. It admits at most `maxActive` producers, including waiters, default 64 and maximum 4,096. One handler slot is separate.

After success the next wake follows the earliest local pending publication, erasure, approved retirement or optional synchronous `additional` deadline. Due work yields up to `yieldMs` before another page, default one second or the recovery interval if shorter. A ready queue retains a nearer wake under pressure. An empty pass keeps cover while a producer is active and cancels the timer once idle. `next()` observes queue deadlines only. It does not include in-flight work, dead letters or the host's timer.

**Delivery assumptions.** The host must preserve a confirmed alarm or its replacement across a failed write, and complete or retry an invocation once it takes the timer. Cloudflare documents a finite retry budget. No SDK code runs after the host loses the last wake. Monitor overdue work and failed invocations independently. Retain a way to address affected owners for repair, including owners whose only producer stopped during cutover. After a move, fence the old writer and timer, validate every destination and run `repair()` on each before opening traffic. Reconcile all affected owners from a trusted inventory after a gap in host evidence. Keep a periodic scheduler for stores with multiple writers or without this runtime contract.

### Before retiring prepared receipts

The [prepared operation](protocol.md) is an optional irreversible storage decision. Default to retained evidence. Establish who can authorize retirement, recovery and audit requirements, a retention period longer than the promised reconciliation window, and any required archive. Review the loss of proof separately from prevention of repeated changes.

1. Reserve `adm.r1.` for these keys. Check old product key conventions. Fence every writer and restore image that lacks the position check before using the reserved format. Update the physical mover before writing scheduled rows. A historical process with direct write access can invalidate the rule.
2. Keep a unique lifetime for every fresh installation. Never lower a record version or discard a deletion marker in that lifetime. A restore to an earlier position can make an old command valid again. Keep writers stopped until the authoritative log has restored the high-water marks and pending work, or cut over to a distinct lifetime under an explicit recovery plan.
3. Configure `retainPreparedForMs` privately. Schedule periodic `retireReceipts` on each owner only when approved. Advance through 1–500 receipts per call. A person's operation already uses an erasure index, so a separate pointer carries the deadline. An agent's operation carries its own deadline. The current record must exist at or beyond the committed version. An inconsistent page rolls back. Stop and reconcile instead of skipping a damaged row.
4. Measure clock error, queue lag, free space and recovery requests. A fast clock can remove proof too soon. A stopped scheduler leaves a growing backlog. Stop the scheduler to suspend normal retirement. Removing the setting only prevents new schedules. An explicit erasure still takes priority. Keep caller attempts and pending events separate. A store's free pages, backup copies and retained product state require their own procedures.

### Check an uncertain save

Keep the person's view of the record separate from the delivery status. The host of an agent should make the same distinction. The following replies assume one reviewed change with a durable local intention and a current grant. See the [service rehearsal](verification.md) for the cases.

| What you know | What the caller can say | Action |
|---|---|---|
| Local intention only, no conclusive reply | “We’re checking whether this saved.” | Recover under the original actor and target. Keep the original version, key and argument binding. |
| Receipt missing | “We haven’t confirmed this save.” | Wait for the original execution to settle. Recheck with current access. Escalate on the product’s unresolved-work deadline. |
| Receipt unavailable after access changed | “We can’t check this save with your current access.” | Stop retrieval. Follow the product’s support process without exposing the record. |
| Matching receipt, no acknowledgement from Events | “Saved. Sharing is still unconfirmed.” | Leave the edit alone. Inspect the pending publisher and its original event identity. |
| Matching receipt and accepted event | “Saved. The event service accepted the update.” | Use the destination’s own observation if an actual delivery or later action matters. |
| Receipt disagrees with the saved expectation | “The save needs review.” | Isolate the discrepancy. Compare the exact operation, actor and product build privately. |

A later value at the requested version can be somebody else’s write. An event still pending locally may have reached the receiver already. Never convert a missing receipt into a new command or a pending publication into a fresh event.

### Delivery and redrive

The default drain handles up to 25 events, one per attempt. Each row has an 11-minute lease. Token acquisition and publication each have a ten-second deadline. Set the sweep limit and outer deadline to fit the host's execution window. Eight failed attempts can exhaust a row. Backoff starts at 30 seconds and doubles up to one hour. A server retry hint can extend it. Recheck the same installation revision before and after token acquisition.

When measurements justify sharing requests, try `publisher.drain({ limit: 100, batchSize: 16, signal })`. Both limits count events and accept 1–100. The second is an upper bound on adjacent compatible rows. The publisher mints one token for each group and discards it. It never merges queues from separate owners or skips an incompatible row to fill a group. Look for a reduction in token and publish calls alongside the same event count. Track the oldest pending age, dead letters, operator workload and the impact of simultaneous retries on the bus. A rejected group can hold otherwise healthy events. Keep the one-event default when isolation matters more. A redrive always goes alone.

A successful bus acknowledgement must name every expected event exactly once in request order. After success the publisher deletes the payload row while leaving any surviving operation receipt unchanged. On a lost acknowledgement it keeps the event identity. Local acceptance and subscriber completion remain separate. The platform classifies some refusals as permanent, including 403 and a 429 with `unlinked_budget`. Inspect `deadLetters(orgId)` as an authorized operator, repair the cause, reconcile the receiver and use `redrive(orgId,eventId)` only with current authority. A grant change can require stopping permanently. Never manufacture a new event id to escape the dead-letter state.

## Observe and intervene

Follow [Measure a running app](metrics.md) to attach `onService` to the app, router and owner as appropriate, and `onRequest` to clients. Verify that a cancelled request can leave a reservation behind and that it clears after the real work completes. A rising `mcp.after_response` gauge warrants checking handlers and their dependencies before increasing budgets. A trace id helps in protected logs and traces. Exclude it from metric dimensions.

Use `measureAdmission` around the existing gate to compare busy and accepted targets against total, workspace and unplaced work. Protect this evidence as private workload data. Choose numeric thresholds from the product's traffic and impact. The following wider measurements require host instrumentation of business and control paths.

| Observe | Investigate first | Immediate response |
|---|---|---|
| Invalid, refused and indeterminate outcomes by broad reason, service and principal kind | Grant state, token scope and expiry, decision references, rate limits and dependency health | Withhold unclear effects. Reconcile the original key. Never redeliver a tool POST automatically. |
| Caller intentions without an answer, oldest unresolved time and receipt discrepancies | Compare the original full scope and expected digest with the authenticated owner's response | Isolate discrepancies. An absent receipt can mean an unreceived request, loss of access, pending work or a missing record. Require a new business decision to supersede it. |
| Alarm arm and settlement failures, handler duration, overdue age and remaining host retries | Inspect owner delivery, pending leases, expired state and the last confirmed timer. Repair privately after checking writer identity. |
| Withdrawal lag, key age, missing membership versions, lease expiry and directory holds | Authoritative roster, subscription health, retired keys and clock offset on each owner | Suspend the affected scope and refresh from an authenticated source. Do not extend an expired copy locally. |
| Queued age, claim expiry, dead-letter counts, duplicate rate and recipient lag | Scheduled wake, machine grant, bus acknowledgement, event identity and subscription health | Reconcile the receiver before authorized redrive. Do not change an event's actor to obtain delivery. |
| Request latency, writer lock duration, concurrency, denial reason and CPU | Compare saturation by process, workspace, cell and home. Look at the top few in a restricted sample. | Shed optional work at the bottleneck. Protect control traffic. Use prefix splits across homes. Use [intervals](ranges.md) for independent records at one home. |
| Layout revision skew, group holds, owner mismatches and evidence of a second writer | Authoritative control record and actual private binding | Stop writes to the affected range on any ownership ambiguity. A historical admission revision alone does not change the owner. |
| Storage bytes, tombstone count, erasure queue age, backup lag and last verified restore | Retention decisions, per-record evidence growth, oldest unserved deletion and backup coverage | Increase capacity or stop admitting writes before running out of durable space. Do not evict operation evidence to make a request fit. |

Keep labels low in cardinality. Never attach raw subjects, tenants, credential material, arguments, tool output, names, arbitrary errors, email, event payloads, digests or operation keys to metrics. Redact traces and logs at origin. A digest of a predictable payload can still disclose information. Apply retention and access policy to diagnostic traces, dumps and backup copies.

### Permission or privacy incident

1. Stop affected entry points, agent turns and publisher activity. Revoke compromised credentials at the authority, invalidate sessions and refresh affected installation, key and membership state. A local gate is only a secondary control.
2. Preserve authorized audit evidence. Use authenticated event and receipt observations to determine committed work. A timeout or a revoked grant alone cannot establish whether an earlier action completed.
3. Apply verified removal and erasure facts at affected owners. The starter removes its local display record. `eraseReceipts` reduces owner receipts and local caller attempts in pages of 1–500, with a default of 100. A separate caller store needs its own authenticated deletion process. The SDK does not discover all owners containing a person's data. Maintain a protected reverse index or an auditable bounded sweep.
4. The retained deny marker contains an identifier and must itself have a lawful retention policy. Review personal information inside shared product records, object names, event payloads, browser sessions, projections, exports, indexes and backups. Restrict restored systems until applicable deletion state has been re-applied. If a product must delete an identifier, preserve a safe refusal rule for any retired operation namespace.
5. Resume only after checking withdrawal convergence, pending effects and fresh grant provenance. Escalate unresolved external or regulated actions to the responsible operator.

## Before grouping directory calls

Begin with local membership. If the product can tolerate a documented withdrawal interval, rehearse the [private directory](directory.md) with one lookup per request. Require separately authenticated issuer, membership refresh and control-plane paths. Observe source lag, clock disagreement, the lifetime of the slowest current decision and withdrawal on every active owner. A route by itself proves nothing about access.

Only consider `batchPrincipalChecks` after replaying a representative distribution of simultaneous questions. Count private calls, total bytes, mean and tail wait per caller and the unchanged number of fresh decisions. Run a removal and key-retirement drill while a group is active. Verify that the remaining caller and local writer still perform their own checks. If requests stop completing, count unresolved work even after cancellation. Isolate the transport before reusing physical capacity. Keep the individual port available to subsequent requests during rollback. Never resubmit an uncertain application command as part of a transport rollback.

## Roll out a grouping

For a fleet with a shared concurrency limit, check [rolling admission](fleet.md) against an independent budget cut. Include every simultaneous gate, including draining and replacement processes. Never start a second stage based on partial adoption reports. Confirm every first-stage handoff and fence previous processes before releasing their shares. Keep this separate from moving a physical writer.

When several resources limit service, run a [joint review](geometry.md) over the same immutable window with independent control totals. Treat any stale observer, missing interval or partial plan as a reason to hold. Inspect physical owner utilization and apply a safety margin to each ceiling. Track the headroom of the busiest cell per resource, even when those are different cells.

1. Measure a complete time window with independent totals, one additive demand unit and explicit headroom. Identify the hottest single record and owner. Compare a static grouping with the proposed refinement over a separate window containing a burst and a quiet period. [Replay the cost of keeping splits](history.md) across adjacent windows, including short gaps and idle tails. Price any extra cells required by the layout format.
2. Review the [capacity plan](geometry.md), including per-home contention, added services, withdrawal fan-out and operational cost. Use one authoritative journal per independent rollout domain. Record a non-secret review reference. Supply the expected head and exactly the next revision. On conflict, read the current revision and recompute the proposal.
3. Stage the complete immutable cut over authenticated control channels. Check application and domain. Verify the new process starts on a current head. Pin a global ceiling outside the process so a partial rollout, restart or extra replica cannot multiply the allowed load.
4. Apply to a small cohort and observe. For a drained gate call `reconfigure`. For active gates ask `regroup` to project outstanding charges and hold unsafe combinations. A hold keeps the old revision. Wait for enough completions or drain the process intentionally. Do not reset counters to force adoption.
5. Expand while workload, correctness and authority checks hold. Reconcile each process against the desired revision. For reversal, copy the last good cut into a new next revision and repeat the review. A rollback of grouping cannot undo a record mutation.

## Transfer current records to a different workspace

Use the [offline import procedure](portability.md) only after product and data owners approve the precise contents, recipients, retention and erasure plan. Both deployments must have current authority throughout. Keep all artifacts private. Track approvals by an opaque maintenance reference. Keep durable associations to the original files and the approved descriptor.

Check storage capacity, journal space, cold recovery time, file descriptor limits, the combined per-file SQLite cache, worker heap and external memory. Rehearse power failure and backup restoration separately. Set an expiry and stop work when the decision changes. After a lost response recover the original database and run `inspectImport` before any exposure. Quarantine any uncertain result. Enroll members and agents only after validation and reconstruct derived state under a separate plan. Coordinate activation with any existing work at the source to avoid double execution.

## Move a physical writer or storage schema

Moving rows between stores is independent of changing grouping. Use a maintenance window for the first migration. For a dedicated local record store, follow the [SQLite procedure](owners.md) to move a single writer to two child files. For independent destinations follow the [three-participant procedure](transfer.md). Both procedures require exclusive ownership and a period without service at the affected writer. Neither coordinates raw file access, clones or competing operators.

Before an independent transfer, install the same protocol on each host and reserve each file once. Test the authenticated inventory, deny public access to maintenance calls, simulate a lost commit reply and rehearse reading the original database after restart. Size each direction of the private channel, include the cost of copying shared state and protect every intermediate image. Record position by slot and attempt, pre-copy traffic, resends, full-scan duration, overdue erasures and the interval without service. Use bounded metric labels. Keep exact file ids and record data private.

**Recover by reading the source.** An uncertain retirement never justifies a timeout-based opening. Only a matching stopped source can cancel. A matching commitment is permanent. Reopen each child against that decision or recover its subsequent history. Keep the original decision and its companion proof. When the source is unreachable, keep sealed files dormant. Do not restore a predecessor while a successor or its descendants might still take writes.

When returning to fewer writers, [inspect the stopped files and price the proposed joins](contraction.md). Require the same shared grant state including scheduled removals. Recover both retirement witnesses and each target. Use a new identity, even when the entire root returns. A shorter list of active boundaries cannot identify a safe merge.

When refining [ordered intervals](ranges.md), capture a closed authority inventory, including tombstones. Check the peak, movement ceiling, total schedule of record copies, other rows, shared access copies and maximum depth. Deploy mixed readers and matching route checks first. Confirm each exact child identity from the retained decision before the next step. If the sequence stops, recover each completed subdivision separately. Rebuild the actual intermediate partition and obtain a fresh review of remaining costs and operator approvals. Never resume at a step number taken from a log alone.

1. **Fence.** Identify the exact source, destination and full key range including collisions. Prevent new writes at both ends through the authoritative ownership mechanism. Drain active requests, claims and erasure work. Record a cutover generation outside the data being moved. Require the old writer to stay closed even after a restart.
2. **Capture.** Use the storage engine's consistent backup facility. Include records, tombstones, grant state, negative markers, original operations, per-person indexes, inbox, outbox, claims, dead letters, schedules and product data. Do not copy an open SQLite main database without its committed WAL state.
3. **Check.** Preserve record identity, versions and replay semantics. Rebuild indexes, verify counts and content digests in a protected environment, reconcile subscription lifetimes and rotate bindings as needed. An application record schema change requires a version-aware transformation. A schema mismatch stops reads and writes in this adapter.
4. **Activate once.** Confirm the source remains fenced. Update the private binding generation, reconcile all authority and erasure projections, verify sampled receipt reads and resume on the destination alone. Re-arm scheduled work. Resolve any outstanding remote acknowledgements against original identities.
5. **Recover.** If the destination has already served writes, treat a return move as another migration of its newest complete state. Restoring an older snapshot in place can lose duplicate markers, reopen denied access or issue a second effect. Keep both sides closed when a single source of truth cannot be established.

### Capacity before and during a loss

Pick one service boundary. Record a simultaneous inventory of reservations in flight or a separately specified batch to be offered. Reconcile row and stage counts at the source. Use [the demand review](demand.md) to compute the minimum identical copies needed for a fresh assignment. Review the assigned workspace and cell peaks, uncertainty in pending work, any mandatory destinations and the dependency path. Test actual arrival orders at the selected gates. Use [the fleet review](fleet.md) for the opposite constraint on maximum admission across deployments. A dead or unreachable process can still have work outstanding at the owner. Keep its reservation accounted for until fencing and actual completion are established.

When a rollout mixes layouts, run a [two-pool placement](gate-pair.md) before starting work. Apply the true side restrictions and account for active reservations only when they identify a sole survivor. Recheck each loss separately. If row assignments must stay on their original side, also review the strictest count on both sides together. Hold when current pins or future stage changes make that model unsafe. Each process must continue to admit, charge and release its own requests.

### Evidence needed to grow

A provider pilot should measure at least three workload shapes, including concentrated tenant and hot-record cases. Model user demand, passive reads, active agents, token exchange, approval waits, publication and subscriber amplification separately. Record p50, p95, p99, errors, queue age and cost by stage. Exercise a delayed authority, missing directory, rolling restart, lost region, clock skew, slow consumer, full disk and restored owner in a controlled test environment. Compare with the handwritten budgets in [Geometry](geometry.md). Define sustainable limits, incident ownership and a rollback trigger before increasing accepted load.

For a webhook cell, keep the same input window while changing how the work is distributed. A stored profile, an event, a reserved delivery and a successful HTTP acknowledgement count different things. Measure all four separately.

| Exercise | Compare | Stop increasing load when |
|---|---|---|
| One small workspace | A single endpoint and the complete path through its first signed commit | Verification, the first commit or receipt recovery fails |
| Many independent workspaces | Equal arrivals with staggered and synchronized bursts | The hottest cell or a shared grant, publication or delivery dependency misses its budget |
| One popular filter | Matched destinations, installation lookups, bytes sent, queued attempts and actual receiver commits | Queue age grows through the recovery window or a worker approaches a service limit |
| One stalled receiver | Unaffected workspaces, oldest held event, replay and expiry under sustained arrivals | A neighbor misses its target or the queue loses its ordered work and failure accounting |
| A claim outlives a worker | Crash before and after queue acceptance and before and after the receiver commit | Two local effects appear for one id, or the current claim disappears without a terminal result |

Record the cell layout and service versions with each result. A split can reduce contention between independent records. It cannot divide one ordered record or increase an unrelated shared service's budget. Use the limiting dependency to decide the next experiment.
