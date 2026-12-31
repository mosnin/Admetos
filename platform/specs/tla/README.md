# TLA+ models

Nine protocols where at-least-once delivery, concurrency and reordering decide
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

## McpOperation

[Model](McpOperation.tla) · [Execution decisions](../../docs/adr/0081-mcp-execution.md) · [Reservation implementation](../../apps/mcp/src/operations.ts)

Two attempts share one intent key. Each can obtain a bound permit while the grant is live, compete for ownership, send a command, and either get an acknowledgement or lose the answer. A crash before sending and a lost answer after sending both leave the client unable to tell whether the command ran. Revocation can occur between steps.

`bash specs/tla/run.sh McpOperation` runs seven checks. The baseline checks the state types, at most one owner, live authority at exchange, bound approval, completion after acknowledgement and quarantine on uncertainty. Three deliberately weakened variants remove atomic ownership, live checks and approval binding in turn. Each must fail its corresponding invariant. Three more configurations must exhibit successful completion, a blocked retry after loss, and a possible send after revocation of a previously issued grant.

The last case defines the limit of revocation at exchange time. A product must check current resource access. Do not rely on an issuer change to cancel work already in flight. The model covers two contenders, one key and no retention expiry, distributed partition, key compromise, recovery operator or provider transaction. The verified state space does not establish exactly-once effects in a provider.

## McpObservation

[Model](McpObservation.tla) · [Recovery decisions](../../docs/adr/0086-mcp-reconciliation.md) · [Comparison](../../packages/contracts/src/mcp-reconciliation.ts)

One writer and one reader act on the same intent. The writer can stop before or after delivery, fail to persist product completion or lose the gateway response. Either marker can be removed after the writer stops. One read of each store can overlap any phase. A mismatched operation appears unavailable, while the model varies whether both input digests match.

Run `bash specs/tla/run.sh McpObservation`. The baseline checks that observation adds no effects and a product acknowledgement requires matching records. Removing comparison must violate `EvidenceRequired`. Retrying when both reads find no record must violate `AtMostOnce`. Three reachability checks require a lost reply, an effect despite two empty records after marker loss, and two observations from different phases of the same write.

The model abstracts the permission check, record integrity and verified identity. It treats the product effect as one transition. It does not model provider settlement, general storage corruption, other business keys or eventual availability.

## McpAuthority

[Model](McpAuthority.tla) · [Targeted query](../../apps/accounts/src/mcp-product-slots.ts) · [Exchange snapshot](../../docs/adr/0116-mcp-exchange-snapshot.md)

This model reduces a named product to a single capability. It tracks the issuer's live principal decision, installation, pin, current registration and the declaration cache. A transaction can change any combination of these between caller and product resolution. An issued grant must have been possible under a single observed state. The exact result must match the read snapshot and remaining time.

Run `bash specs/tla/run.sh McpAuthority`. The baseline has 4,800 states. The split-read variant can combine a previously enabled caller with a newly enabled product even though both were never eligible together. Two further variants check the installation pin and the registration individually by dropping their respective comparisons. The last variant skips the earlier deadline. Each yields the named counterexample. Four witnesses require a warm grant, a cold grant, revocation after the read and refusal of an expired request.

The cache model covers the two eligible Boolean values of one declaration shared by equal inputs. [Decoder tests](../../apps/accounts/test/mcp-declarations.test.ts) check the serialized values, including malformed and different inputs. The model assumes primary snapshot isolation and omits network transport, identity cryptography, product ACLs and external effects.

## McpTickets

[Model](McpTickets.tla) · [Host decision](../../docs/adr/0226-mcp-ticket-snapshot.md) · [Issuer](../../apps/accounts/src/mcp.ts) · [Tickets](../../apps/accounts/src/mcp-read-slots.ts)

Run `bash specs/tla/run.sh McpTickets` with the same pinned TLC jar. Set `MCP_EVIDENCE=1` to emit the number of reachable states in the full safety run. The unmodified configuration must satisfy every invariant. Each `McpTickets_no_*.cfg` deliberately omits one guard and must produce its **specific** counterexample. A parsing error or an incomplete state is a failure of the test.

Two request identities compete for one credential. The first needs slots 1 and 2. The second needs 2 and 3 for a named or shared credential. The shared pool has three tickets. The third case requires the entire pair 1 and 2 and attempts to spend just slot 2 as a competing single. This direct attempt checks issuer enforcement even if a client omits the gateway check. Selection and policy are reduced to observations. The primary conditional update, loss on either side of commitment, redemption and final product read have distinct transitions.

