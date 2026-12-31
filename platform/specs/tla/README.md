# TLA+ models

Nine models where at-least-once delivery, concurrency and reordering decide
whether the ecosystem is correct. Each one is modelled small enough for TLC to
search every interleaving, and `run.sh` checks every model in a few minutes,
offline once the jar is cached. CI runs it as the `models` job in
`.github/workflows/platform-ci.yml`.

```sh
bash specs/tla/run.sh              # every check
bash specs/tla/run.sh HeldCall     # one module
TLA2TOOLS=/path/to/tla2tools.jar bash specs/tla/run.sh
```

Needs Java 11 or later. `run.sh` downloads `tla2tools.jar` 1.7.4 once into
`~/.cache/tla2tools` and refuses it unless its SHA-256 matches the pinned value.
TLC runs on a temporary copy of this directory, so trace files never land here.

Each check has an expected result:

- **pass**: TLC finishes with no error.
- **violate X**: TLC must find a counterexample to invariant X. A `*_today*.cfg`
  model is the code as it is today, and the counterexample is a defect
  described below. When the code is fixed, flip its config to the fixed constant
  and make it a pass.
- **reach P**: a predicate the model must be able to falsify. These prove the
  model reaches the interesting cases at all (an event lands twice, an outcome
  arrives before its request, a person is erased), so a pass is not vacuous.

TLC searches breadth first and exhaustively over the bounded model. A verdict
does not depend on scheduling, and with `-workers 1` the reported trace is the
same on every run.

## EventDelivery: the bus to one subscription

`EventDelivery.tla` models one app's subscription in one org. Fan-out can be
redelivered, an attempt can land and still count as failed (a lost ack), a
failed attempt is retried, and the app can be uninstalled and installed again.
After a removal, the app is owed exactly one thing: the `installation.removed`
for the installation that was removed.

| Invariant | Meaning | Code |
|---|---|---|
| `AppliedOnce` | The consumer applies each event id once, however often it lands | Operate `convex/admetosInbound.ts` (`admetosInboundEvents` on org and event id); SDK `packages/sdk/src/safety.ts` `DedupeStore`; conformance `webhook.redelivery-idempotent` in `packages/conformance/src/inbound.ts` |
| `RemovalIsAboutARemovedInstallation` | An `installation.removed` reaches the app only about one of its own removed installations | `apps/events/src/installations.ts` `removalOf`, `finalDeliveryAllowed` |
| `OnlyPublished` | Nothing the bus did not store is delivered | `apps/events/src/queue.ts` `fanout` |
| `OnlyRemovalWhileUninstalled` | While the app is uninstalled, only its `installation.removed` reaches it | `queue.ts` `deliver` (asks `grant`, then `sendAttempt`) |
| `RemovalOnlyWhileUninstalled` | The removal does not reach the app once it is installed again | `queue.ts` `deliverFinal` |

Configs:

| Config | ATOMIC_CHECK | Expect |
|---|---|---|
| `EventDelivery.cfg` | TRUE: check and send in one step | pass, every invariant |
| `EventDelivery_window.cfg` | FALSE, as in the code | pass, the safety invariants |
| `EventDelivery_window_strict.cfg` | FALSE | violate `OnlyRemovalWhileUninstalled` |
| `EventDelivery_window_final.cfg` | FALSE | violate `RemovalOnlyWhileUninstalled` |