| Invariant | Check in the implementation | Omitted guard |
| --- | --- | --- |
| `Authorized` | [Recheck membership and settings at debit](../../apps/accounts/src/mcp-key-spend.ts) | Authority may have changed since authorization. |
| `Bound` | [Require the whole approval](../../apps/accounts/src/mcp-read-slots.ts) | A subset can debit a bound selection. |
| `Capacity` | [Check remaining tickets at the write](../../apps/accounts/src/mcp-oauth-spend.ts) | Two previous positive observations can conflict. |
| `Whole` | [All required names are unused](../../apps/accounts/src/mcp-agent-spend.ts) | A partial debit can leave a strict group unusable. |
| `SingleUse` | [Redeem one product grant once](../../docs/specs/mcp-product-guide.md#single-use-reads) | Two deliveries can consume the same member. |
| `FinalLink` | [Check the current record link](../../docs/specs/mcp-worker-starter.md) | A record can be released after its local relationship ends. |

The five reachability checks require a contested refusal, a lost paid issuance, a lost request with no debit, a partial product release and an authority withdrawal. In particular a host can observe the same missing response with and without a committed debit. A fresh ticket decision never proves delivery.

The model bounds the ledger to three positions, a single revocation and the loss of one link. Each committed member has a distinct redemption identity. The final authorized record query is the release point. A later network failure, time delays, cryptographic implementation, input validation, isolation between tenants, proof replay across gateways, and actual SQL transaction semantics require their separate tests. The model makes no progress or availability guarantee.

## McpWriter

[Model](McpWriter.tla) · [Implementation](../../integrations/mcp/python/src/admetos_mcp/redemptions.py) · [Tests](../../integrations/mcp/python/tests/test_sqlite.py)

Run `MCP_EVIDENCE=1 bash specs/tla/run.sh McpWriter`. Two writers share one primary. One has three claims in input order, including two for one ticket. The competing writer claims that same ticket. Both writers can dispatch, roll back, lose a successful acknowledgement or confirm a commit. Each request can stop before selection or before receiving a result. The primary can omit a stopped item that expired while queued. Publishing a result here means reporting a successful claim to the caller. The final product read still requires its own authorization.

| Check | Meaning |
| --- | --- |
| `Unique` | Neither duplicates in the current transaction nor an earlier committed claim can win twice. |
| `Committed`, `Acknowledged` and `Scoped` | Each positive reply belongs to its own selected and confirmed row. A rollback or lost acknowledgement cannot release it. |
| `Current` and `Complete` | No stopped caller receives a positive reply. Every still-active confirmed caller gets its result at release. |
| Six omitted guards | Suppress global uniqueness, earlier writes in the same transaction, commit, acknowledgement, result position or the final deadline check. Each modification must violate the indicated invariant. |
| Four witnesses | Both writers can win distinct claims. Committed work can lose its acknowledgement. A request can stop while another succeeds. A transaction can abort while the other writer succeeds. |

The guarded configuration reached 6,351 states. This finite model assumes a serial order of durable database commits. It abstracts the queue size, actual timing, driver, cleanup and service lifecycle. The implementation checks those separately.

## McpRecord

[Model](McpRecord.tla) · [Decision](../../docs/adr/0249-mcp-record-snapshot.md) · [Projection](../../packages/conformance/templates/postgres_read/03-api.sql) · [Paired test](../../packages/conformance/test/mcp-postgres-read.test.ts)

Run `MCP_EVIDENCE=1 bash specs/tla/run.sh McpRecord`. Both replicas start with the same verified request and use one durable ticket key. A visible assignment can be withdrawn and restored separately or replaced atomically. An independent product record can close at any point. A lost receipt leaves a committed claim in place.

| Invariant | Removed guard | Required trace |
| --- | --- | --- |
| `Unique` | `once` | Both claims commit. |
| `Acknowledged` | `receipt` | A lost acknowledgement allows a release. |
| `Current` | `revision` | An old admission returns data under a restored assignment. |
| `Authorized` | `source` | Projection returns data after the product closes the record. |

Five negative reachability predicates exercise the unchanged configuration. `NeverRaced` finds a winner and a duplicate. `NeverLost` finds a lost receipt and a duplicate. `NeverRestored` finds a withheld projection while the same assignment is active again. `NeverFresh` finds a later admission and successful projection. `NeverClosed` finds a withheld projection caused solely by the product source closing. Each predicate must have a counterexample.

The histories end at a current snapshot. The independent product closure is irreversible in the model. Product rules that require detection of a temporary absence need their own durable revisions. The model assumes the primary retains the claim throughout the request window and that successful acknowledgement follows commit. It makes no eventual delivery guarantee.

## Changing a model

Keep each model faithful to the code it names. When a change to that code
alters the protocol, update the model, run `run.sh`, and update this table in
the same change. A new invariant needs a reachability predicate beside it if
the case it guards could otherwise go unexercised.