**The window (today).** `deliver()` reads `grant()` and then POSTs, so an
attempt that passed its check can land after the uninstall. `deliverFinal()` has
the same gap: a removal that found the app uninstalled can land after it was
reinstalled. Both gaps are bounded to one in-flight attempt per message, and the
consumer's dedupe still applies each event once. The fix is either to document
the window in `specs/events.md` ("an attempt in flight at uninstall may still
arrive"), or to re-check the grant inside the attempt immediately before
sending, which narrows the window but cannot close it without a fence at the
receiver. The useful receiver-side rule is: drop an ordinary event when the
receiver holds no installation, and drop a removal for an installation id older
than the one it holds.

The `_window` configs keep one fan-out copy (`MaxCopies = 1`). Redelivery is
still covered by lost acks and retries, and two copies make the split-step
state space too large for CI.

## HeldCall: the approval waitpoint (ADR 0026)

`HeldCall.tla` follows one held call from end to end:

1. Govern decides, or the approval lapses.
2. Two gateway followers each run `followApproval`: poll, re-check policy,
   `claim` (held to running, exactly once, before `expiresAt`), exchange a
   token, send `tools/call`, and `finish`. A follower can crash after claiming,
   and another follower then reaps a call left running as failed.
3. Govern publishes the decision and the outcome. Operate settles its task with
   `mergeCallApproval`, buffering any outcome that arrives before the request.

| Invariant | Meaning | Code |
|---|---|---|
| `AtMostOnce` | The app executes a held call at most once | `apps/mcp/src/waitpoint.ts` `claim` and `release` (one Durable Object step) |
| `RunsOnlyApproved` | Only an approved call runs, never a denied one or one that expired before it was claimed | `gateway.ts` `followApproval`; `claim` checks `expiresAt` |
| `NoStrandedOutcome` | Once the task exists, no outcome is left in the buffer | Operate `convex/_admetosIntake.ts` `settleHeldCall`, `admetosHeldCallOutcomes` |
| `EndedMeansNotRun` | A call recorded as ended (denied, expired, refused) never ran | `waitpoint.ts` `finish`; `gateway.ts` `end`, `refuse` |
| `OneOutcome` | Govern hears one outcome for a held call | `gateway.ts` `report` |
| `OperateConverges` | With every event delivered, in any order, the task holds the single highest-ranked status | Operate `src/lib/call-approval.ts` `mergeCallApproval` |

Configs:

| Config | FINISH_CAS | TIMING | Expect |
|---|---|---|---|
| `HeldCall.cfg` | TRUE | FALSE | pass, every invariant, with crashes and no timing assumption |
| `HeldCall_today.cfg` | TRUE, as in the code | TRUE | pass, every invariant |
| `HeldCall_today_safety.cfg` | TRUE, as in the code | FALSE | pass, every invariant |
| `HeldCall_without_cas.cfg` | FALSE, the code before the fix | TRUE | violate `EndedMeansNotRun` |

**The refusal race (fixed).** Before the fix, TLC found this sequence:

1. f1 claims the call and is sending it.
2. f2 polls the same handle, its policy re-check refuses, and `refuse` calls
   `finish(handle, ended)`.
3. `finish` moved a held *or running* call, so the running call was recorded
   as ended.
4. f1's tools/call executed anyway, and `report` sent Govern both `refused`
   and `executed`.

Now `finish(handle, from, end)` changes the record only while it is still in
the state its caller read. A refusal or a lapse ends from `held`. A run's own
finish, and a follower giving up on a run as `interrupted`, end from that
`running` and its `runningSince`. A caller whose finish did not apply reports
nothing. A run's owner that finishes after another follower gave up on it
still returns the tool's answer to its caller, and logs
`mcp.held_call_late`. The `runningSince` comparison also covers a case the
model folds into one step: a follower that read one run must not end a later
one, after a release and a fresh claim.
`apps/mcp/test/gateway.test.ts` races two followers both ways (refusal while
the run is in flight, and after it ran) and checks the give-up path.
`HeldCall_without_cas.cfg` keeps the old semantics as an expected
counterexample, so the model provably tells the two apart.

## MemberLifecycle: Accounts lifecycle in a consumer

`MemberLifecycle.tla` covers one person in one org, mirrored by a product.
Change reaches the product two ways:

- events, delivered at least once and in any order: `member.role_changed`,
  `member.removed`, `person.erased`;
- sign-in: every `ensureCurrent` mirrors the ID token's org role, and an ID
  token stays usable until it expires.

| Invariant | Meaning | Code |
|---|---|---|
| `ErasedStaysOut` | An erased person never holds a membership again | Operate `convex/admetosInbound.ts` (`person.erased`), `convex/users.ts` (refuses `erasedAt`) |
| `NoRegression` | The mirrored role is never older than the newest event or token already applied | `admetosInbound.ts` (`member_role_changed`, `member.removed`); `convex/_admetos.ts` `syncAdmetosOrg` |
| `Converges` | Once every event arrived and every token expired, the product holds the truth | the same |

Configs:

| Config | GUARDED | Expect |
|---|---|---|
| `MemberLifecycle.cfg` | TRUE: the membership version watermark, as Operate now applies it | pass, every invariant |
| `MemberLifecycle_today_safety.cfg` | FALSE: a consumer without the watermark | pass, `ErasedStaysOut` |
| `MemberLifecycle_today.cfg` | FALSE | violate `NoRegression` |
| `MemberLifecycle_today_order.cfg` | FALSE | violate `Converges` |

The `_today` configs stay as counterexamples for every consumer that has not
adopted the watermark yet. Without it, the product applies whichever change
arrived last, which fails two ways:

- A sign-in with an ID token minted before a removal or demotion puts the old
  role back after the event was applied.
- Two `member.role_changed` events delivered out of order leave the older role
  in place for good.

**The fix (`GUARDED = TRUE`).** Accounts keeps a version per (workspace,
person) that only grows: adding, accepting an invitation, a role change, a
removal and an erasure each bump it, and the row outlives the membership
(`apps/accounts/migrations/0012_membership_version.sql`). Accounts stamps it
on `member.removed`, `member.role_changed` and `person.erased`
(`data.membershipVersion`) and on the `org` claim of every person token
(`org.membershipVersion`). A product keeps the newest version it applied per
(workspace, person), in a row that outlives the membership, and applies a
change only when `membershipChangeApplies(mark, version)` from the contracts
says so: not older than the mark, and unstamped only while nothing stamped was
applied. The conformance kit checks it as `lifecycle.role-change-out-of-order`.

A version is bumped just after the change it names, so for a moment a token
can carry the version from before the change. The model's `>=` accepts an
equal version; the newer event always arrives with a larger one, so the
product converges.

## Files publication

[FilesPublication](FilesPublication.tla) follows one new, unique file through
reservation, part delivery and inspection. A D1 transaction is one step.
An R2 write and the response to it are separate steps. TLC explores two
same-length payloads, two possible claim owners and both single-part and
multipart storage. For multipart storage, one contested part represents a
manifest whose other parts agree. A claim number stands for the timestamp,
revision, token and inspection state that identify a completion owner.

| Invariant | Required behavior | Implementation and evidence |
| --- | --- | --- |
| `StagingWins` | Once recovery owns the provisional handle, a delayed reservation cannot adopt it. | [Staging](../../apps/drive/src/storage/multipart.ts), [lost replies](../../apps/drive/test/reservation-recovery.test.ts) |
| `PublishedMatchesReceipt` | A saved version and its publication event identify the acknowledged payload even if an earlier PUT finishes last. | [Part claims](../../apps/drive/src/uploads/parts.ts), [sealing](../../apps/drive/src/uploads/seal.ts), [integrity tests](../../apps/drive/test/upload-integrity.test.ts) |
| `OwnerDecides` | Only the winning inspector can publish, hold or refuse a transfer. | [Claim predicate](../../apps/drive/src/uploads/claims.ts), [takeover tests](../../apps/drive/test/completion-owner.test.ts) |
| `LedgerBalanced` | A ticket reserves one unit until publication or cancellation. Only publication uses that unit and creates a version event. | [Publication](../../apps/drive/src/uploads/publication.ts), [abort](../../apps/drive/src/uploads/abort.ts), [transaction tests](../../apps/drive/test/consistency.test.ts) |

The [normal configuration](FilesPublication.cfg) checks all four invariants.
Each control changes one assumption. TLC must find the stated counterexample.

| Control | Failing trace |
| --- | --- |
| [No adoption guard](FilesPublication_without_adoption.cfg) | A late reservation opens a ticket while recovery can still abort its handle. |
| [Reused single-part key](FilesPublication_reused_key.cfg) | A late PUT changes the bytes associated with the newer receipt. |
| [Omitted ETags](FilesPublication_without_etags.cfg) | The store seals a part that differs from its acknowledgement. |
| [No owner comparison](FilesPublication_without_claim.cfg) | The earlier inspector decides after a takeover. |

Reachability checks require a recovered multipart save with an older caller
still outstanding, a replacement published while the first PUT is in flight,
release of a provisional handle, a successful retry after a hold and a refusal.
This model checks safety without assuming that any provider recovers. The
[transfer guide](../../docs/design/files-uploads.md) covers permissions,
deduplication, retention, quarantine and ticket expiry outside this model.

## Files reclamation

[FilesReclamation](FilesReclamation.tla) starts when a single-use key is
retired without a confirmed PUT outcome. An eager delete races with storage
and the scheduler. Each delete has three steps. It reads the eligible
generation, asks R2 to delete and then acknowledges the result in D1.

- `Tracked` requires outstanding cleanup whenever the retired object exists.
- `MatchingReceipt` prevents one generation from acknowledging its successor.
- `Recovers` checks eventual removal of both the job and the bytes. It assumes
  the pending PUT settles, continuously eligible work gets a scheduler turn,
  and a delete and its acknowledgement eventually succeed if retried
  indefinitely. The eager caller can disappear.

The [normal configuration](FilesReclamation.cfg) assumes the PUT settles
before the scheduled second pass. The clock is represented by this ordering.
The code uses one upload ticket lifetime, currently 24 hours. Two reachability
checks require successful cleanup of a late object and a stale reply after
replacement of the job.

| Control | Failing trace |
| --- | --- |
| [No delay](FilesReclamation_without_delay.cfg) | Removal of a missing object clears the only job before the PUT lands. |
| [Eligibility checked on reply](FilesReclamation_late_decision.cfg) | The scheduler claims work while an earlier deletion reply is in flight. That reply clears the scheduler’s job. |
| [No generation comparison](FilesReclamation_stale_ack.cfg) | A reply for the first job clears the second. |
| [Outside the window](FilesReclamation_outside_window.cfg) | R2 applies the PUT after the second deletion. The original caller is gone. |

The last control documents an operational limit. Follow the
[read-only inventory procedure](../../docs/runbooks/files-recovery.md#reconcile-the-private-bucket)
when a provider incident may have exceeded the window. See the
[receipt reader](../../apps/drive/src/storage/release.ts),
[scheduled claims](../../apps/drive/src/jobs/cleanup.ts) and
[overlap tests](../../apps/drive/test/maintenance.test.ts).
The model follows one immutable retired key, two cleanup workers and one
replacement generation. It excludes retained references, previews and the
physical provider’s internal implementation.

## Changing a model

Keep each model faithful to the code it names. When a change to that code
alters the protocol, update the model, run `run.sh`, and update this table in
the same change. A new invariant needs a reachability predicate beside it if
the case it guards could otherwise go unexercised.

## One SDK record commit

Run `bash specs/tla/run.sh SdkCommit`. This models the boundary in
[`records.ts`](../../packages/sdk/src/records.ts), one record, one caller,
two keys, at most two admitted requests and two commits. Each request
captures its expected version and grant at admission. Withdraw and grant
again or split a cell and merge it back between any steps. A reply can
remain unknown, even after both writes. Confirmation reads durable evidence.

| Omitted condition | Expected counterexample |
| --- | --- |
| Match the original grant at commit | A proposal made before withdrawal commits after an equivalent regrant. |
| Check the record version atomically | Two different keys both advance from version zero. |
| Reserve an operation key once | The key names a different expected version after its first success. |
| Resolve a stable home independently of the cut | Work in the split cut writes at a different owner. |
| Write the event together with the record and receipt | A committed version lacks its outbox row. |

The four reachability checks require a race, an old proposal after regrant,
a confirmed pre-split proposal at the merged cut and two commits without
any confirmation. TLC enumerates the small transition system under the
assumption that one local transaction serializes the guards and writes.
It does not check SQL, signature validation, fleet-wide propagation of a
withdrawal or eventual event delivery. See [the SDK study](../../docs/sdk/v1/)
for the corresponding implementation checks.

## One alarm per active owner

Run `bash specs/tla/run.sh SdkWake`. Two producers can each commit once, one
for an event and one for erasure. An alarm handles one item per invocation.
A claim can outlive a stopped publisher. The model splits the queue read
from the asynchronous timer write and lets the host deliver or a producer
commit between them. A single interruption can abandon volatile operations.
The store, confirmed alarm and any already delivered invocation survive.
The other producer can still start later.

TLC checks 1,031 reachable states for typing, a confirmed alarm or runtime
delivery for all outstanding work, and preservation of an earlier alarm
when a producer starts. A second run checks eventual quiescence over the
same states. That run assumes weak fairness for progress and lease expiry
and strong fairness for producer turns. There are finitely many submissions,
a stop is optional and can happen only once, and an attempt that reaches
acknowledgement succeeds. A rank represents an earlier or later timer.
There is no upper bound on elapsed time.

| Removed condition | Failure required by the runner |
|---|---|
| Install a guard before entering producer code | A commit has no wake. |
| Preserve a wake while another producer is active | An early alarm returns empty before a later commit. |
| Serialize each timer read and its adjustment | An old deletion forgets a newer writer. |
| Observe erasure alongside publication | Pending erasure can become invisible. |
| Keep a nearer alarm on producer entry | An earlier deadline is delayed. |
| Keep a delivery obligation through interruption | The owner can be left with outstanding work and no wake. |

Five reachability checks exercise a writer during publication, a firing
during settlement, an interrupted lease, an early handler return and a
stop with both jobs outstanding. The model checks the protocol under the
stated assumptions. It cannot establish them for a host. In particular
platform retries can run out. See the [operations guide](../../docs/sdk/v1/operations.md)
for repair, the executable SQLite stops and the local Workers check.

## Moving a writer to two independent files

Run `bash specs/tla/run.sh SdkTransfer`. A parent and two independent
destinations make local durable decisions. Two attempts can name the same
parent and review. Each attempt has its own pair of files. A canceled
attempt can still have outstanding replies from either side. One product
edit can change an image without changing its length, including between
attempts. The model distinguishes pre-copy, partial, different and exact
images. It treats one complete image readback as a single observation.
A restart can forget the sender's observed receipts and both destinations'
reads of the decision. The seals, decision and actual live writers persist.

TLC explored 2,698 states. A stopped image stays stable, release requires
both exact images for the current attempt, retirement is permanent, and
only the pair named by that retirement can serve. A second search checked
that both eventually serve **after retirement**, assuming weak fairness
for reading the source and strong fairness for opening each destination.
If a host can always fail between observing the decision and opening the
file, the second assumption fails. No progress is promised through a
permanent partition, no timer opens a file, and the protocol can remain
stopped before a decision.

| Deliberate change | Required counterexample |
|---|---|
| Accept a cached write while stopped | The stopped image changes. |
| Retire after one promise | A destination can be missing. |
| Accept the wrong content at the same count | A committed image differs. |
| Commit a previous attempt under a later stop | Release names the canceled pair. |
| Compare only the parent on activation | Old and new files can serve one side. |
| Open a sealed destination before commitment | Cancellation can produce two writers. |
| Reopen the source after a timeout | Retirement is reversible. |

Five reachability checks require a wrong image while the other side is
sealed, a change between attempts, old receipts at a new stop, partial
service after commitment and recovery of both sides after losing an
observation. The checks assume unique trusted files, durable local commits,
truthful authenticated reads and no out-of-band mutation. The executable
[transfer tests](../../docs/sdk/v1/transfer.md) exercise row ordering,
binary content, page checkpoints, stop and release with the SQLite adapters.

## Confirming a completed call at Govern

[HeldReport](HeldReport.tla) starts with one approved call. A terminal write
records a single outcome and leases delivery to Govern. A second reader can
return when that lease expires. A late acknowledgement can then race another
attempt. A plain GET stutters on this state. A failed outcome may represent a
write that reached the product.

The model checks the first three attempts, two recovery readers and arbitrary
loss before and after Govern commits. A reader represents a caller resuming
an approval or the object's existing retention alarm. The alarm checks and
claims within a single transaction. Allowing it a stale read here gives it
the same disadvantage as an explicit caller. One threshold represents one
elapsed backoff. The model omits clock durations, expiry and the later retry
ceiling. There is no eventual delivery claim if the service stays offline.

| Removed condition | Invariant that must fail |
| --- | --- |
| Persist the report with the terminal decision | `ConfirmedOrPending` |
| Accept an acknowledgement only for the current attempt | `CurrentAck` |
| Reissue only the report | `SingleEffect` |
| Recheck the lease at the durable claim | `OnePerThreshold` |

Six additional checks require recovery after loss on either side of delivery,
a stale acknowledgement, a lost claim race, two concurrent sends and failure
after an effect. The model assumes Govern accepts identical repeats for a
handle. The gateway, service adapter and SQLite Durable Object tests exercise
the corresponding transitions. See `apps/mcp/test/gateway.test.ts` and
`e2e/test/sdk-report.test.ts`.

## Undo after an approval

[JournalApproval](JournalApproval.tla) models a direct undo, two independently
approved requests for that same inverse, one concurrent edit and up to three
claim generations. Every principal may be eligible. A direct claim must still
find an unreserved journal. A held claim must match the one linked approval.
The object versions the claim even if two starts share a wall clock tick.
A release is legal only on evidence of no effect. A stopped owner can leave
the outcome uncertain and is never an excuse to start a new inverse.

| Removed condition | Invariant that must fail |
| --- | --- |
| Reserve only the expected journal state | `OneRoute` |
| Check which approved handle the journal selected | `NoOrphan` |
| Fence a delayed duplicate release by claim generation | `AtMostOne` |
| Enforce the version read before dispatch | `CurrentRecord` |

The reachability checks require both routes, two eligible approvals, a late
release, a repaired conditional conflict and an ambiguous completion. Only
the conditional profile is modelled. It assumes the product checks the ETag
and writes in one atomic step. Without production support for that operation
an observation cannot close the gap before the inverse. The storage and SDK
tests in `apps/mcp/test/undo.test.ts` exercise the two entry points and the
handoff from waitpoint to journal. This model abstracts that handoff into a
single terminal state. It makes no assertion that both systems become
available or finish reconciling.
