# Application SDK experiments · v1

Protocol recorded 2026-12-26 before the runs. Base tree `7b600ce`.
The unit of scale is an independently addressable record in a workspace.
The unit of correctness is an authorized operation at its owner. Both matter.

## Reject a candidate on any of these observations

1. Any change in a record's durable home, exact key or owner receipt across a split, merge, retry or principal change. A change in the load group is expected only within the affected prefix.
2. A repeated command mutates a second time, an operation key with changed intent replays success, or a superseded grant commits. Check two racing writes and a withdrawal followed by a grant of the same scope. Preserve the failing history of a control without the revision check.
3. Dispatch resumes on a deadline, ambiguous answer, missing permission, or policy receipt alone. Count sends at the receiver. Distinguish a refusal before send, a pending request, an uncertain outcome, and a confirmed record mutation.
4. One tenant takes all available slots despite an explicit smaller tenant cap, or finished requests leave live entries. Compare with a global cap alone. A saturated group may still reject a second tenant. Check this separately.
5. A grant, token, argument payload or tool result appears in the structured operational metrics emitted by the new code.

## Routing study

Stream deterministic IDs from a five-member team through 1,000, 1,000,000 and
1,000,000,000 synthetic users, each represented by a distinct URN in one large
organization. Also compare dispersed organizations and repeated writes to
one hot record. Check generated counts and stable assignments. Bucket widths
are fixed before observation. Use the actual compiled SDK in the loop and
report counts including empty buckets, the maximum, and any movement.
Run a short version in ordinary development. Keep the long run reproducible.

Compare one group, fixed high-bit grouping, a single split and its inverse,
whole-workspace placement and changing a modulo divisor. Compare a fixed
histogram with a partitioned reduction. The maximum bucket must be below
twice the mean for the large uniform populations with mean at least 1,000.
This deliberately generous regression bound catches broken grouping. It says
nothing about real skew. No spreading one ordered hot record across owners
to improve the result. Retain an overloaded example. Record elapsed time
and memory as observations of the test host only. No network or provider
throughput inference from hashing. Separate the number of potential users,
simultaneous requests, writes, storage, fan-out and the spread of demand.

## Controls and compatibility

- Verify independent implementations agree on routing vectors. Include a
  collision and prove isolation with exact reads, writes and receipts.
- Enumerate a bounded change model including rollback, concurrent proposals
  and lost acknowledgements. Include reachable controls that fail when the
  intended guard is removed.
- Exercise registration, installation, discovery, token exchange, agent use,
  input validation and an effect in process with the platform services. Test
  an unlisted or disallowed call independently from the happy path.
- Install all three tarballs together outside the workspace. Compile a
  consumer and run its commands offline after dependency installation.
- Record negative results, the tested revision, workload, commands, what is
  still unmeasured and the next reason to revise the design with the report.

## Follow-up protocol · real owner contention

Recorded before this separate run, 2026-12-26. Use four worker threads with
one independent SQLite connection per file per worker. Use WAL mode and
FULL synchronous commits. Start each round behind a barrier. Compare one
file with four files selected by fixed high home bits, keeping this mapping
static for an entire run. These are physical hosts of homes. Cell changes
are independent of those hosts. Do not move a database during the experiment.

1. Generate unique records and then four concurrent deliveries of identical
   intents. A replay must return exactly the first receipt.
2. Send four distinct operation keys for each of a set of version-zero records.
   Exactly one must commit per record. The other three must be refused.
3. Interrupt one writer between SQL statements and one after commit before
   sending a reply. Reopen from another connection. Require all or none of
   the record, operation and event. Reconcile the committed operation.
4. Admit under an old grant. From another connection withdraw and regrant
   before the change. Require a refusal and no durable mutation.
5. Compare global admission alone with an explicit tenant cap under a burst.
   A second tenant must be served with the cap and spare cell capacity.
   Saturate a single cell separately and show what remains blocked.

Recount durable rows after closing every worker. Record all elapsed samples
in distributions including tail latency. Separate correctness assertions from
the host's observed speed. This measures local record operations including
validation, hashing, lock wait and persistence. It excludes credentials, network,
external publication and replicas. No timing threshold or required speedup.

## Follow-up protocol · capacity advice

Recorded after the population census and before implementing the planner. Feed
ascending home totals from a closed observation window, checked against the
expected number of positive rows and total units. Demand is a nonnegative
additive integer. A planner may advise refinement only. Keep the previous
layout and its revision until an operator approves and installs a change.
No online adaptation, quota increases, data transfers or authority changes.

Compare the minimum number of new binary splits with an independent exhaustive
enumeration on a small subtree. Fail on any disagreement, lost demand,
unaffected prefix change or unstable address. Exceed a single home, propose
too many changes, omit a row and reorder input as separate negative controls.
Check an empty domain and a handful of users. Independently recompute peak
load after the proposed cut on every represented home.

Revisit the previous one-billion census and its 8,991-to-one demand weighting.
Start with one group and a ceiling of 250,000 profiles, then start the weighted
case with a depth of 12 and 2,500,000 units. Also run one deliberately hot home
and a one-split change limit. The previous distributions are already known.
The new measurements concern feasibility and minimality of a refinement on
those inputs. These ceilings are illustrative, unrelated to provider limits.

## Follow-up protocol · access without full membership replication

Recorded before implementing the private directory path. Separate an application
installation, a caller's current roster entry and a record's product permission.
An owner must evaluate the last of these in its own transaction. Evaluate only an
explicitly bounded window of directory freshness. An offline owner cannot observe
an instantaneous remote withdrawal. Do not offer this mode where that gap would
be unacceptable.

- Compare local enrollment with a privately routed directory lookup for the same
  credential, installation and action. Include both a person and an agent.
  Require matching results and at most one principal owner per successful check.
- Require a new observation per request. A stale answer, a mismatched request,
  a response for the wrong directory binding or installation, a closed key, an
  expired window, a local removal, an abort and a withdrawn product permit must
  all preclude a new commit. No caller data should remain in the record owner's
  membership table just because an access check succeeded.
- Use 10,000 synthetic principals and 64 storage partitions in a closed sample.
  Each person or agent visits four record partitions. Count stored rows and
  observations. Compare with the explicit cost of 64 full roster replicas.
  Retain a repeated-principal hotspot. No service throughput inference.

## Follow-up protocol · a bounded agent turn

Record before building the host adapter. A new agent host should be able to work
without handing an arbitrary catalog, credential provider or approval client to
a model. Retain the existing general gateway for trusted server integrations.

- Use an explicit allowlist within a single reviewed app. Refuse person-only,
  irreversible, external, destructive and credential-returning tools. A record
  write requires a known receipt schema. Check both static and dynamic calls.
- Request a fresh credential on every gateway request. Fail before dispatch if a
  replacement token changes the org, slug, audience, agent or kind. Require local
  review of the exact arguments and action. Carry the latest untrusted input into
  every later decision and call. Reject overlapping work while a read is pending.
- Bound work by elapsed time and number of calls. A record submission ends the
  turn on success, refusal, failure, approval hold or uncertainty. The durable
  operation log must still prevent a second submission after restarting.
- Exercise the real Accounts issuer, gateway and registered note app. A first turn
  reads a note and conditionally writes it. Another turn with the same operation
  observes it. Change the target, authority or loading conditions in independent
  negative tests. No turn can approve an obligation or create its own authority.

## Follow-up protocol · repeated physical layouts

The first run with the person receipt index overlapped type checking. Retain it
as a development measurement. Repeat the same full workload four times in
fresh processes without another large experiment in parallel. Start the one-file
case first in runs 1 and 3, and the four-file case first in runs 2 and 4. Record
every run. Require all the existing correctness controls including separate
verification of the erasure and publication indexes. Compare the median and
range of per-run throughput, p50 and p99 for the independent-writer case.
Do not pool percentiles or infer that storage scales linearly.

## Follow-up protocol · admission while requests are active

A busy process might never drain. Keep the current drained switch and add a
separate, explicit operator action. Test the latter against a straightforward
reference that recomputes occupancy from every active request. Compile new
layouts before adoption. Preserve the original ticket and storage home while
charging every active request to its current group. Refuse a merge if the new
limit would already be exceeded. Failed attempts must leave all counters and
the current revision unchanged.

Enumerate all cuts through depth three over eight representative addresses
with zero or one ticket for each. Compare the decision for every pair of
cuts with every feasible initial occupancy at a group limit of two. Check the
next admission after a change as well as release and a stale revision. Then
run deterministic randomized sequences with repeated addresses, releases in
arbitrary order, rejection and multiple revisions. Include two colliding full
keys. Require exact agreement and no leftover counters. Record a counterexample
for the strategy that resets counters at a layout change.

Use a single private journal with two independent database connections to
check stale proposals, an ambiguous acknowledgement, restart, revision order,
explicit rollback with a later revision and two independent application scopes.
A journal entry records a reviewed proposal. Neither an entry nor an admission
change authorizes access to an application or moves a physical writer.

## Follow-up protocol · admission before parsing and private routing

Register before extending the active-ticket model. The existing gate charges
work after verification and body validation. Compare that path with a shared
reservation during authentication and a workspace charge before reading an
unbounded-duration body. Count active checks, readers and handlers, including
ones that have sent a timeout response while their underlying work continues.

- A reservation consumes one total slot immediately and at most one verified
  workspace slot. It charges one cell only when it has the exact target.
  A release at any stage must be idempotent. Denied and malformed requests
  must leave no counters. A layout change must preserve every pending slot
  and resolve a newly known target using the latest adopted revision.
- Hold a real key lookup and a body stream separately. Excess requests must
  fail fast. An independent workspace can still use spare total and cell
  capacity. A timed-out lookup cannot open a replacement slot early.
- Check the shared ADR 0062 format for HTTP 429 at both layers, including the
  safe wait from a private owner and the original JSON-RPC id once parsed.
  No response copies a private header, body, cookie or exception text.
- In a forwarding fixture substitute a different, valid test principal, a
  changed operation key and a different conditional version one at a time.
  In each case require refusal before mutation. Preserve direct operation,
  discovery and the trusted private binding as distinct responsibilities.

## Follow-up protocol · bounded publisher requests

The current drain mints a machine token and posts one envelope per due row.
The bus accepts 1–100 envelopes and acknowledges them in request order. Keep
the one-row default. Test an explicit upper bound on the length of the leading
compatible run. Compare identical due sequences, without changing admission,
owner addresses or the number of durable events.

- Drain 4,096 independent record changes in one workspace with limits of 1,
  16 and 100 events per request and at most 100 events per sweep. Repeat
  across independent stores and alternate two workspaces within one owner.
  Count token requests, publish requests, unique accepted ids and the largest
  request. Require exact accounting and no network call across owners,
  workspaces, installation lifetimes, revisions or event types. Preserve
  original due order within a sweep. Interleaving may eliminate every saving.
- Check loss of a reply after acceptance, missing, partial, repeated and
  reordered ids, a limited response, token failure and permanent refusal.
  Retry an uncertain group only on a later due attempt with the original
  identities. A permanent refusal must leave all submitted rows as individually
  visible dead letters. Redrive requires authorization and isolates that row.
- Withdraw one record before and another during token acquisition. Expire a
  lease while a publisher is blocked. Require current permission and a live
  lease for each submission. A stale worker must settle nothing it no longer
  owns, even if a new worker has already removed that row. Test both supported
  local storage paths and run a real Accounts and Events round trip.
- Measure calls at the SDK boundary. The underlying bus still validates,
  sequences and stores events individually. Count reductions alone say
  nothing about sustained bus capacity, user activity or tail latency.

## Follow-up protocol · splitting a physical SQLite record owner

Register a separate maintenance procedure before adding an API. A load group
changes admission. A storage change must also move durable facts and retire a
writer. Limit this experiment to dedicated, on-disk SQLite databases on one
host under rollback journals. Use the documented attached-database transaction.
Require a stable, unique binding per owner. A routing decision can be stale.
Every old handle must check that its binding is still active inside each
transaction, including reads and scheduler work.

1. Start at five records and one root. Insert 4,096 more independent records,
   including events and caller-scoped evidence. Add two full keys with an
   identical home, a tombstone, an outstanding notification and a permanent
   dead letter. Preserve the complete key, value and schedule of every local
   record, operation and event. Copy only explicitly bounded access metadata
   to each child. Reject unrecognized rows, active delivery claims, missing
   indexes, invalid schedules, wrong bindings, unsupported journal or sync
   modes and an exceeded review limit. Do not process real customer data.
2. Divide the root and both children. Reconstruct the four leaves solely from
   the root binding and the confirmed splits in arbitrary order. Independently
   compare routing with the two high bits of each stable home. Close and reopen
   files. Require exact row conservation including duplicate-coordinate
   records, range checks, maintenance history, negative membership markers,
   replay receipts and retry schedules. Verify a new update on the selected
   leaf, an interrupted response, a dead letter redrive and a blocked old
   handle. Fail closed on inconsistent lineages and report the cost in copies.
3. Terminate a separate writer process after both targets have content inside
   the open transaction and after commit before a response. Inspect all three
   files from a fresh process. Before commit there must be only one usable
   source, after commit two nonoverlapping children and a permanent retirement
   decision. Under the same review reference a repeated request must find
   the original result. Competing requests may not replace it.
4. Keep stale routing, duplicate references, malformed plans, unsupported
   application state, sibling overlap and missing proof as negative controls.
   Validate with both Node's SQLite interface and the repository's native
   SQLite adapter. This is a bounded maintenance exercise. It cannot validate
   another host, a network filesystem, power loss, replicas or a restored
   backup allowed to serve without fresh external fencing.

## Follow-up protocol · compare published interfaces

Before comparing installed builds, freeze the reference under test. Pack the
three original packages from `7b600ce` and the preview from the development
line. Install each trio independently with the same Zod and JOSE revisions.
Use TypeScript 5.9.3 in strict mode. Inspect their actual export maps, runtime
names and emitted declarations with a single checker that resolves both sets
of published modules.

Require every older entry point, callable value and type export to remain
available. Compare candidate values against prior value types. For exposed
type definitions check both directions. Report any unconstrained or generic
case separately. Require a removed member and an incompatible function result
to fail a control. Include behavioral checks for portable object identifiers,
representative manifests, canonical arguments, event rules and tracing.
Report changed defaults separately. Static assignability cannot establish all
runtime behavior or prove source compatibility for a particular application.
Preserve the published name counts and the exact source and dependency versions.

## Follow-up protocol · independent connector clients

Use both the 1.30.0 and 2.4.1 releases of the official Python MCP package.
Connect through their Streamable HTTP transports to a generated, installed
Field Notes project. Route HTTP through a private test pipe, with no listening
server or network requests. Use only the shipped conformance issuer, an
in-memory record owner and the recording bus. Keep this test independent of
the Admetos gateway client. The gateway itself has separate end-to-end tests.

1. Require a negotiated protocol version, initialization notification and
   listing of exactly the tools appropriate to each fixture's scopes.
2. Read as an agent. Prepare the operation, current tag and expected receipt
   independently in Python. Lose the first successful save response in the
   transport. Count every save request, including any automatic replay.
3. Reconnect as the same agent and require the confirmed receipt, exact
   intent binding, expected version and changed note. Replay explicitly and
   require the same evidence. A changed command with the original key and a
   new command with the old precondition must both fail.
4. A person in the workspace can read the saved note but cannot obtain the
   agent's private operation evidence. A read-only principal cannot see the
   save tool. Deny a withdrawn agent. Count one accepted event after a drain
   and a fresh second drain.

Fail on silent data or identity loss, repeated effects, automatic dispatch
of the lost mutation or a client that cannot consume the result schema.
Record every version-specific limitation. These tests do not establish the
behavior of other connectors, proxies, hosted services or arbitrary JSON
number codecs.

## Follow-up protocol · joint limits and distributed evidence

A population limit and an activity limit may select different groups. Test
whether independent observers can return bounded reports over disjoint binary
prefixes of the **same** closed interval and reconstruct the smallest legal
refinement satisfying every resource limit simultaneously.

- Require 1–8 nonnegative, safe integer resource quantities per occupied home
  and positive capacities. Zeros in individual columns are allowed. Preserve
  existing groups. Compare the direct fold, ordered coordinator and sibling
  reduction trees, including empty regions and boundaries strictly inside a
  current group. The same experiment with one column must agree with
  `capacitySurvey`.
- Enumerate all 26 binary cuts of eight ordered positions against a
  two-resource grid. Include three-way pressure that every pair can satisfy.
  Compare the full candidate, leaf count and both old and actual new peaks.
  Check changed dimensions, holes, overlaps, reorder, duplicate ranges, bad
  totals, stale revisions, mismatched snapshots, arithmetic overflow, exhausted
  revision and split limits, and individual homes over limit. Never accept a
  partial change. Keep an independent oracle for small populations.
- Use the independently counted billion profiles and million popular profiles.
  The first resource is one unit per profile, capacity 244,300 per group. The
  second is one unit per profile plus another 8,990 per popular profile,
  capacity 2,500,000. Start at depth 12. Compare the two individual plans
  against joint limits. Recount the chosen cut from every home. Test a
  single stream and 4,096 separate range reports crossing a JSON boundary.
  Measure encoded report volume, work per report and the number of changes.
  Include a five-user case and a single indivisible overloaded home.
- Reports are private summaries from trusted workers. Require a versioned
  scope, layout, closed snapshot, ceilings, expected global counts and a
  complete cover even when the totals coincide by accident. Counterexamples
  must distinguish what the coordinator can detect from what only the
  underlying source can prove. A result is advice for review only.

## Follow-up protocol · routing cost · 27 December 2026

The first joint run spent 40,916 ms on three complete routing passes and
accumulation. Separate lookup time from validation, placement and storage.
Keep the old router at `4314bc9` as a baseline. Explore numeric prefix
membership, a bounded shared label dictionary and a compiled branch table.
The implementation must retain the same address function and portable layout.

- Compare cold creation, warm lookup, retained space and implementation
  complexity. Do not allocate a table with one entry per possible home.
  Preserve the constant path for a single free root and bounded import size.
- Require identical strings for **all** 16,777,216 coordinates at each of
  a uniform 12-bit cut, the measured joint refinement, a 24-bit cut and a cut
  with a 24-step path. Include root, random nonuniform layouts, both ends of
  the address interval, split and merge. Keep numeric input checks.
- Use installed packages for the selected implementation and the original.
  Alternate their order, warm both first, retain every trial and checksum,
  and report medians for sequential, dispersed and concentrated work. Stop
  on any difference in labels, totals or route identities.
- Repeat the packed joint recount. Report startup or memory regressions as
  well as gains. Exclude synthetic routing time from throughput or latency
  claims about service, persistence, networking or account creation.

## Follow-up protocol · receipt retention · 27 December 2026

A local operation row currently stays until explicit erasure. A general TTL would let an old key represent a different record change once the original intent is gone. Test a narrower contract. A prepared key carries a random nonce and a binding to the original organization, record, principal, installation lifetime, grant revision and exact predecessor version. The current writer must validate the binding on every such change, even when cleanup is disabled. Only keys explicitly using the new convention and recorded with a retention policy may be scheduled. Ordinary operations keep their current behavior.

Before adopting the option, require all of the following.

- Independent state enumeration must include a new installation at version zero, changed intent, an ordinary competing write, a deleted record, a lost response and maintenance. Removing the lifetime or version guard, dropping a tombstone, treating an absent receipt as failure or forgetting the guard on rollback must produce counterexamples. The method relies on never restoring an earlier version in the same lifetime.
- A committed result must be readable and replayable before its scheduled time subject to continuing authority. After cleanup, any old key must fail to change state even with a different tool, arguments, tag, expected version or current grant. Reusing the same text in a new scope must fail as well. A missing result remains indeterminate after successful retirement.
- Reject malformed inputs, early or inconsistent maintenance, unsupported storage rows and invalid time ranges. Exercise access withdrawal and erasure, failed commits, both principal kinds, restart, concurrent scheduling, duplicate work, owner subdivision, ordinary permanent receipts and pending events. Retain publication and caller-side evidence independently.
- Compare the storage cost against ordinary receipts on the same SQLite workload. Record total rows and bytes before and after maintenance, peak work per page, any extra indexes, the unchanged ordered state and the consequences of delayed cleanup. State the limits on reclaiming actual files and on an authorization or backup rollback. Recheck installed clients, wire examples and the original app.

## Follow-up protocol · sparse owner alarms · 27 December 2026

An owner that queues a local event and only then requests a future wake can lose the wake on interruption. A fleet-wide scan of all 16,777,216 homes is an expensive default and can activate empty owners. Evaluate a single, replaceable alarm for each owner actually producing work. Preserve synchronous record commits. Use an acknowledged earlier wake to cover the time until the actual queue deadlines can be inspected. Serialize changes to the timer without holding a lock during publication or user code.

1. Check that queued work always has a durable wake or an outstanding invocation under a stated delivery contract. Include an alarm that fires before the application has written anything, a second caller during the drain, a stale cancellation, a lost receipt, an abandoned lease and a runtime stop. Identify what happens when platform delivery itself stops.
2. Require a failed initial arm to prevent the guarded operation. Never convert a post-commit alarm failure into a known pre-effect refusal. Never postpone a nearer wake for another producer that might still commit. Bound in-process attempts and keep an independent path for alarm recovery.
3. Exercise pending events, erasure, optional receipt retirement, explicit repair after migration, due work over several pages, errors during settlement and a quiescent owner. Acknowledging an event must not require the same caller to return. Never activate untouched homes to find the next deadline.
4. Test actual native alarms on SQLite-backed Durable Objects in local Workers emulation. Preserve the distinction between private service bindings and public requests. Separately measure the scheduling work in a synthetic sparse trace at several sizes. Report scheduling and recovery assumptions alongside the results.

## Follow-up protocol · application change review · 27 December 2026

The published manifest and the gateway's tool pins describe policy. The SDK also enforces the tool's required scopes, per-tool agent admission, exposed schemas, key argument and conditional writes. Determine which local declarations can change independently of both the manifest and the role-filtered discovery result. Preserve the existing meaning of a policy pin.

1. Capture only a normalized, versioned application description. Require exact agreement with the manifest's tool declarations. Compare complete private build artifacts offline. Reject ambiguous or unsupported input, cross-application comparisons, omitted coverage, duplicate names, malformed envelopes and extra fields. Never load candidate code in the comparison command or transmit a contract to a service.
2. Use the existing tool change and digest functions to report what a workspace with the baseline policy pinned would see. Changing the private comparison must have no effect on live access, runtime decisions, approval or billing. Report removals, tightening and loosening separately.
3. Compare old requests with new readers and new replies with old readers. Repeat in reverse for rollback. Bound structural reasoning to a documented fragment of JSON Schema. Require exact agreement with an independent exhaustive value-language comparison on a finite sublanguage. More general changes must leave the direction unresolved when inclusion cannot be determined. Include controls for swapped directions, optional output fields, numeric boundaries, changed agent admission, key semantics, scopes, unchanged schema with changed runtime behavior and refactoring without a wire change.
4. Exercise the packed generator and a comparison from a fresh application, including exit statuses, readable changes, a machine report and no leak of schema values or credentials. Keep the comparison useful in CI. Every changed declaration must remain visible for review, even with proven inclusion for the chosen schema fragment. A clean comparison can never certify equivalent handlers or approve an upgrade.

## Follow-up protocol · rolling admission limits · 27 December 2026

A gate can pass a local capacity check and each endpoint fleet can fit its global limits. Does this imply that an independently timed rollout fits too? Review one application, rollout domain, trusted inventory and fixed budget cut. Count concurrent reservations before authentication, after workspace identification and after routing separately. Allow one or both versions of a slot to be live only as the transition explicitly states. Treat an unaccounted replica or a duplicated slot as a failed premise.

1. Compare proposed bounds against enumeration of attainable charges on four homes. Exercise all five prefix cuts for the budget and the before and after versions of each of two roles, and both replacement assumptions for each role. Compute old, new and rolling peaks, the first peak prefix and number of excess leaves. Keep missing roles, duplicate names, inventory mismatches, overflows, reversed revisions and tampered bindings as negative tests.
2. Find a case where both endpoints fit but a mixture exceeds a geographic limit. Check a controlled intermediate grouping against both stages. Include overlap, an ungrouped pending reservation, an identified but unrouted reservation and retirement with outstanding work. A coarse local cut can charge a narrower budget group. A finer cut can charge it more than once. Do not average independent peaks.
3. Use the two measured demands from the billion-profile run to choose the groups for a synthetic rollout. Partition the 2,405 additional splits by first bit. Exchange those sets between two groups with 2,048 gates each. The budget uses depth 12 with 524,288 total slots, 131,072 per workspace and 6,144 per cell. Each gate has 128, 32 and 1 respectively. Compare exclusive handoff, overlapping replacements and an intermediate uniform cut. These are test parameters, independent of live service demand.
4. Include one gate and a compressed case with one million gates and a depth-24 budget. Exercise 65,536 explicit local exceptions. Check the extreme arithmetic, input size, elapsed time and process memory on installed Node 22 and 24 builds. Compare to an independent implementation and exhaust the small state space. No shared request counter, distributed lease, runtime inventory discovery or production throughput claim follows from this calculation.

### Amendment · propose an intermediate cut · 27 December 2026

The two-stage replay above used a hand-selected uniform intermediate cut. In the exclusive two-role study, 236 cases crossed a limit of three only in a mixture. Use those cases to test a proposed calculation of the finest common coarsening at each gate. Hold a mixed replacement when the declared overlap cannot be excluded. Leave endpoint failures, the absence of a retained gate and missing revision space for the operator. Never allocate budget or invent a revision on the authority's behalf.

Require both stages to pass the same full review with distinct references and an identical intermediate inventory. Check that every intermediate prefix is an ancestor of each corresponding local leaf in both cuts and that no commonly supported split is dropped. Include implicit depths and exceptional descendants above and below 12 bits. Exercise additions, removals, overlap, layout revision exhaustion, input mutation, group ordering and two stages whose intermediate inventory is individually valid but whose combined descriptions exceed a per-window limit. Keep original measurement files unchanged.

## Follow-up protocol · discovery within a workspace · 27 December 2026

A client has an app id, sometimes also a local tool name, and serves one agent or person in one workspace. Measure how much unrelated work it needs to see a tool. Keep discovery, selection, authorization and execution separate. Use the existing MCP core surface, the actual gateway, isolated transports and no external effects.

1. Use 1, 32 and 256 installed apps with eight visible tools each. Select the last app. Compare enumerating every page on `/all`, listing installed apps, searching one app for three results, describing one specified tool, and checking two reviewed descriptors. Count client requests after initialization, workspace catalogs and entries returned by Accounts, token exchanges, downstream initializations, notifications, lists, contacted app ids and application calls. Compare first use to an immediate repeat with the gateway clock fixed. No timing or live traffic inference. Reproduce the counts independently from the protocol.
2. Exercise an existing first-party MCP catalog and a generated SDK application. Include a tool name that a major client cannot list, a read-only caller, no matches, a product that failed to answer, missing and changed descriptions, an incomplete result and scope filtering. No lookup should silently widen into workspace search, invoke the target, accept another app's description, or pass remote prose to a model as trusted instructions.
3. Test a bounded agent host against changed schemas, labels and stale discovery. Require fresh verification of the caller on each dispatch, a fixed allowlist, a setup bound separate from the action budget, and no proposed action or attempt entry after a failed comparison. Show that a cached match does not imply an action can run. Keep a local change outside the visible descriptor as a control. The private release review, current service checks and ordinary policy paths remain necessary.

### Amendment · compare one downstream list page · 27 December 2026

Two separate descriptions can agree with a local contract even if the first release exposed only one of the tools and the next exposed only the other. The isolated gateway reproduced this across a cache expiry. On 256 products, individual lookup also reads 512 catalog entries through Accounts for two names. Test an optional single-request comparison that preserves the existing core tools and their input schemas. Keep the individual mode for existing gateways.

1. Negotiate an experimental, versioned MCP metadata key. Bind a canonical selection of 1–25 distinct local names, one application and the existing first description. Return a digest of the selected descriptors only from one scope-filtered application response. A checked response can still be cached, incomplete as a statement of service behavior, or superseded. Never infer current access. No silent change of mode for older peers.
2. Reject mismatched application, anchor, names, browser-visible descriptor, digest, profile, malformed or split page, repeated selected tools and incomplete pagination. A collection assembled across pages cannot establish co-observation. A complete multi-page list may qualify when all requested names are together on one page. Check an unrelated hidden tool, partial failures, a directory removal, stale cache and current policy refusal. Keep app metadata separate from gateway metadata.
3. Repeat the earlier full experiment plus a single-page comparison on the same releases and profile counts. Test one and 25 selected descriptors. Cross-check canonical inputs and examples in another language. Record compatibility with the earlier gateway and published SDK exports. Do not change a required tool argument, the number of core tools, the downstream action policy or the wire format of an ordinary call.

### Amendment · directory work per product · 27 December 2026

The first gateway trial injected a complete directory. Accounts actually reads the installed products through its database adapter. The pinned adapter defaults to 100 results for an unspecified limit. Test both the actual returned ids and the cost of populating the directory. Do not assume the synthetic 256-product gateway fixture proves the 256th product can be discovered.

1. On the real local Accounts database adapter, seed one workspace with 1, 99, 100, 101 and 256 active installations. Give the final installation a scope required by an agent. Verify full listing coverage against the installed set and direct checks. Count adapter reads when enumerating and when asking about one id. Record the baseline before changing the read path. Inspect the access plans for the two equality lookups.
2. Retain the existing person and agent token, registration, installation, effective policy pin, scope intersection and membership checks. Compare a one-app lookup with the filtered complete catalog through actual HTTP handlers. Test unknown, uninstalled, inaccessible, disabled, invalid and duplicate filters, revoked membership, a changed declaration, and a gateway using a directory that ignores the filter. Include cross-workspace and application-type controls.
3. Exercise bounded chunks immediately before, on and after their edges. Verify the real active set, including late installations, while normal user requests can still see just their own apps. Compare full and targeted adapter work. A correctly authorized single-product request should require no reads of unrelated installations. Confirm the resulting query plans in SQLite and run the service migration tests. No result implies a fixed cost on a remote database, atomic multi-page visibility, or support for unlimited products per workspace.

### Amendment · one release across many installations · 27 December 2026

The reverse lookup in `apps/accounts/src/clients.ts` asks for installations of a changed product. ADR 0026 requires a workspace audit for each active installation when the operator changes policy declarations. The earlier directory trial looked at the other direction. Count both the notices and the work done by the service.

1. Through the operator's review and registration routes, change one declaration and add another. Exercise 1, 63, 64, 65, 99, 100, 101, 256 and 4,096 active workspaces. Keep obsolete, absent, partial and current pins in the same set. Include a removed installation and an unrelated product. Compare pending counts with `pendingToolChanges` from the contracts and verify the unchanged pin bytes. Count duplicate, missing, extra and incorrect notices independently. A repeated identical registration must append no new workspace changes.
2. Measure SQL operations across the registration, separate writes from round trips, and check the selected query plans. Share work among equal policies without equating workspace identity or exposing credentials. Compare at least one high-diversity and one repeated-pin case. The worker must not load an entire cross-workspace installation list or issue a database round trip per installation.
3. Test disagreement during the write, interruptions, and replay at the chosen consistency boundary. Make the costs and remaining gaps explicit. A completed workspace notice cannot grant, delegate or approve anything. A successful local run cannot certify D1 throughput, remote registration atomicity or a bound on the number of workspaces per application.

### Amendment · declaration publication and capture · 27 December 2026

The first grouped reader at `700b07a` records the operator registration and its workspace audience together. It does that **after** the OAuth provider updates the web client. Interrupt a later provider step and observe the active declaration, the operator record, the queue and the workspace notices separately. A completed delivery test cannot rule out loss before capture.

1. Through the real operator route, interrupt immediately after the web update. Simulate a failed capture during the SQLite update and an interrupted or stale competing edit. Check the stored declaration and every audit result. Preserve the original policy on failure of the combined write. Require a durable audience on successful activation even if the operator request later fails. Test a retry with identical declarations.
2. Keep the opaque review reference separate from credentials, policy pins, caller permission and release ids accepted over public APIs. Verify the client, previous and proposed tools at activation. Check removal of the last tool and a concurrent no-change update. Keep the existing operator success record distinct from the instant a policy changes. Include the absence of an authority credential in stored notices and the erasure of an IP between preparation and activation.
3. Exercise the provider's actual metadata representation, the migration parser, local D1 and credential rotation. Compare with the earlier statement counts. Changes to client links, secrets, native clients and the identity provider as a whole remain outside the atomic declaration write.

### Amendment · capture work inside SQLite · 27 December 2026

A constant statement count at `07d4b80` still permits a full sort over many copies of a declaration. Test the actual publication trigger with the smallest audience, 4,096 grants, 65,536 grants and a second set of 65,536 unrelated installations. Repeat at 4,096 with wider declarations near the operator's 64 KiB fetch limit. Include unique pins, skew, removed grants, exact and partial groups.

1. Use separate local processes and databases. Apply the Accounts migrations to SQLite. Record page size, pin bytes, captured group sizes, logical data bytes, approximate virtual machine steps, peak resident set, CPU and wall duration. Use a fixed in-memory temporary store to expose sort cost. Keep the public API trial separate.
2. Compare all selected recipients, identities and raw declarations to an independent individual projection. No workspace may appear twice. Only an active grant of the subject app qualifies. Keep the policy comparison and workspace append path invariant.
3. Seek a construction which avoids sorting repeated wide policy bytes per workspace while preserving the input and the 256-address limit. Measure sparse, repeated and all-distinct cases, including a query plan without automatic indexes. Reject a candidate with quadratic behavior on distinct inputs. Capture remains a single database transaction with at least linear membership work. Treat local timing as exploratory and do not infer a remote capacity limit.

### Amendment · distinct wide histories · 27 December 2026

The initial 4,096-workspace wide run stored about 235 MiB of declared policy input and the first short-reference candidate substantially reduced sort space. Repeat with that many different wide declarations. Keep the input generator bounded separately from the measured SQLite process. Measure retained page allocation including freed pages, since a smaller resident footprint can move costs to the database file. Compare a temporary distinct set with an explicit keyed relation and a bounded-memory alternative. Require exact individual agreement, no temporary rows remaining, no difference with automatic indexes disabled and the prior control preserved. Include two opposing run orders and assess database space as well as CPU before choosing a policy.

## Follow-up protocol · giving a model one decision · 27 December 2026

A trusted host can already review an agent's full call. A model should be able to propose useful content without seeing the full contract, injected identifiers or policy metadata. The existing resident model adapter maps unreadable argument JSON to an empty object. For a read whose fields are all supplied by the host, an empty object could be interpreted as a valid instruction.

1. Exercise the same bounded agent path and the resident model adapter with a deterministic local provider. Retain the existing principal, catalog, permit, budget, provenance and durable write rules. Do not send anything to a model service.
2. Bind each offer to one step. Distinguish an explicit decision to stop from an invalid reply. Reject missing, simultaneous and stale proposals, cross-turn replies, extra arguments, reused call ids and changes to protected fields before dispatch. A malformed argument object that became `{}` must fail even for a read with zero visible arguments.
3. Give the provider only locally reviewed descriptions, selected input fields and selected successful read fields. Inspect complete outgoing requests with distinct sentinels in every private position. Leave credentials, record location, expected version, operation key, full receipt, approval and error information with the host. Count bytes for these specific fixtures. Never assume field selection removes sensitive data inside a chosen value.
4. Require a trusted host decision on the exact resolved input. Exercise a revised draft, an authorized edit, a failed reply, durable reconciliation, retained provenance, a terminal refusal and changed release. Verify an installed generated project and one in-process service integration. Distinguish a model interface test from a measurement of model judgment or quality.
5. Independently compare a step-bound session to the controls of accepting an empty fallback and checking only a tool name. Include an old reply for a different record with the same visible schema, a second simultaneous call, an interrupted turn, duplicate ids and a submitted operation whose reply was lost.

## Follow-up protocol · the cost of retaining a split · 27 December 2026

A minimum cut for one closed interval can be expensive to follow repeatedly. Retaining every subdivision also has a cost. Evaluate a private replay with a known initial cut, a contiguous sequence of equal-duration intervals with independently required cuts and three positive integer prices. Charge one price per additional cell per interval and separate amounts for opening and retiring each internal prefix. There is no forced retirement after the last interval. A required cut is available at the beginning of its replay interval. This is a conditional cost comparison, with no SLA or forecast claim.

1. Compare immediate tracking, never retiring, retiring when cumulative spare capacity would cost at least a merge plus a later split, and the minimum cost with complete information. Seek a proof for all prefix trees without encoding or rollout constraints. Test the end of the horizon separately. Require the causal rule to cost at most twice the minimum plus the opening price of the splits present initially. Look for examples where the initial term or the final interval matters.
2. Check the minimum independently by dynamic programming over all cuts of small complete trees. Verify the causal result after every prefix of each history, including equivalent encodings of a complete level, rotating hot ranges, a single burst, sustained growth, idle tails, abrupt endings, a return to a handful of records and changes at the exact break-even interval.
3. Check every required slot. Reject missing, repeated, out-of-order, mismatched, invalid or numerically unsafe input. An incomplete or infeasible demand review must never turn into an idle interval. Check the exception count at each instant. When a cut exceeds the current representation, distinguish the mathematical cost from a deployable proposal. Verify the smallest encodable refinement of a final cut separately.
4. Use the measured profile and activity aggregates to construct replay inputs without regenerating user-level data. Identify every synthetic price or time assumption. Include one uniform subdivision over all 16,777,216 homes for thousands of intervals. Retain only work proportional to the input, tree depth and reported decisions. Compare against direct prefix sets at manageable depths and independent analytic counts at the full depth.
5. Exercise the installed packages on two runtimes. Feed a candidate through the existing journal and a live gate with an active ticket. Show that a fleet budget remains a separate check. Do not move data, register a layout or change a deployment on the strength of a replay.

### Amendment · cost of an interactive history · 27 December 2026

A first import experiment pulled in 95 third-party sources for `reviewLayoutHistory` alone. Record the installed bundle and compare against an implementation with the same lexical validation for slugs and snapshot keys. Seek a combined placement, survey and replay bundle below 16 KiB minified with no external runtime. Require both recorded history replays to match, including exact decisions and costs. Recheck the existing SDK and schema declarations. Keep the independent size ceiling on routing alone.

## Follow-up protocol · trying an app from a terminal or MCP client · 27 December 2026

Field Notes already has a scripted service test and a simulated gateway. An external developer should also be able to try the actual compiled service with an unmodified agent client or type one call at a time. The development process must start with synthetic data and **no** workspace credentials, network listener, paid account or production access.

1. Use standard MCP over UTF-8, newline-delimited stdio. Keep instructions, tool schemas, typed arguments, live membership and results consistent with the application. Require initialization. A caller cannot choose the principal, issuer, destination, grants or installation over the pipe. Use an agent by default. Start read-only. An operator may opt in to saving test data when starting a new process. No user messages can change that choice.
2. Exercise the packaged example as an external process using both major generations of the official Python and TypeScript MCP clients. Test the default, explicit write mode, negotiated version, a multilingual save, version conflict, exact replay, receipt and isolation after restart. Preserve the independent HTTP transport tests. Test another generated app id, command-line use without a model, and a clean offline installation.
3. Check arbitrary byte boundaries including the middle of multi-byte characters, several records in one read, CRLF, invalid UTF-8, malformed, excessive, incomplete and unsupported messages. Never execute a prefix of an incomplete frame. Verify any error before a dispatch or after an uncertain delivery. Never repeat a mutation because of an output failure. Ensure only complete JSON-RPC messages appear on stdout in stdio mode.
4. Require a bound on retained unconsumed data. Demonstrate input and output backpressure and a single executing request. Test unknown methods, notifications, calls before the handshake, reply id mismatches, duplicate initialization and a failed transport. Check for leakage of synthetic grant material or debug logs. Do not treat this fixture as a hosted agent, gateway, security boundary or deployment recipe.
5. Compare the declaration and package changes against the retained baseline. Keep the development host out of the production application graph. Connect the generated entry point to existing conformance tests. Document any new client or version restrictions and distinguish proven behavior from project responsibilities.

### Amendment · tool errors that resemble output schema failures · 27 December 2026

The first installed TypeScript 1.32.2 trial listed the exact tools and completed an edit and identical replay. The intentional key conflict threw a client error (`-32602`) instead of reaching the caller as an execution error. The server had advertised a strict record receipt and answered with a structured refusal in a different shape. The two Python HTTP clients had accepted this response. TypeScript 2.3.1 checks a different condition before applying the validator.

Compare a success-only schema, omission of the schema, an explicit union of outcomes and a successful record schema with error details outside structured content. Include a valid success, a malformed success, a refusal, a wait for approval and an uncertain outcome with the original marker. Send the error body a second time as a **success**. Repeat on both TypeScript clients after listing tools. Preserve known refusals and visible labels, enforce the exact successful record in the typed client, and require unchanged policy semantics, catalog comparison and private contract review. Keep approval and uncertainty distinguishable without parsing human text. Check actual responses through the existing application, owner and workspace gateway paths. Any compatibility change must include an adoption order for mixed builds.

## Follow-up protocol · stateless callers · 27 December 2026

The official clients succeeded in the [local trials](verification.md). None demonstrated a request pinned to the [2026-07-28 revision](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning). This revision reserves the numbers currently used for throttling, policy refusal and a failed policy decision. A request can also arrive before discovery. Simply adding a version to the handshake list would claim incompatible behavior.

1. Pin that revision with each second-generation client against the unmodified packaged server. Record success or the reason each stops. Observe probes and fallback separately. For HTTP, use real client serialization against the gateway. Keep test credentials and arguments out of the report.
2. Test opt-in support without altering the three legacy handshake versions, defaults, approved transport profile or established JSON-RPC codes on legacy calls. No production rollout. Accept discovery and a direct request without an earlier handshake. Validate per-message metadata, mirrored HTTP headers, request identifiers and result type. Test malformed and contradictory inputs before dispatch. Remove no mandatory action checks.
3. Examine the meaning of a retry after an unsupported version or header mismatch. Distinguish a failure **before** dispatch from any report a downstream application may return after dispatch, including a reserved code. Do not relabel uncertainty as permission to retry. Never use client or server display information as authority. Compare policy decisions, waitpoints, untrusted output and throttling on both paths.
4. Exercise the generated server through the actual transports. Compare listings, the same application receipt binding, direct calls, errors, pending and indeterminate results, cancellation and fresh process state. One client waiting for a reply must not cause unbounded buffering. Preserve output backpressure. Measure message and byte costs for a short workflow. Report any client that needs extra discovery or cannot use a mode.
5. Run the old client matrix unchanged, recheck package boundaries and size and document unsupported protocol features. Keep browser authorization and install policy with their existing services. An experiment with synthetic identities does not establish acceptance by an external vendor or approval to change the production gateway.

### Cost of a cold import · 27 December 2026

The first MCP revision helper used constants from shared validators and one object check. An isolated browser bundle took 477,761 minified bytes and 95 third-party sources. The incremental cost when paired with the gateway was only 3,981 bytes. The gateway, agent and app imports themselves use 495–574 kB. Inspect the dependency graph from an **installed** consumer, including runtime and type-only dependencies, before changing any checks.

1. Isolate the revision helper without any third-party runtime. Keep a single definition of the revision list and metadata keys. Continue exporting existing names and types. Verify exact byte agreement in both dialects and the malformed request controls.
2. Quantify the contribution from unrelated schema initialization, locales and necessary dependencies. Compare independent browser consumers with the same ES2022 minifier and pinned package graph. Verify emitted declarations, all prior contracts and names, runtime schemas, startup behavior and error text when applicable. Keep the Node and Worker builds usable. Never discard validation, locales in a shared global configuration or public APIs just to reduce the measured import.
3. Prefer small, reviewable changes. Preserve direct SDK subpaths, JSON Schemas, private contract comparison, the deployment profile and the installed smoke tests. Record alternatives which improve one measure but degrade another. No generic guarantee about a host application's code size.

### Amendment · conformance and a negotiated fallback · 27 December 2026

The older `clients.modern` rule sends an empty discovery request with only a version header. It always attempts the handshake even if discovery works. A server could therefore fail a real per-request list or call and still pass. Run the published conformance check through a recording transport before and after the correction.

1. Compare a handshake-only server with a server offering both wire formats and one refusing an otherwise well-formed discovery with a recognized modern error. Use the unchanged client profile. Check every header and request body independently of the server under test. Count authenticated calls and exclude bearer values. A successful discovery must result in a per-request list and one call. A malformed or incomplete success, reserved error or request mismatch must stop without invoking a tool.
2. Exercise the actual Accounts authorization flow on both branches. Repeat the full agent workflow with opt-in transport, catalog comparison, lost reply, receipt, trusted model decision, independent event publication and removal. Preserve confirmation across a protocol change between operations. No service deployment or use of external credentials.
3. Verify that malformed requests on a per-request connection omit an unreadable id, valid ids are echoed and ordinary notifications never execute a command. Keep handshake behavior intact. Exercise application and gateway throttling offline. Require the correct rate-limit code on each path and retain the established one-argument contract. Re-test all applicable examples, independent clients, bundle ceilings and compatibility.

## Follow-up protocol · separate colliding records without renaming them · 27 December 2026

The first billion-profile census has 22–104 records per logical home. An overloaded home is indivisible under the v1 cell layout, even if it contains independent records. Removing a load limit or giving an actor or retry its own writer would change the contract. Compare a finer **physical** placement with the unchanged v1 grouping. Keep upgrades explicit and private. Never infer a migration from a planned boundary.

### Fixed number of destinations

1. Use the same single-workspace population, same installation-independent `homeOf`, equal weights and the original 90% demand concentration. Compare one destination, the depth-12 baseline, a non-power-of-two count, nearest whole-home boundaries and boundaries in the total order of (home number, workspace id, subject). Try one record, five, an empty input, repeated keys, a work unit exceeding the target, an oversized home and a highly unequal distribution. Preserve the distinctions between single-record ordering, admission limits and a storage decision.
2. For a given number of destinations, target equal shares of a single positive integer resource. Minimize the absolute cumulative error **at each boundary**, breaking ties toward the earlier prefix. Derive a peak-load bound. Test whether the result minimizes the maximum share, and record counterexamples if it does not. Reject unsafe arithmetic, stale or incomplete intervals, differing totals, unsorted or repeated observations, and inconsistent address claims. Do not require private individual records from every home. Explain the trust required of the reporting process.
3. Check small ordered populations exhaustively with an independent direct oracle. Use an installed application to repeat measurements on Node 22 and 24. For the billion-profile experiment, verify the aggregate against the earlier complete histogram and recover the exact boundary populations with streaming passes. Use an independent computation to verify decisions, extremes and movement. Include the actual most populated home and its authenticated address inputs. Record resource usage, observation volume and sensitivity to the chosen count. Separate asking for a new balance from the existing local-subdivision rule. Report movement from both a local change and a global replan.
4. Keep a direct lookup inexpensive for an application that does no planning. Exercise equality, neighbors and boundary values, workspace and product isolation, and the difference between an operation key and a subject. Check a complete ordered route, copying and rejecting inconsistent inputs, arbitrary colliding keys, an intentionally indivisible record, and behavior of a key newly seen after the sample closes. Never expose a private boundary to a model, public manifest or untrusted caller.

### Physical adoption

1. Keep the versioned prefix directory and its first subdivision unchanged for small installations. An existing trusted writer may opt into new subranges by a separately reviewed maintenance action. Require the same independent authorization, a consistent on-disk decision, containment guard in every transaction, exact row movement and post-interruption recovery checks as in the original physical subdivision. No empty child from a split through the sampled records. Preserve a single active writer per full key and handle decisions in arbitrary arrival order. Keep the private activation rules distinct from load-shedding and the caller protocol.
2. Exercise an actual pair of records sharing the same home, different workspaces, writes from authorized agents and people, their exact evidence, queued events, a failed or denied attempt and stale handles after moving the writer. Test failure during copy and after commit, compare with independent reconstruction from the database files, and keep the host-level durability limits explicit. Check rollback and adoption by older readers. Never claim a distributed transaction, a global service rate or a live deployment.
3. Use synthetic, local data only. Recheck existing release compatibility, all prior placement vectors, bounded bundles, a generated app and the independent protocol checks. Keep the original census, weighted experiments, previous overload decisions and failure cases. State exactly what an operator can infer from each.

### Amendment · exact peak with compressed load sequences · 27 December 2026

For a fixed destination budget the first planner minimized each boundary error independently. In [174,752 small samples](evidence/range-cuts.json) the resulting peak exceeded the best feasible contiguous peak in 12,835. Exact record detail raised the peak over whole-home snapping in 258 of those samples. For weights `[2, 3, 3, 2]`, three targets gave `[2, 6, 2]` while two complete homes of five fit. Add a separate option for operators who can obtain a consistent ordered **weight sequence**.

1. Minimize the maximum load with *at most* a given number of nonempty, contiguous destinations. Among these minima use the fewest destinations. Preserve the single-record lower bound. Provide an independent rejection witness for one unit less at the optimum and a deterministic tie rule. Do not claim minimum movement, geography, failure independence or support for splitting a single record.
2. Require counts of consecutive equal weights from one closed snapshot, with explicit work and memory limits. Test totals at the largest safe integer, one indivisible record, uniform runs exceeding a billion records, adjacent runs merged across a page, empty and inconsistent rows, overflow, exhaustion, wrong snapshot, reordered keys and conflicting endpoint evidence. Separate the weight decision from the information required to bind it to private addresses.
3. Repeat the small enumeration on Node 22 and Node 24. Check both optimality criteria against all feasible ordered cuts. Use a private Pro model to compare the result independently. Include a control which loses the order but retains the same weight histogram. Compare the number of positions and planned movement for count and activity. Distinguish boundary approximation from peak load.
4. Use the original population at one million and one billion. Obtain the true order of the highly weighted accounts without sorting or retaining the entire population. Read actual split points from verified profile observations. Independently recount the weight sequence and peak. Report memory, sample acquisition cost, and time of the optimization itself. A concentrated demand model or an in-process optimization is no endorsement of any placement on a real service.

### Physical trial · one full home, one process failure at a time

Use the lowest numbered maximum from the independent billion-record recount. Confirm every supplied synthetic identifier through the installed SDK. Check a whole-home sample, the nearest-prefix result and the minimum-peak result at eight destinations. Issue interleaved authenticated edits, preserving immutable evidence, pending delivery and local access state. Use the same private files for three stops of a disposable child process, during copy, before commit and just after commit. Check outcomes from the retained parent after each stop. A successful adoption should retire the old handle, refuse a stale or foreign handoff, preserve original receipts, enforce independent access and publish the original event set. Verify all source rows and the complete directory independently from SQLite before draining. Separate copied roster entries from serial record state and distinguish a refused or lost reply from an event acknowledgment. Compare both supported demonstration runtimes on Linux. Test a separate cross-workspace pair and a record created after closing the sample in the generated consumer.

## Follow-up protocol · pressure inside a shared home · 27 December 2026

Putting two records on different writers does not change a shared concurrency cap. A large cap on the home alone can instead permit every active task to target one writer. Test a second, private per-interval ceiling on top of the established admission gate.

1. Keep total, verified workspace and cell accounting intact, including the reservation held before authentication. Use a complete application partition with one safe nonnegative ceiling per position. Zero should stop new work in that position. Do not expose a private boundary in a refusal or alter the public rate-limit envelope.
2. Account for pending, identified and routed work, including caller timeouts before a handler settles. Respect a shared base gate and the base's own layout changes. A new private budget may replace an older one only when its revision advances, the caller's revision matches and every active address fits simultaneously. Include a control that drops a live charge and another that releases by the old position. Exercise release after several changes, duplicate release, invalid inputs, exceptions, scope changes, retirement and newly seen records.
3. In a finite two-position study, compare a direct recount of all live tickets with the implementation. Use at least two colliding records and a third address. Include shared workspace pressure, endpoint ceilings, refusal, a live change to the boundary and a conditional refusal to adopt. Replay the installed application, check the original fleet budgets and compare the same workload with only one cap on a home. No assumption of a cluster-wide counter, a capacity estimate from each local admission result or a durable writer transfer.

## Follow-up protocol · grow under a migration budget · 27 December 2026

A new global balance at 4,097 ordered positions can assign roughly half of the records to a different index than a balance at 4,096. Changing every index is not even supported by the on-host subdivision primitive. Keep the two earlier objectives and observations. Compare a third decision for an existing deployment.

1. Retain every current boundary. Limit both the total number of positions and the number of distinct existing records belonging to positions which must be retired. Minimize the maximum integer load subject to both limits. At the optimum minimize the number of retired records and then the number of positions. Give the reason a peak smaller by one would fail and use a deterministic tie rule. A budget of zero changes nothing. Include an empty interval amid active writers and a uniform plateau with no possible improvement using one more writer.
2. Reuse consecutive ordered weights. Check against independent positional control totals using the same snapshot, application and physical prefix. Require the actual neighbors of each proposed cut in the same prior position. A private, reviewed schedule must be executable by subdivisions, including after reload. Report both the number of records touched at least once and the total record copies for that schedule. Keep the maximum number of recopies per affected record as small as possible for the selected final intervals. Do not claim minimum bytes or constrain physical copies by an estimate for distinct keys.
3. Enumerate every feasible original partition and further subdivision for small integer workloads. Compare all three objectives and all witnesses. Include no-op plans, decisions that hold on movement alone, inactive intervals, misplaced evidence, very large totals and repetition at actual shared homes. Compare the installed package on both demonstration runtimes. Confirm that a balanced binary schedule and a sequence cutting off one position at a time give the same placement but can have different copy costs.
4. Apply the planner to the original million and billion samples using the depth-12 prefix deployment, measured occupancy, hot ranks, equal or concentrated activity and multiple movement budgets. Check the choices independently. Distinguish changes of an ordered index from an actual retired writer. Demonstrate the reviewed cuts on disposable physical owners with exact row counts, unchanged neighboring bindings, re-entry after uncertainty, authorized observations and receipt recovery.

### Amendment · the same depth with less copying

The first binary schedule bisected the number of final positions. Exhaustive enumeration found 626 affected intervals where a lower copy count was possible. In particular, weights `[1,2,1,1]` can produce ranges of sizes `[1,1,2]`. Putting the two-record range closer to the root takes six record copies instead of seven at the same maximum depth of two.

1. Keep the selected placement, budgets, and minimal worst depth. Among those orders, minimize copied records wherever a bounded calculation permits it. Expose use of any heuristic. A large request must have a documented worst-case memory and work ceiling. Never increase copies over the original median schedule.
2. Keep the original reports. Independently enumerate binary trees that respect the final order and compare achieved depth and copies with the best at that depth. Distinguish a cheaper but too-deep tree. Measure repeated counts, powers of two and large populations, exact totals beyond safe-number arithmetic, and the largest supported position count. Rerun the physical checks and the small grid on both supported runtimes.

## Follow-up protocol · portable private intervals · 27 December 2026

A reader of the current prefix files can validate their structure using the version 1 schemas. An interval child or an intervening split requires the newer reader. Keep the prefix representation and its meaning intact.

1. Export versioned machine-readable shapes for interval partitions, bindings and permanent decisions. Keep the same coordinate and exact record order. Include a complete transition from a v1 parent, a v2 parent with a nontrivial bound and a retained older sibling. Admission and storage remain separate. Validate duplicate identities, malformed bounds, incorrect homes, cross-app subjects, row accounting, prefix containment and both exact and whole-home pivots.
2. Compare the pure directory with the wire parser and its JSON round trip. Derive the current partition from an actual owner tree to avoid retyping sensitive boundaries when calculating a growth window. Require identical routing for fresh subjects, existing subjects and keys on either side of every boundary, including a single home shared by several workspaces. Include a portable ordering case where Unicode scalar order and UTF-16 order differ.
3. Check every fixture against a separate JSON Schema implementation. For inputs that pass the shape, implement an independent reader for interval placement, transitions and counts. Preserve old examples and measure client cost, declaration compatibility and import isolation on installed packages. Record explicitly which assurance requires current private operator state.

## Follow-up protocol · dense signals and repeated decisions · 27 December 2026

The million popular subjects in the billion-record population produce 1,998,043 ordered runs under the current weighting. That fits below the 2,097,152 input limit. Even three million unrelated adjacent weights can exceed it. Repeating the same scan for each migration window also charges the caller for an unchanged observation.

1. Compare one-shot calculation with a private reusable run index under the same controls. Reuse the ordered billion-record input and the 54 retained-boundary requests. Compare all loads, neighbors, decisions and prices. Measure construction separately, count actual source reads and distinguish a warm index from first use. Keep the run ceiling for this path.
2. Add an optional private paged index for a closed, immutable source. Keep its storage and runtime imports separate from portable routing. Bound input length, pages, resident index and cache bytes. Handle a short last page, counts at page transitions, changing totals, reordering under unchanged totals, out-of-range inputs, corruption on reread, and an arm that can never fit. A detected inconsistency must stop the review. Never rely on a consumer remembering to cache edges or inspect per-record sums by hand.
3. Compare equivalent observations as dense pages, single-record runs and merged runs. Include independent search over all small legal boundaries with both growth and free placement. Check safe-integer extremes, repeated queries and zero available cache. Check the binding after the index has gone out of scope. Distinguish changes to a source that are visible on reread from an entirely new externally approved snapshot.
4. Reuse the original ordered synthetic records at one million and one billion. Assign an integer activity measure 1–254 to every rank, alternating parity so consecutive weights always differ. Store the actual sequence on disk. Compare at least 4,096 and 4,097 free positions and existing depth-12 writers under multiple movement limits, including the smallest budget that attains a selected improvement and one less. Verify with independently priced contiguous intervals, global and per-position totals and the exact adjacent subjects of the selected cuts. Record build, lookup and binding costs separately. Do not infer a serving rate from offline calculations.

### Amendment · cross the runtime and storage choices

The original address verification for one billion records used Node 22. The peak load trial used Node 24. The separate growth and dense tests used both. Repeat the entire population procedure against a single, installed candidate on each runtime. Generate new raw inputs independently for each trial and recompute the independent results. Check every address against the count partition, solve both full-census objective functions on each runtime, and verify all sparse, repeated and dense migration outcomes against the recorded population. Retain the first trials. Compare decisions and counts only. Use one placement worker per run so the timing also includes a different parallelism setting for the directory replay. Report any failures and the exact limits of this additional evidence.

## Follow-up protocol · shared records and agent context · 27 December 2026

A record change can announce only its local version. For publishers that want another product to see a card and its relationships, test an explicit opt-in built on the existing Graph (ADR 0015 and 0067). The log and its webhooks have their own recipients. An audience governs visibility in Graph reads. No title, link, audience id or other payload intended only for an individual may enter a broadly delivered event.

1. Compare arrival order, event time with the current additive links, versions restarted for each installation, and a complete view with a monotone per-subject revision. Check all delivery orders on small histories including removal of one link, deletion, restoration, tied and regressing clocks, a change of installation, omitted intermediate events and duplicates. At every prefix compare with the latest accepted owner decision. Include a second workspace, colliding placements and a separate publisher of an incoming link. Exercise the actual SQL statements, interrupted batches and repeated publication. Preserve the existing behavior of unmarked subjects.
2. Require an affirmative choice of audience, declared kind and event types, an explicit link set, grant checks, one atomic change including delivery and exact replay of the original intention. Changing only the shared projection must not reuse the operation. The default path must keep its original wire representation. Test owner transfer, retirement, an incompatible bus and withdrawal. Expose the cost, retained state and limits of the new mode. A received receipt alone cannot establish Graph visibility.
3. Exercise the three existing context tools through a real workspace gateway. Check identity, label, resolver, alias handling, page direction and bounds. Never follow a name supplied by a card or convert an alias to a write target. Hold the reader to one configured workspace and principal. Check a machine graph token, withdrawn permissions, a restricted record, lost responses, truncated claims and a changed neighbourhood across calls. Compare both MCP profiles.
4. Pin any model context to host-selected fields and an exact record. Bound input and output. Keep the graph label in trusted host state through the next policy check. Ensure an offer can neither change the selected record nor issue an unrelated action and that simultaneous steps cannot lose the label. Measure a complete cross-product example with synthetic data. Keep model authority, routing and publisher grants separate.

## Follow-up protocol · work per visible neighbourhood · 27 December 2026

The two Graph reads for an agent brief have bounded output. The service can still issue three or more SQL statements per candidate in a walk. A placement diagram cannot establish the number or cost of those statements.

1. Freeze the current reader at `7ccced1`. Compare its results on static installations with an independent graph on the visible subgraph only. Derive the expected visible records first. Remove restricted records, tombstones and **all** their incident links for a reader outside the audience. Keep bare references and tombstones visible to this reader according to the existing spec. Compute alias closure in both directions, canonical name, card, breadth, selected edges, ordering and cuts. Check memberships, teams, the owning product, a gateway machine, an unrelated workspace, a bridge through a hidden record and hidden matches before a visible result. Agreement with documented visibility takes priority over matching a previous implementation.
2. Measure logical statements in a real SQLite implementation and the local Workers D1 runtime. Separate calls from rows visited and records returned. Use a single record, 59 and 199 neighbours, a two-level walk, a high-degree hub, an all-alias group, multiple aliases per record, one long chain and search. Keep full source and controls available. Show whether the proposed approach fits the request budget and 100-parameter limit. Include adverse cases, query plans and a cost comparison for additional storage if needed. Do not project local wall time to production.
3. Compare batched lookup with serial admission, including deduplication within a batch. Preserve limits of 32 names per node, 200 nodes per walk, 500 relation rows per step and 50 search results. Report incomplete identities. Never silently cap the number of candidate aliases across unrelated seeds. Test an exactly full component, one additional member, dense links among all members, a broad set of independent components, reverse-only links, cycles, duplicated paths and ties. Check visibility in node summaries, activity, search, neighbourhoods, fitness and agent context. Record any differences for truncated groups, concurrent changes, app versions, SQL engine and deployment.
4. Use identical fixtures on Node 22 and 24. Measure the real two-product example separately. A bounded query result does not imply bounded data scanning, elapsed time, sum of per-tenant requests or throughput of the shared event bus.

### Amendment · unrelated work in one workspace

The first local query plans used an entire workspace's arrival index for recent events. A reverse relationship lookup could also read across the workspace when the chosen order favored a different index. An empty or recent-only event table is a weak control for both. Before optimizing, add a single visible record with one relevant event and at least 10,000 unrelated later rows, a two-name record with interleaved events and long unrelated histories, an active single subject, a node with unrelated claims and a tiny neighbourhood in the same large workspace. Keep the filter on restricted event types ahead of the result limit. Check the newest eleven valid rows against arrival order. Count visited rows in addition to statements. No assumption about the ratio of readable records to unreadable ones.

### Amendment · adverse alias shapes and migration order

The fully recursive prototype reduced sequential reads on a 32-name chain. In a search page containing repeated names for the same four components, overlapping recursions repeated the same work. Compare one bounded map of neighbours per batch with independent queues in the SQL engine. Include a hybrid that uses speculative reads only for deeper chains. A prefetched name must never grant reachability. Repeat with the reverse alias index missing. Include all 59 or 199 visible neighbours with 32 names each, both one-hop fans and chains with different orders of discovery. Force 32 names plus one, 200 visible nodes plus one and a graph where hidden entries would fill the page. Report effective call budgets at the extremes. Distinguish the nominal request ceiling from the total work of admission, authentication, content publication and aggregation.

### Amendment · wire budget for agent briefs

A gateway asks for at most 60 nodes to construct a 16,000-character brief. The default neighbourhood also transfers the real records and all aliases behind each node. Measure plain and worst-length titles, large cards and long identifiers with one and 32 names per visible node. Cross the size of the response with the current gateway input budget. Compare the full result against one that carries only the data the gateway consumes. Check identical assembled bytes, source identity and omitted-data flags. Require the default Graph response to remain available. Check both service update orders. A byte limit counts actual streamed bytes, including chunked and multibyte data. A failed or aborted read must not yield a partial answer.

### Amendment · brief assembly

A 60-node response with long URNs, 32 names per node and heavily escaped cards arrived at the gateway in 300,893 bytes using the reduced view. The first working gateway serialized the shrinking document on every removal. Compare a single initial measurement and incremental removal with that implementation. Retain stable output order, identity, aliases, cut flags and all edge-removal choices. Exercise every integer budget for several small graphs, including supplementary characters, JSON escapes, activity and claims. Recheck the 16 large fixtures and report alternating call timings for assembly alone. Do not treat these as endpoint latency.

### Amendment · late relationship pages

The SDK asks for at most 100 related records on each side of a record. A cursor is a pair in the same order as the index. Check the first page, a deep continuation after at least 10,000 earlier links, a transition between equal first-key values, a hidden run and the last page. Compare the current disjunction with a strict pair predicate in SQLite and local D1. Preserve order, hints, the reader filter and every encoded cursor in the ordinary response. Include an unindexed endpoint, a readable tombstone and a record hidden from the gateway. A gap in visibility can still require extra reads.

A full page in both directions may include an outgoing hint alongside a more recent card, plus IDs for the events that made the links. The gateway never displays these IDs or a hint alongside a card. Test a full pair of pages with large valid cards, hints and names. Keep the ordinary view. Compare assembled relationship entries and continuations with a projected view. Preserve the byte ceiling even if either service updates first. A per-call cap can still reject a result.

## Held record changes · 27 December 2026

Starting at `199d6a6` the caller can reserve a change and retain a handle. The gateway can later run it, but an ordinary status read can return retained tool data. An agent turn closes on submission. Study a fresh, separate host decision after a restart.

- Observe the waitpoint without sending the change or returning its output. Distinguish the gateway's observation, the host's reservation and the owner's matching commit evidence. Check a kept result shaped like a status, a missing result, a missing handle, an absent receipt, receipt disagreement, expiry, changed policy, a different principal, and interrupted delivery.
- Bind a decision to the original full request. Vary app, tool, principal kind and id, workspace, record, arguments, expected version and operation independently. Include a key supplied only as metadata. Keep payloads, bearer tokens, URLs, model input and receipts out of persistent caller state. Retain the source label and erasure index.
- Require a fresh, synchronous trusted decision on the exact proposed edit. Test two independent hosts, process restart, a stop before dispatch, loss of a committed reply, cancellation and erasure while waiting. Count authorizations, attempts and record effects separately. Evidence of an already completed change should be usable without a second send. A missing receipt alone never licenses a send. No host retry after an uncertain attempt.
- Keep the original approval path and both MCP revisions. Test the actual gateway, policy, approval store, Accounts exchange and app together, including a held tool whose local policy floor still refuses the approved request. No model method or approval token grants permission. Examine behavior with an older gateway, an older host and mixed versions on one private store.
- Report progress limits. A stale, unreachable or incompatible authority may prevent a change. The application still owns retention, approval procedures, withdrawal and any human intervention.

## Durable pull workers · 27 December 2026

At `cf90ec7` Events has a durable pull API alongside webhooks. The SDK can page the log but cannot manage leases. Evaluate the existing service and an SDK worker against ADR 0024 with a current installation and explicit subscription.

- Distinguish creation of a named position, its identity, a delivery lease, the worker's local commit, and the bus acknowledgement. Bind all mutable actions to the exact caller scope and consumer that supplied the lease. Check reuse of a name after deletion and changed filters. Preserve old endpoints, test a mixed deployment, and do not silently fall back to a weaker action.
- Exercise two workers, independent records, one busy subject, missing subjects and unrelated workspaces. Include an acknowledgement lost before and after acceptance, competing lease renewal or redelivery, rollback, retry exhaustion and a dead letter put back. Test delayed, hidden and removed work. No second reduction on a duplicate. Never confirm an acknowledgement without a matching bus result. Preserve subject order for outstanding deliveries and distinguish order from an application's revision checks.
- Check the same transaction identity when a pull and an authenticated webhook race for the same reduction. Verify a stale installation or withdrawn filter cannot apply a new reduction. Never allow an asynchronous callback to run beyond its transaction. Bound both response bytes and work per worker pass.
- Measure current query work for an empty queue, sparse filters, later pages, 500 matching events with large valid payloads, 100 independent subjects, a blocked subject and a busy delayed queue. Compare fetching candidate bodies before selection to fetching them only for actual deliveries. Verify logical results separately from request timings and local D1 work. State remaining costs and the limits of a single shared service.

### Sparse event filters and lag

The pull control in `0ec719b` reports 120,046 D1 row reads for ten matches after thirty thousand unrelated events. The first change to lease processing still read over 120,000. Evaluate a single index ordered by workspace, type and sequence. Compare direct exact lookup with a bounded merge of type ranges for wildcard consumers. If enumeration cannot cover the scope, use the ordinary ordered log. Preserve the snapshot boundary against an arriving unlisted type. The active-work index also adds writes to each lease. Include a large idle replay queue to test when it matters.

- Compare workerd reads, writes, SQLite allocated pages and paired local timings. Use the same log, grants, clock and caller, then vary type cardinality, density, filter shape, queued replay count and range of subjects. Release no automatic throughput claim.
- Check that the count cap applies to unresolved work, including holes left by a slow earlier subject. Test arrivals between enumeration and selection, and recovery across pages with a concurrent release. Bound separate query size and number of indexed branches. Keep the original direct scan when no useful bound applies.

### Subscribing without an HTTP endpoint

At `edadd64` a team must supply a webhook URL to ask for an event type, even if it will only use the log or pull. Add an optional manifest declaration for the same existing receive grant. Verify an unchanged manifest keeps the same parsed shape and webhook checks. Examine installation review, registration, grant, removal and unsupported versions. Distinguish the type grant from choice of delivery transport. Do not retrofit a new filter onto an installation without a recorded subscription decision. Include a workspace installed before individual filters were recorded. Keep the existing scope, quiet watches, filter count ceiling and controls on restricted recipients. Check grant withdrawal between request and local commit.

### A topic index missing at rollout

On the first 30-workload matrix, the control without either new index answered correctly. On a broad wildcard with 130 unrelated types and ten matches it caused 5,088,619 local D1 row reads. Successor seeks became repeated sorts. Preserve that control. Compare a same-query check for the index with requiring the index in both successor seeks. Without the index, the service should revert to the ordinary ordered log or report the migration problem before beginning the expensive walk. Avoid an extra catalog scan on every call where possible. Recheck real local D1 and the queue oracle, including failure handling and work on a fully provisioned database. A fallback is no reason to enable the new service without the prescribed migrations.

### Matching the installation to the displayed declaration

The installation page and its handler independently load the current registration. Add a consistency check between display and submit. In particular a new endpoint-free receive declaration should never be accepted from an earlier form that omitted it. Compare product, display name, client, machine scopes, reviewed event filters and tools. If those inputs change, show the current page for a new decision, preserve the prior installation and write no success audit. The value carried by the form is public comparison data. It must confer no right to install.

Keep existing direct submissions for registrations without endpoint-free filters. Test this compatibility path, installation by an administrator, an unchanged submit, a stale first install, a stale update, and the active grant after a new review. Other first-party provisioning paths already use their own trusted decisions. This check cannot make the registration and the installation one transaction.

## A second agent host · 27 December 2026

Registered after architecture 1.4 at `9a22004`. A native Python caller should use the same reviewed product declaration, agent identity, record address, caller claim and receipt as the TypeScript host. It must run without a JavaScript interpreter on the calling side. Keep the gateway and application services as the decision makers. Do not ask a model to construct identity, keys, destinations or authority. A second host must never treat a missing reply, a lost process or a rejected recovery read as permission for a second submission of the same operation.

- Reproduce all v1 home and canonical byte examples, including colliding records, escaped fields, non-BMP names, numeric spellings and key ordering. Independently generate paired cases. Compare the bytes of the complete request, the exact caller key and the receipt decision. Keep different normalization forms distinct. Reject unsupported values explicitly.
- Exercise hosts sharing the same on-disk private log in both orders, on separate processes, in contention and across a stop before or after a service commit. Include an older claim and a held claim. Compare changing an argument under the same operation, switching the caller, sharing a home, and mistakenly using separate logs. Count submissions and committed effects separately.
- Use the reviewed product release to check the typed client. Reject policy or schema features outside its declared profile. Validate requests and replies, agent-only identities on replacement credentials, decisions after a labeled read, mismatched results, bounded traffic, timeouts, interruptions, holds and unverified receipts. Preserve the host's access to recovery while keeping tools that approve or continue work outside this client.
- Run an installed distribution from a fresh environment. Check its annotated API, package contents and local start. Test against the existing example and the repository's actual Accounts and MCP handlers. No external issuer or service. Reproduce any timing or work claims under stated bounds. A two-process test on a local disk cannot establish cross-host serialization or availability.

## Returning from several physical writers · 27 December 2026

Registered after the Python caller checkpoint `f5c0c63`. The placement calculation can retire a split. The SQLite adapter can only subdivide. A small workspace that no longer needs parallelism still pays for separate grant updates and schedules. Study whether it can return to one on-disk writer without reviving any old handle or losing a negative marker.

1. Use one existing split as the family relation. Only two current leaf siblings may return to their parent's exact span. Cover binary prefixes, exact boundaries at a shared home, nested subdivisions, reassembled children and a new split after contraction. Require completely fresh writer identity, including a new tree id on return to the root. A retired writer stays retired. A missing or stale directory can only reach a file that rejects its stale binding.
2. Recover the active cut from immutable decisions in arbitrary presentation order. Compare with an independent sequential inventory and rejection controls. Check duplicate identities, disconnected changes, double consumption of a leaf, mismatched branch, adjacent non-siblings and two different reports of the same transaction. Check reads at the boundaries. Do not infer order from timestamps or a mutable head alone.
3. Stop the two writers. Reject outstanding delivery claims, unknown rows, incompatible databases and any difference in the local authority image including scheduling and absence. A higher count or a later timestamp cannot resolve an authority disagreement. Check exact row bytes and reviewed caps. Count source, shared, copied and retired rows independently. Never overwrite one record, operation or event with another.
4. Exercise real on-disk SQLite databases, the installed SDK, a still-open old handle, lost returns and process exits during copy, just before committing and just afterwards. Check the two source headers independently, the successor and an authorized read. Check grants, removal markers, event order, current versions, original receipts and replay. A stopped process is not a power-loss test.
5. Compare the limits and work of sustained separation with those of consolidation. Account for maintenance copies and repeated grants. Keep the migration offline and explicitly approved. Record what this says about a handful of users and what a different storage or failure domain still needs.

## Reducing the writer count under a copy budget · 27 December 2026

Registered after the direct recovery reader `b0f60b7`. Given an exact writer history and a closed inventory, ask how many writers can retire within a byte budget. Include partial returns and returns through a previously consolidated region. A reviewed planner can advise an operator. It cannot change a database, vouch for the authority state or predict service capacity.

- Price **target** key, value and queue bytes on every step. A copied row counts again if a later operation copies it. Bound each step by the input rows, shared rows and input bytes that `joinWriters` checks. Bound the sum of one additive load per resulting writer. Only compare eligible regions that carry the same reviewed shared-state label with matching dimensions. Keep the final byte comparison in storage.
- Recover all possible intermediate layouts for small ordered trees. For every reachable writer count compare the least work with a second calculation. Test all budget changes, ties and zero rows, a single writer, differing images, missing or unchanged measurements, a blocked sibling and measures near safe integer limits. Report counterexamples to ignoring ancestry or optimizing a different unit. Verify the conditions under which the order of proposals can be chosen once for every budget.
- Inspect actual files without writing. Include delayed delivery, marker and retirement schedules, UTF-8 text and multiple lifetimes. Retain explicit ceilings on the scan and on planned work. Verify the planned counts and costs against the committed decisions in the installed application. Check how cheap and full reviews differ at the busiest measured home.
- Repeat on a deeply nested synthetic history and a large distributed cut. Price sustained separation, consolidation and a later reversal explicitly. Any claim about savings must name the units, time horizon and costs left out. Avoid using an illustrative price to recommend production thresholds.

## A record kind that can leave and return · 27 December 2026

Registered after architecture 1.6 at `17d1ccd`. Dimension 11 of `docs/benchmark.md` asks for an open export, an import into an empty workspace and the original end-state checks for every declared kind. `packages/benchmark/src/benchmark.ts` still reports that work as unmeasured. Develop a reference path in the SDK and installed starter. Keep the independent benchmark denominator and release gate unchanged. Exercise the application as people and agents, with ordinary reads, before and after. Keep this separate from Accounts personal downloads (ADR 0020), undo (0032), collaboration logs, full backup and the same-workspace writer transitions above.

1. Preserve the exact logical identity, positive version, current product value or deletion of each declared record. Include multiple local kinds, an empty kind, a recreated subject, non-ASCII data, two colliding records, different installation lifetimes and a changed destination workspace with new routing. Compare a sorted, deterministic open representation against an independent implementation. Require matching controls on counts, bytes and logical content, invariant under regrouping. A product owns its fields, erasure and retention obligations, data classification, references, approved destination and authority. No automatic field selection, repair, conversion or remapping.
2. The data set must carry no installation, member, principal, agent admission, receipt, approval, policy, credential, queue or event from the SDK. Check separation on real application writes. Require an independent review and fresh destination authority. A caller or model cannot activate an import. Reject a previously used destination, a same-workspace request and a changed decision. Keep activation and private recovery distinct.
3. Include altered values at equal totals, repeated or out-of-order rows, truncated files at each byte, extra data, wrong workspace, kind, version or shape, and unsupported representation. Test streaming ceilings, cancellation, fragmented input and sink failures. Check local on-disk atomicity and recovery after both sides of a lost commit response and process interruption, including an empty transfer. No visible partial result, duplicate installation, fabricated history or replay of external effects.
4. Compare under varying writer counts and skew, exercising the exact shared-home records from the placement study and independent test data. Measure how regrouping changes work and memory. Confirm a bounded working set on a stream larger than the memory made available to the process. Check a small case where enumerating one row per physical owner would exceed an operator's memory limit. State the assumptions under which any bound holds.
5. Record controls for failure of an incomplete policy, copy of the wrong state, loss of negative markers, non-atomic visibility, insufficient ordering and altered contents. Distinguish finite verification from a general argument and local process failure from power loss. Report limits on deployment, scale and completeness honestly.

### Which source produced the same product state

The first twelve file cases compared the entire logical stream with the header supplied by the operator at observation time. That answers whether the values agree. A different snapshot id or even a different workspace can produce the same values. Register a control with two individually valid files, different headers and identical records. Try both plans on the same completed destination, including empty data. Also try reporting a different installation lifetime at observation time.

Require durable evidence that binds the accepted descriptor and host plan to the actual fresh installation. Write it in the same private transaction and retain it through later subdivision and consolidation. Exclude it from future logical exports. Verify with independent code that the file contains no such private state. Verify the precise storage and compatibility costs. A host still needs the original association between an operator's decision and a private database. Identical data and an arbitrary database copy cannot establish that association.

### A data file larger than its reader

Registered after `82a1e95`. On Linux, try one and 512 dedicated sources, all branches of a complete nine-bit cut. Use eight positions per wide writer, each with seven live fields of 192 KiB and one tombstone. The first record of every writer must be live. Force one sorted stream to interleave writers and check every row independently, including application and storage versions. Build the wide case with a V8 heap limit below the 96 MiB combined first fields. Require a file larger than peak process RSS and preserve the separate measurements of heap limit, process peak, raw bytes, number of open files and live keys. Count source reads apart from retained rows, stream the file back, verify the exact installed result and exercise one narrow ceiling. Repeat on Node 22 and 24.

Retain readable failures and adjust the implementation before changing these conditions. Exclude the system page cache, other processes, service load and distributed transfer from the memory claim. A V8 limit alone cannot demonstrate bounded process memory. A fixed working set still requires file descriptors, SQLite buffers and disk space. Avoid an elapsed time threshold. Reproduction of the outcome must work with the private kit and a new temporary directory.

## A short browser session for an installed product · 27 December 2026

Registered after architecture 1.7 at `012a46e`. The web quickstart ends at a verified OAuth callback. A product then needs its own session, logout and membership checks. Study the common subset between `apps/candor/src/signin.ts`, `apps/accounts/src/backchannel.ts`, `docs/specs/sign-in.md`, `docs/specs/tokens.md` and the existing SDK. Keep the product's installation, admission, roles, scope, key freshness, origin, UI and permission decisions explicit. Preserve the standalone `signIn` API. No new issuer, consent mechanism or way of acting as a person.

1. Complete the confidential code flow against local Accounts pages with the existing client, per-authorization browser binding, PKCE, issuer and token checks. Compare a person with an authorized account session to one with no current installation or membership. Use a separate, explicit policy inside the local transaction at issue and on every use. Verify application access after role, version, key or installation changes. Recheck on a local write before commit. Keep an API bearer, delegated agent, browser cookie and logout notice distinct.
2. Store only an opaque random browser handle in a short-lived HTTPS host cookie. Keep the credential itself, tokens, nonce and code out of persistent session rows and status objects. Require explicit same-origin intent for browser changes, including local logout. Check the exact callback, expiry at the earliest bound, local replacement, sign-out, two browser handles, a separate sign-in, a second workspace and a different client. Avoid any automatic token refresh or access expansion.
3. Use the Accounts back-channel logout profile of OpenID Connect. Check the client audience and both the person and Accounts session. Model a notification that arrives before the callback commits, as well as repeated delivery, lost acknowledgement, application restart, admission withdrawal, expiry, ordinary local logout and a notification that never arrives. Give a finite bound for stale state under the actual delivery contract. Separate a recorded end from loss of that notification. Check when a marker can be retired. Keep observations private and idempotent.
4. Support one synchronous store and many independently scheduled stores. Use the existing geometry. Route a pending authorization, a browser read and a verified notification without a global session index. Require one target per lookup, including after regrouping. Always check full identities on a shared home. Limit maintenance by a caller budget. Measure reads and writes as the number of browser handles for an account grows. Exercise five and a million synthetic sign-ins and account for the cost of a concentrated session. Compare a partition by browser, whole app or workspace against one that can also answer the logout request.
5. State the authority, clock, retention and naming assumptions. Exercise the generated app separately from the monorepo. Check cross-runtime compatibility and an independent reader of the public placement cases. A model of local sessions does not demonstrate provider availability, a global login rate or deployment safety.

### Browser measurements · 27 December 2026

Before running the installed web census, fix a demo registration at `https://accounts.admetos.invalid` and `fixture.demo`. Generate five and 1,000,000 inputs in increasing decimal order, starting at zero. Compare one new person and Accounts session per input, one person with separate Accounts sessions, and repeated activity for one precise session. Hold the app and the workspace constant. Count occupied homes, pairs sharing a home and the largest home. Compare groups at 0, 3 and 12 prefix bits. Check every input with an independent Python implementation. An app or workspace name alone puts every input on one owner. A browser-only key lacks a target in the signed notice. Treat these as routing measurements.

Separately use 1, 8 and 128 browser handles for one sign-in with memory-resident test identities, signed PKCE exchanges and file-backed SQLite. Start with one owner and repeat with eight. Count owner selections and SQL operations for a read, the first notice, its repetition after reopening and a subsequent read. Count all the rejected handles and measure bounded expiry work. A lost notice is represented by omitted delivery in the logical tests. No network timing, account loading or sign-in throughput inference. Run a fresh offline browser against the generated form pages on two viewport widths.

## Observing a running application · 27 December 2026

Registered at `94b729e`. The application can plan a change to a layout from a complete workload. Its admission port can also retain a slot after the client stops waiting. A sampled trace, a request status and a count of past occupants answer different questions. Before advising pilots, require a way to see actual saturation without creating a separate metric stream for each person, workspace or home.

1. Keep the existing trace, log and transport APIs. Use the current OpenTelemetry metrics data model and OTLP JSON. Produce cumulative, single-writer measurements on explicit request, off by default, without a network dependency or SDK-owned shipment. Check the encoded body against an independent protobuf reader. Review units, bucket inclusion at the exact edge, instance identity after restart, increasing timestamps, immutability of an earlier read and the number of streams reachable from the instrument labels.
2. Exercise the public product endpoint, a private router and an owner. Count ingress, responses and the actual time held by each admitted request. Use both people and agents. Compare a 200 containing a malformed RPC response path or refusal with an accepted call, and a transport failure with a known refusal. Distinguish a forwarded timeout from local expiration or caller cancellation. Deliver an early answer while a handler keeps working. Confirm another request can still be refused, late completion cannot issue a second reply and the true held work remains visible until released. Observe a client retry once per attempt. No observer failure may change a dispatch or a commitment.
3. Place an arbitrary number of authenticated attempts into a **fixed** private prefix cut. Retain only aggregate counters for the selected cut and unresolved ingress, independently of the active admission layout. Require no per-person map or export of home, prefix or workspace labels to the public metric set. Separate pressure before identity, before placement and after a target is known. Test intentional overlap, rejected placements, aborted waits, a cut change during a request, two records sharing a home and double release. Counts of offered work must retain busy replies. A missing placement is unknown, never a contribution to home zero.
4. Compare five and one million distinct synthetic records and the same number of repeated visits to one record, at depths 0, 3 and 12. Add a mixture reaching a capacity bound. Recount independently. Keep one result per cell regardless of cardinality, retain both admitted and refused attempts and report any blind spots. Compare identically shaped client samples with unique trace ids. The number of exported series and the number of numeric counters must be bounded independently of these populations. No custom user label, argument, URL, token, event, principal id, trace id or operation key may be retained in the exported observations.
5. Local gauges can miss peaks. Compare cumulative pressure, end-of-window occupancy and peak overlap on a small exhaustive domain and in the installed implementation. State what can safely be combined across process and time boundaries and what remains ambiguous. Require no change to admission limits, planning authority, policy, storage or remote telemetry configuration. Avoid extrapolating end-to-end capacity from these experiments.

## The first read in an existing product · 27 December 2026

Registered after `9ce8e1b`. Field Notes demonstrates three tools, changes, application records, approval, owner moves, delivery, automation and login. Its 21 template files contain 2,022 lines. Even a team offering a single read on existing data must currently navigate those decisions. Retain the full starter. Try a second path with a different contract without introducing another app protocol, registration flow or runtime dependency.

- Generate one read tool for current job status. Keep write, publish and personal profile scopes out of the contract. Ask for the existing agent read opt-in, inbound access changes and ordinary person support. Publish no test data, lookup source or internal field in the tool result. Reuse the manifest, signed webhook, issuer, gateway, lifecycle, admission and release review boundaries. Keep the original generator defaults. Measure files, lines, exposed policy, prerequisites and representative bundle size. Avoid assuming that a reduction in source translates to developer time.
- Treat product permission, current installation and record identity as separate checks. An initial admission alone cannot release a row. Test a policy withdrawal between admission and the actual read, an intervening installation revision, a missing or inconsistent result, and unrelated changes in the same and a different workspace. Compare an implementation that matches only the job URN or the numeric home with one matching the full workspace, installation and record. Use multiple principals and two distinct jobs sharing a home.
- Enumerate short read histories before implementation. A permitted result must describe the exact current row in one coherent product observation with valid access. With no current access, perform no product lookup. A change made after that observation must not rewrite the earlier result. Distinguish failure to perform the read, a legitimate absence and an uncertain transport answer. Exclude remote joins, multiple-writer synchronization and browser sign-in.
- Exercise the generated files installed outside the repository. Compile with the declared dependencies, check every applicable conformance rule, verify the typed caller and the actual installed platform path for a person and an enrolled agent. Keep the gateway's untrusted-output label. Test a fresh offline installation, custom id and origin, no directory overwrite and unknown template handling. Repeat the notebook's existing checks. Keep pilot prerequisites explicit.

## How many gateways could serve this batch? · 27 December 2026

Registered after architecture 1.10 at `f9eaf78`. A rolling fleet budget limits concurrent reservations **from above** under every allowed combination of releases. It does not tell a team whether a particular batch of reservations could fit at all. Total reservations divided by slots ignores one busy workspace or home. Review the complementary demand bound without changing the authority or work of a live controller.

1. Fix a single cut, identical local admission limits and a snapshot of unassigned unit requests. A request may be waiting for identity, waiting for a subject with a known workspace or already mapped to a home in that workspace. Match the admission controller at that stage. Use the current workspace and home only for private counting. Keep caller names and addresses out of a returned aggregate. Compare the original number of copies with a smaller surviving set. Include zero demand, no survivors, five people, a busy-minute example and one billion synthetic simultaneous units as an arithmetic stress case.
2. Test whether the greatest of the three necessary copy counts is always sufficient for a fresh assignment. Check the whole count, busiest workspace and busiest local cell. Derive or refute a way to construct that assignment with integer counts without expanding multiplicities. Include unequal divisions, prime copy counts, repeated rows, deep cuts and exceptional splits. Show what a simple sequential first-fit can lose. Find cases where a fixed incumbent, affinity, later resolution of identity or loss of a live process invalidates a fresh assignment. Do not migrate, grant, retry or queue real work.
3. Use separate finite reachability and direct assignment searches on all small snapshots before implementation. Check a larger deterministic sample against independent bounds and actual controller admission. For a constructed allocation sum back to every input, check the enabled copy count and every local total, workspace and cell limit. Include shifted load, high multiplicity, sparse labels and the largest supported totals. Verify deliberate changes to the descriptions, incomplete samples and mismatched totals. State the authority needed for the observations and the precise completeness the code can check.
4. Compare memory and work as identity counts, unit counts and numbers of copies grow. Permit an ordered single-pass review of more rows than a small witness can retain. Require bounded storage independent of the number of workspaces in the ordered path. Distinguish the count needed for a known batch from online throughput, peak concurrency of correlated stages, other dependencies and the independent fleet safety review. Keep small teams on one controller when it suffices.

### One billion distinct synthetic workspaces

Extend the earlier million-workspace case in `packages/sdk/bench/geometry.mjs`. The decimal counter on both the workspace and record runs from zero through 999,999,999. Give each workspace one simultaneous placement. The installed library must read a single stream in ascending workspace order and calculate the precise minimum for a 12-bit cut without keeping an identity table. Count every address into the same 4,096 groups. Use the same first million for a small cross-check. Recount numerically in a separate C++ program and compare the complete group histogram by digest. Report elapsed time and peak process memory for both Node versions. Distinct synthetic workspace labels do not provision accounts.

For the arithmetic stress case, choose 1,024 identical copies, 24 unavailable before assignment, a million slots per surviving copy, one thousand slots for any one workspace and 244 slots for each cell. This allows enough combined slots for the population. Check whether it allows enough slots in every cell. These limits are deliberately illustrative. Contrast one workspace and one hot coordinate under the same limits. Use a separate smaller sample for actual admissions. No request to an external service and no throughput inference.

## A saved note across service interruptions · 27 December 2026

The Admetos benchmark (`docs/benchmark.md`) asks whether a job stays correct or tells the truth when a dependency fails. This is a service rehearsal for one job on this checkout. Product scoring requires its own independent job cards and runners.

**Job.** Use the generated Field Notes caller to create one record from version zero in an installed workspace. Read back the receipt with a new client. Drain the outbox through Accounts and Events. Use the real local gateway and application services, a fresh operation and target for each case, first as an enrolled human and then as an enrolled agent. Cross both MCP client profiles. Run against the primary Node 22 and 24 builds. Keep ordinary test runs short. Retain a separate run with at least 3,000 ms of extra delay per selected request.

**Freeze the comparison.** Observe a normal save and interrupt exactly one selected exchange. Disable reuse of gateway listings and downstream sessions for this test so each boundary is reached. Keep the workspace decision and store available. Run an unavailable transport, a 503 before dispatch, a delay and loss of the response after service execution at each of these eight points.

1. Caller submits the change to the workspace gateway.
2. Gateway requests the installation catalog.
3. Gateway requests the app grant for listing.
4. Gateway lists the app's tools.
5. Gateway calls the app's save handler.
6. Gateway calls the app's receipt handler during recovery after loss of a successful save response.
7. Publisher requests its installation grant.
8. Publisher posts the event.

Also deliver a duplicate of the business message on paths 1, 5, 6 and 8. Count both deliveries. A grant request is outside this duplicate test. Add a separate case where the first receipt read finishes **before** a delayed change can commit. Never infer final absence from that observation. Require each configured interruption to be reached exactly once. Record the counts of commands, effects, event attempts, fan-outs, first outcomes and reconciliations without copying application data, identities, request keys or credentials.

**Checks.** The caller may report a committed change only after exact success or matching evidence. After an ambiguous outcome the caller can inspect the original operation. It must never automatically issue a second save. In an uninterrupted recovery window check the actual version, value, full receipt and absence of extra copies. A change that did not commit has no receipt, pending event or fan-out. Every committed change yields exactly one accepted event identity and one durable fan-out. Any pending publish must wait until due and keep the original event. Keep downstream calls that were never reached distinct from replies that were lost. Reproduce discrepancies before changing behavior.

This test assumes process-local transport, valid grants, the in-memory policy and a working store. It does not inject failures into identity proofs, hosted queues, networking, the decision provider, replicas or a remote model. No result can establish a service objective or general exactly-once delivery.

## Adopting an existing tool catalog · 27 December 2026

The conformance suite checks existing product behavior. `compareAppContracts` compares two SDK releases. Investigate the step between them. What can an application team conclude using only its own current manifest, a local MCP list and a proposed SDK build?

- Use the checked-in static catalogs for Drive, Cards and Candor, plus the listing functions of Messaging and Research with different granted scope sets. Inspect locally supplied test fixtures only. Make no product, network, billable or registration calls. Compare with the installed Job Desk and Field Notes releases. Record exact counts and the source build.
- Separate a complete, authored inventory from a subset visible to one caller. Validate the declared tool identities, policy, scopes and wire shapes before comparing them. Include missing, duplicated and extra names, a partial page, undeclared fields, unavailable outputs, changed policy, missing scope metadata and different product ids. Preserve evidence of what is unknown. Do not infer a host's authority or retry policy from its visible listing.
- On one finite two-value domain, independently enumerate request and reply compatibility across upgrades and rollbacks. Include cases with identical public evidence but opposite actual results. Compare the calculated directions with explicit old/new caller and server cases. Adding an output schema cannot establish what a previous client could consume.
- A useful adoption aid must work before a team rewrites the original server, distinguish intended from unobserved edits, report affected names and fields without copying descriptions, arguments or values, and require no service request. Compare outputs for the same local inputs in an installed build. Leave the existing full release comparison and the runtime conformance suite in place.

## When reading also acknowledges · 27 December 2026

Messaging's `inbox` tool is declared `read` and its description explicitly says it marks messages read. Product accounts have a separate pair of read and acknowledgement requests. The hosted agent layer has another such pair under its own authority. Can a caller repeat a missing observation on the same channel, and which promises can a third-party app safely offer?

1. Use the real local Messaging worker, its in-memory SQLite test adapter, first-party test identities and one synthetic, already delivered item per destination. Use no outbound provider, network, approvals or actual message text. Compare one agent MCP read with one ordinary product read and one hosted agent layer read in their respective destinations. No identity substitution. Keep the shipped service, policy facts, user-facing descriptions and scope boundaries intact.
2. Observe the same caller twice under one grant. Separately omit delivery of the request, lose the first reply after the service has run or deliver both replies. Record returned **counts** and read marks, never tokens, contents, party names or ids. Repeat with two rows and a limit of one. Compare limits and reply validation against the current schemas.
3. Model the local reduction boundary. With an explicit acknowledgement, allow two workers to overlap. Include a stop after the observation, before commit, after commit and after an acknowledgement with no reply. Compare a reader which acknowledges before committing with one which commits a duplicate marker and its result together, then acknowledges only that exact id. Compare with an implementation without the marker.
4. A successful result for the split protocol requires no lost item and at most one committed local reduction per id with a current grant, durable state and source retention throughout. An acknowledgement count alone cannot identify the worker that applied it. Separate the safety property from eventual progress under a fresh delivery. Keep the existing one-call MCP semantics explicit. A test must be able to detect loss and duplication in the controls.

## One billion principals and their records · 27 December 2026

Record placement and roster placement answer different questions. For a fixed installation, how often could a record lookup and a separate, current principal lookup land on the same machine? Measure one possible workload before changing the directory. Use only names and the installed, deterministic SDK placement functions. No enrollment, tokens, access decisions or accounts are involved.

Use the same `demo` app, `org_example1` workspace and zero-based decimal `profile` records as the original census. Each synthetic person `usr_` followed by nine decimal digits reads the correspondingly numbered profile once. Also give each group of up to 100 consecutive profiles a distinct synthetic agent whose id is `agt_` followed by the group number in 16 lowercase hexadecimal digits. Give that agent one lookup per record in its group. Test populations of five, one million and one billion. In the largest there are one billion people, ten million agents and two billion caller-record pairs.

1. Count the 24-bit directory homes for distinct people and distinct agents separately. Count both sets of edges between the top 12 bits of the principal home and the top 12 bits of the record home. Require the original record marginal on each set. Compare every histogram by ordered little-endian uint32 digest on two Node versions and a separate C++ implementation. Recount totals, empty coordinates, peaks and any shared homes. Use no person-sized table.
2. Fold both matrices to cuts at depths 0, 2, 6, 9 and 12. Count nonempty links, row and column peaks, diagonal mass and a rigorous ceiling on the number of paired lookups a bijection could put together. Permit one directory group per record group and one record group per directory group, with no replication. Check the ceiling against full permutation search on small matrices. State what changes with uneven assignment, replicas, fewer machines or caching.
3. Measure the number of possible nonempty batches if an entire observation could be grouped by both endpoints. This is a structural limit under this ordering. A real caller cannot hold an hour of traffic until all the lookups are known. Account separately for authorization freshness, residency, batching, load and service time. Never reuse a caller's permission based on placement.

### What if every directory group could choose a different neighbor?

The one-million-person 12-bit trial reached only 494 diagonal pairs out of two million. Even allowing each row and column to choose independently gave a ceiling of 10,823. Before the larger result, add a constructive challenge. For each cut choose a **single bijection** maximizing combined person and agent requests on the same machine. Among optima keep as many existing group positions as possible. Score a local request as `groups + 1` and a fixed position as one. Keep identity and greedy results as controls. Validate a complete assignment and a matching price bound for every cell. Check ties, empty groups, large amounts and all permutations of small examples. Show whether one-at-a-time movement is even possible with no spare position. A feasible pairing says nothing about the cost of changing owners or permission to do so.

## Grouping private directory requests · 27 December 2026

The million-person replay at `30d3ad1` suggests that pairing whole owner groups still leaves most checks on another process. A directory currently receives one private call per principal question. Test whether several **independent** questions already heading to one authenticated destination can share a request. Keep the exact live decision, principal, role, nonce, deadline, workspace and product identity per call. A hit cannot authorize another question.

1. Measure available grouping under the current installed `principalHome` before adding a transport. Compare five callers and larger waves of up to 256, one agent or distinct actors, different workspace counts and increasing directory depth. Keep workspaces separate even when their routing prefixes agree. For a fully known wave of unit questions with the same release and authority, calculate the sum of ceiling divisions per workspace and directory group at capacity 32. Include depth 24 and a case in which every workspace differs.
2. Retain the individual port and keep it as the default. Add an optional host adapter only if the opportunity exists, including for overlapping access to the same principal. Compare closure after the next microtask with a deliberately bounded wait. Use individual and grouped local transports, with and without an injected delay and under a fixed concurrency limit. Count questions, requests, maximum size, encoded bytes, authorization outcomes, wall time and waiting time. Separate a structural lower bound from the result of a timed trial. An in-process delay cannot estimate performance on a hosted deployment.
3. Require one answer per input, bound to the exact original question. Recheck at the current owner inside the local transaction. Preserve denials, removal, key and team changes, caller cancellation, malformed or late answers and missing authority. A failed group cannot trigger a replay. Neither a closed caller nor a withdrawn installation may borrow a different caller's result. No network, issuer contact or external credentials.
4. Verify that both waiting and uncompleted work are bounded. Include cancellation before dispatch, during a shared call, a transport that outlives all callers, overflow, synchronous throws and exceptional task orderings. A missed deadline is no reason to release a still active transport reservation. Failure and closure must settle waiting callers. Check finite histories independently before implementing. Compare the real application path on in-memory and SQLite fixtures and exercise the installed declarations.

### Installed private transport comparison

Use the generated Field Notes `get` handler for one note per private call. Use the in-process conformance issuer for this app, `org_00000000`, one valid agent or distinct people with role `admin`. Repeat five people at the root and 256 people in waves of 128 at depths 0, 6 and 12. Repeat 256 independent calls from one agent at depth 12. Omit enrollment for the fifth of five people and each sixteenth in the larger samples. The directory and record store use different local databases. All directory cells share one database in the fixture. Count every position at both the private port and the receiver. Require the same decision at dispatch, return and the local read on both stores.

Compare individual envelopes, a microtask and a two-millisecond timer, at 32 questions per grouped envelope. Limit the fixture to eight running private envelopes. Try zero added delay and eight milliseconds of extra waiting per envelope. The delay is added once after the envelope acquires a slot. Time the wall interval and the full public calls. Measure time spent waiting to group and waiting on the eight slots separately. Count UTF-8 body bytes in both directions with compact JSON. Exclude public input, headers, URLs and connection overhead. Keep the independent result for one known wave distinct from any observed grouping.

Run the main comparison three times on each of two Node versions with a rotating order for the three modes. Retain every run. Use a warm-up with each storage engine. Population scans and other comparisons can share CPU time. A positive result on the agent case can support a private option. Do not enable a default based on these timings. A separate small command may use one repetition.

## Resident participation in an installed SDK read · 27 December 2026

The model adapter and a bounded SDK turn already interoperate. Test a full turn in the existing private resident runtime, including the durable effect decision. Keep the normal gateway port as a control. Use only offline services and scripted model and wallet ports.

1. Register Job Desk in Accounts, install it beside Govern, enroll the actual test agent on the product and keep one matching job alongside a private field. Use a valid owner, real resident host, memory resident store, normal MCP route with full discovery, real gateway, application-specific exchange and service. Let the definition allow only the federated status read. Summon the resident. Record the offered fields, model result fields, product reads, effect key at the application, marked source and resident effect. Never persist tokens, prompts or actual product fields to a report.
2. The operator wants the provider to learn only job state. The selector, product version and private field must stay with the host or product. If the generic route cannot impose that projection, add a separate opt-in read path. It must use the reviewed SDK declaration, a current agent, one caller-visible matching catalog page and the normal gateway. Bind a session to the intended workspace, agent and resident. Narrow by the resident definition and respect host-wrapped products. Avoid scanning unrelated installed products. Keep generic behavior unchanged.
3. Require one complete provider reply to match a live offer. No stale step, malformed arguments, second call, target substitution or unauthorized name may cause a product read. Check role, budget and epoch before dispatch. Use the existing effect key. Mark sending before the request leaves. Close the step on completion, refusal or error. Only a validated result may reach the model. Preserve source information and verify the identity of the returned record before projection. A failed comparison, lost response or interrupted ledger must leave no replay path for the same effect.
4. Exercise the installed route on the original and per-request MCP revisions. Use a scripted model, never a provider credential. Distinguish a model refusing to call, a local rejection, a gateway refusal, an unreadable response, a held action and a definitive result. Include redelivery of a wake, a budget limit, agent withdrawal or pause, and a crash at the ledger boundary. Count product reads separately from discovery. Verify no automatic mutation, model-originated authority, generic fallback, hidden-field delivery or duplicate charge for one scripted model call.
5. Keep the resident package private. Check an ordinary installed JavaScript caller independently of that package. Run existing agent, host, gateway and consumer checks. This study does not certify the platform which mints a real resident identity, model or wallet services, delivery across regions, a workload service level or the correctness of an application's own classifications.

### Amendment before overlapping recovery

In a real resident read at `7d3c3e9`, suspend the return from the gateway after the source row is read. Advance the test clock past the resident lease. Start a second host on the same resident store and invoke recovery. Only then let the original host continue. Also interrupt before any gateway request by holding the sending marker's acknowledgment. Test two simultaneous recovery calls, recovery while a model reply is outstanding, a repeated wake and an unrelated resident. No real model, wallet or hosted resources are involved.

Require a single terminal turn, one set of resident counters, at most one release attempt from the terminal transition and no second terminal event. Keep recorded usage up to the last committed step. Compare already claimed, still sending and already settled effects. Do not replace an unknown result with a late reply or start a new call from a recovered turn. Distinguish what the app actually read. If the control fails, replay identical schedules after correction. Check memory and real local Durable Object storage. Evaluate any change in retained state and read or write work as the number of historical turns grows. An external model completion, wallet capture, message or bus publication is outside the local commit.

### Separating handoff from receipt

The finite replay distinguished a handoff that overlapped recovery from an attempt to start after discovering recovery. Extend the revised host only, preserving the earlier eight comparisons. In a first case, pause the local transport after it receives the request from the host, before it hands the request to the gateway. In a second, pause the host after committing the product response to the effect ledger, before it learns that the write succeeded. Recover the turn from a new host in both cases. Require one source read, no late delivery to the model and one budget transition in each. The first case must retain an unknown effect, the second a completed effect. Test both MCP revisions.

Repeat an ordinary and projected read, a stopped step and a mismatched record from outside the workspace with an installed public SDK. Check the staged read key at the transport. Test the direct read and the model offer with no resident runtime or provider connected.

## A developer’s first independent application · 27 December 2026

Start from an unpacked official-format local kit with no project installed, a fresh directory and an empty npm cache. The operator or an agent should be able to see what a command will create, identify the exact reviewed files and build a private product with no external request. Run both generated templates. Record what happens when the resulting project moves to another checkout with spaces in its path, with no kit on the relative path. Use Node 22 and 24, on Linux. Keep npm offline and disable dependency install scripts. Do not publish, register, deploy or provision any live principal.

1. Use the existing documented generator from an installed package as a control. Compare the first application-specific command available before installing any sample, the installation from the original location and cold installation after moving just the source. Preserve expected failures as well as successes.
2. A new path must use the same templates, versions, application id rules and command behavior. It may add a portable lock and the six pinned dependencies with their license notices. Review bytes carried and the number of files. Compare the actual compiled contract, CLI checks, person and agent examples after the move. Avoid substituting results from a workspace install.
3. A plan must be read-only. Keep creation exclusive, leave existing destinations alone and detect a changed plan when an expected identity was supplied. Do not print credentials or absolute filesystem layout in structured diagnostics. An agent should be able to distinguish a bad choice, a changed review, an existing destination, unavailable packages and incomplete writes without parsing prose.
4. Compare a short id, a long id, an id different from the directory, a non-default port, a default origin, the minimum and full app, invalid arguments and missing packages. Test concurrent creation and a second run on an existing directory. Check whether plans are stable across absolute base paths, including two separate empty installation caches. Keep ordinary registry and relative tarball use available for installed consumers.
5. A local comparison is about file integrity, portability and reproducibility for one version of the kit. It establishes neither registry availability nor permission to distribute a dependency, issuer identity, production readiness or approval for any deployment.

## Selection before webhook delivery · 27 December 2026

The workspace bus reads all active subscriptions before selecting the recipients of an event. A product or resident handling a single type should have a way to find matching subscriptions whose cost follows the number of candidates. Query selection must not change who gets an event. Keep the exact service policy, per-endpoint rows and private installation checks. Test against the actual repository grammar and event handler before changing them.

1. Generate the possible filter names from well-formed five-segment event types. Independently compare with the forward predicate over exact names, prefix wildcards, app wildcards, the global filter, unusual but accepted spellings and malformed inputs. Check all names and every omission from any proposed minimal set. Give unknown event shapes an explicit outcome that preserves compatibility. Use the private research workbench for the finite model.
2. On the original bus and a fresh local SQLite instance, put one, dozens and thousands of unrelated subscriptions beside matching ones. Keep no more than 50 per app. Include a second workspace, inactive rows, paused receivers, duplicate filters, a restricted type and a removed app with final delivery. Record the candidate rows crossing the database boundary, subscription ids, installation checks and the resulting queue, timer and retry behavior. Exercise ordinary, unavailable installation and absent event cases. Do not contact a real endpoint.
3. If the selection changes, repeat on a database with the original migrations and on a migrated database. Determine which index SQLite actually uses. Compare no matches, one match, a mixture and a broadcast to every receiver. Measure database steps, output rows and index bytes independently. Retain small and dense disadvantages. Do not rely on a query-plan string as evidence of equivalent recipients.
4. Exercise the real worker query on a local D1 runtime. Check the exported contract from the packed packages without access to TypeScript sources. Repeat the service comparison on two supported runtimes. Keep platform controls, private event audiences, removal, current grants, quiet notifications, approval and delivery backpressure under their original owners. A candidate address by itself grants nothing.
5. This experiment counts selection and separately observes a local fan-out. It cannot establish throughput, permission to copy subscriptions, transport availability or the capacity of one massive broadcast. Application-wide expansion remains proportional to the number of real destinations.

## Gate placement across one rollout · 27 December 2026

The fresh demand planner assumes identical processes. During a rollout the existing side may still be handling work on an earlier partition of the same homes. Count a single closed observation at the present admission stages. Preserve work fixed to a particular live process. Ask which assignments of unstarted work would respect both sides' limits and eligibility, without moving a live reservation.

1. Vary the two prefix cuts independently, including a different finer half on each side, and vary copy counts, losses, total, workspace and cell limits. A unit may be eligible for either side or for only one. Identify when free distribution inside a group is legitimate. Distinguish work held by an individual process from an unsent request restricted to one group. Use the private workbench to find counterexamples to coarse counts.
2. Enumerate assignments directly to individual gates for small cases. Include unidentified, identified and mapped demand, zero survivors, repeated exact rows, fixed placements and asymmetric quotas. For every feasible case compare the smallest and largest attainable assignment to one side. Look for a missing integer in between. Check every construction against the independent placement rules including the selected side of every restricted unit. A one-sided overrun must not appear as a successful placement.
3. For the general case give a proof for the supported geometry, stage assumptions and controls. Require a checkable explanation for a refusal. Compare an approach that simply adds the separate budgets and a placement using the original homogeneous planner where applicable. Test a long chain, large counts up to the existing bound, the largest possible home, and a large layout without allocating its unused leaves. Record representation size and construction cost separately from per-request cost.
4. Exercise compiled packages in clean installations on Node 22 and 24, replay placements through the real local admission controllers where the input has exact record identities and include a known release control. Check slot counts, individual limits, unavailability and the known pinned cases. Bind the examples to the installed interfaces and inspect prior declarations. Keep independent evidence replayable without the private research tooling.
5. This is an offline feasibility question. A proposal cannot admit a live request, reclaim a running process, establish authority, predict later classifications, select the physical record writer or certify provisioned capacity. Preserve the fast path for a deployment with one controller.

## Holding, claiming and returning webhook deliveries · 27 December 2026

Review the work after the filter decision. A preliminary local replay with a single in-flight slot offered A, B, A, A and observed three sends of A while the first delivery was still outstanding. Two simultaneous offers at 9,999 waiting rows both took the last slot. Preserve both controls. Distinguish an arriving fan-out message from an already dispatched delivery encountering a pause.

1. Exercise the original admission and pump functions with real SQLite, then local workerd and D1. Distinguish waiting, claimed, queue acceptance, observed send result, retry, completion, ordinary redispatch and stale recovery. Record order, queue body identities, send count, released claims and the exact durable state, including any dead letters. Expose no real subscriptions or keys.
2. Repeat the same message while in flight, while waiting, while paused and after completion. Race two arrivals for the final waiting position. Check overflow, replacement after stale expiry, queue failure, simultaneous claims at equal times, pause followed by resume and a return of an earlier failed send. Exercise distinct workspaces and endpoints. A failed send must not release a newer claim. Once a receiver has the message, mere repetition of admission must not free its live slot.
3. Consider a page of many subscriptions for the same event. Vary the number of destinations, status, caps, prior waits, page boundaries and batch failures. A sole busy endpoint cannot displace another's queue. Compare database calls and SQL operations, rows read and written, transaction boundaries, sends, message counts and body sizes. Include the costs to one subscriber and to a full or unavailable subscriber. Check all queue results against an independent calculation.
4. Keep actual service decisions, private audiences, install checks, quiet timers, final notices and subscriber policy under their existing owners. Repeat the previous 17 scenarios with each selection index configuration. Check the service suite and real local worker with no external calls. Bind schema changes to their migration and old-reader behavior.
5. Transport delivery remains at least once. An ambiguous send can still cause repeats, as can re-admission after the local claim has gone. Verify the installed SDK inbox against repeated deliveries and record the remaining responsibility of a receiver. Count only the tested surface. Infer no provisioned capacity or global ordering.

## Saving the first webhook key · 27 December 2026

The existing Events route creates an active subscription before its caller receives the one-time signing key. A webhook could arrive before an app has durable verification material. A lost setup response can leave active work whose signing key never reached its owner. Compare this behavior with a separate, opt-in preparation step.

1. Run the current service and an installed consumer. Allow first contact before the setup reply, after its loss, after durable retention and after confirmation. Keep actual publication, installation checks, signing, verification and local reduction in the comparison. Use synthetic identities and in-memory secrets. Expose no real signing key in evidence, tracing, exception text or a public manifest.
2. Vary the last available position under simultaneous registration, activation and explicit enable. Check expiration, cancellation, recovery after losing either activation message, exact identity through repeated requests, a replaced host lifetime and a narrower grant. A staging record must remain invisible to delivery until activation. A retry of activation cannot create a second active subscription or revive a retired one.
3. Give the same endpoint overlapping filters. Identify a specific subscription with a public lookup hint and authenticate the original event with that subscription's key. Count key lookups and transaction entries. Compare the original single-key fallback. A delivery routed by hint must still pass the receiver's installation, workspace, type, audience and signature checks.
4. Verify the exported types, exact requests, response validation, cancellation, private error reporting and offline installation on both supported Node versions. Exercise the original production paths with the new schema. Use the recorded controls to decide how much of the lifecycle is suitable for an SDK and what must remain with the deployer.

### Reinstallation between observations

Accounts updates one row for a reinstall. An event check may never observe a period with no grant. Exercise this case with a staged registration in preparation, at active selection, on an already queued delivery and on the final removal path. Compare a service observation of a live grant with one linked to an installation lifetime. Keep current scope and filter checks in both. Try two removals with the same installation id. Observe the transition out of and back into the active state independently of installation timestamps. Check that an ordinary refresh of a live installation keeps its lifetime, including a review of new tools, and that issuing a fresh token follows the same boundary. Keep the app's local installation lifetime separate. Neither timestamp nor row id alone establishes continuity.

### Counting one app's open subscriptions

For one workspace with 49 active registrations of one app, vary three unrelated populations independently. Keep past disabled registrations of that app, live registrations of other apps in the workspace, or registrations of another workspace. Also grow the first two together. Count local D1 reads for the previous capacity query and for a partial index on the active (workspace, app) pair. Measure the extra writes for an immediate registration and retirement. Measure the actual promotion batch and the cost of an exact status read. Vary expired offers and open offers separately. Check the old service on the expanded schema before using any new route. Separate SQL work from service quotas, elapsed cost and regional capacity.

### The next installation after a delayed observation

Keep one installation id and advance only its Accounts generation. Pause an administrative refresh while the workspace removes the app. Pause an absent-directory reply from the first generation until a second generation has activated its receiver. Try two deliveries in one batch, replacing the installation after the first POST. Test capacity with fifty active rows in the earlier lifetime and with unrelated registrations. Use existing public and legacy management methods on the resulting registrations. An old pending request, a late response and a cached grant must never act as authority over a newer generation. Record which histories fail before modifying cleanup. Keep the live ceiling at fifty. Measure how much database work the next installation adds. Distinguish removing verified predecessors of this one id from changing unrelated registrations.

## Moving a writer to separate hosts · 27 December 2026

The SQLite attachment example requires local files on one machine. Evaluate a split where each storage participant can commit only one local file. Keep the original split for one host and the ordinary record transaction unchanged. Use the same placement law, reviewed limits, record counts, history readers and previous commitments. Treat a durable file at one trusted address as unique. An authenticated operator controls the inventory, hosts, backups and every maintenance call. Exclude cloned authorities, dishonest reports, broken durability, indefinite unavailability and raw access bypassing the adapter. No inference about Internet latency or throughput.

Reject two live writers for the same key, a stale write through a cached handle, an incomplete release, an activation from a partial copy or a timer, replay across cancellations, and recovery that recreates a file. Require a durable stop, cancellable before commitment, and one inspectable, permanent decision after both destinations have promised complete images. Interrupt the processes before and after local commits. Drop replies. Repeat and reorder work. Change a value without changing its length, an indexed due time, an exact split count, a destination, a page and a live claim. Include empty and one-sided copies, two records with the same home, a split below an interval, replay of original requests and reconstruction of the tree. Compare short explicit controls. Count recovery paths separately from periods when an owner cannot serve.

Measure cold transfer and a copy made ahead of the decision, including sparse, adjacent and widespread changes. Separate source scan work, bytes sent before and after stopping the writer, control traffic, local readback, transient space, ongoing app writes and data copied to both destinations. Independently reconstruct all retained rows, schedules and exact private placements. Exercise an exported build out of tree. Record host and load choices. State what each result does and does not show about scaling to a billion records.

### Choosing the transfer workload

Use the established ASCII profile population and its independent C++ census. Choose the busiest 12-bit prefix, lowest prefix on ties. Enumerate every profile there again, check its home, and persist one deterministic product record per profile in a real file under that prefix. Split at the next bit. Compare an empty destination with a seed followed by changes to every 64th profile in primary-key order. Include a smaller comparison at five and 4,096 profiles with no edits, one in 64 changes, adjacent changes, deletions and widespread edits. Vary source page widths and retain control traffic even when every content comparison succeeds. Separate stage costs and logical payload from serialized bytes and count synchronous exchanges per side. Reconstruct ordered row images with a second implementation. Compare demand on this one cell to potential extra control calls. Do not multiply local elapsed times to promise availability.

### A control cost after an unchanged pre-copy

In the 4,096-profile pilot, copying into empty files cost 2,748,609 serialized request and reply bytes over 260 exchanges. A completed and unchanged seed reduced this to 179,703 bytes while retaining all 260 exchanges during the stopped copy. Both exclude setup, commitment and opening. Keep the first implementation at `1e59e03` as the control. Compare grouping adjacent intervals while keeping the 2 MiB envelope. Count the two sides independently. Check every committed position against the single-page result, including a dropped acknowledgement, a changed interval, a longer stale interval and a second attempt. Record the least and most favorable traffic and extra local reads. A time estimate that assigns a price to a network round trip must be labeled as a scenario.

### Separate process recovery

Run a compiled Field Notes application against a local test issuer. Keep user calls in the coordinator and operate each of three independently committed files in a separate child process with its own private channel. The coordinator can supply the approved inventory. It cannot tell a destination the decision without a successful read from the source. Terminate a participant on either side of committing a reservation, a seed, a stop, a cancellation, a stopped patch, a seal, the permanent decision and an opening. Detect the operating system's exit before a restart. Include a complete missing source channel after commitment. Require a refusal there. Check cached handles and both sides of the transfer. After restart retry both people's and agents' original requests against the recovered tree. Match original receipts and queued event ids. Assume an intact durable disk and no host clones. The process exercise cannot simulate a physical power loss.

## Serving one busy record · 27 December 2026

Moving an individual record to a different owner does not divide the work of observing it. Evaluate an optional read handler for a product with a single shared view, such as the public state of one job inside a private workspace. Keep the owner, admission, routing, discovery, tools, grants, responses and write path. Charge every request and authorize it again inside one synchronous transaction. Combine only the load of that exact application row and its common projection for a closed set of requests. A change, prepared operation, receipt lookup, conditional read or caller-specific view is outside this experiment. Evaluate waiting in one process, without a shared result cache.

1. Compare decisions with independent reads at the same observation. Change membership, installation, revision, product permission, expiry, cancellation, version and target. Include a person and agent together, another record at the same 24-bit home, one arrival after observation and one failed transaction. Include controls that reuse one permission, trust admission, load before checking, merge different lifetimes, key only by placement or keep the result for another caller. Record shortest distinguishing paths in the private workbench. A waiting budget must hold for every combination including a group of three.
2. Estimate how many loads are necessary for callers with overlapping windows. Compare a policy that waits until the first deadline, an early dispatch at the size limit and multiple orders of selection to a complete small-instance optimum. Distinguish uniform from individual deadlines. Separate exact placement, key popularity, grouping limit, queue length and window duration. Include skew, zero delay, sparse and bursty arrivals. Timer delays in a process are requests to the scheduler, never a real-time promise.
3. Run ordinary and grouped handlers through an installed app, including generated Job Desk, real validation and synthetic principals. Count authorizations, product reads, projections, successful and refused deliveries, in-flight capacity and loss under overload. Compare actual work for one through many readers, several keys and an edit. Include cancellation before and during capture, stale authority, no eligible requests, a mismatched row, synchronous errors and new work offered while finishing a read. Fail closed without carrying authority, results or private fields to another caller or request. Compare exported packages and independent replays on Node 22 and 24.
4. Keep the single-user choice easy to measure. Count any extra footprint and time. Identify precisely when to avoid grouping. Any gain applies to shared observation only. The exercise cannot reduce the number of callers, decisions or replies. It cannot predict a particular application's live hit rate, provisioning needs, concurrency or latency.

### A denial beside a failed load

Three extra controls at `c1d6bd7` distinguish the first reader implementation from the intended handler. With the default workspace admission of 16, sixteen readers cannot fill a group of 32. A reader denied during the capture can see a generic failure if a permitted reader's load subsequently fails. An adapter that saves the transaction callback and throws can run the saved load later. Keep the authorization refusal private even on a broken read, require a single synchronous observation, and try a size reachable under the default limit. Re-run previous cases and the installed example with the grouped import supplied only by a server using it.

### A resident's attempt identity

The ordinary paired gateway calls at `76b97c1` passed. Running the installed `sdk-agent-read.mjs` against the same build with grouping enabled returned `indeterminate` at the first bound read. A bound agent supplies a valid operation key even on a pure observation. Preserve it in each independent access decision. Exclude it from the common source and result. Verify that two keyed readers and an ordinary reader can receive the same job after independent checks. Reject malformed keys. Exercise the host that records its attempt before dispatch and exposes only a checked field to the provider. Keep effectful reads, key preparation, conditional calls and receipt lookup out of this handler.

## Attach a product file · 27 December 2026

Baseline `4712ab8`. ADR 0053 decision 13 specifies a product's attachment space. ADR 0078 decision 4 uses it for Candor. The existing Worker requests one machine scope in one workspace. Can another product use that same decision and recover an interrupted upload without widening its authority or its storage requirements?

1. Start with a declared, registered, installed app. Exercise its ordinary client credentials, Drive's actual token verifier and its application HTTP routes with local data. Measure a valid call before adapting the issuer. Confirm the installation and manifest still limit the decision. Preserve the Drive product's own audience and separate gateway exchange for people and agents.
2. Reuse the existing Candor port. Retain tests for its five methods and private viewing URL. Require a checked ticket for an exact endpoint, caller and extent. Check a clean current version, missing and replaced files, blocked bytes, unrelated spaces and product refusal. Keep interactive upload credentials out of ordinary status results.
3. Identify what is known after losing the response to reservation, part transfer or completion. Observe the current file **after** a later version has replaced the completed one. Hold ambiguous cases. Do not allocate a replacement automatically or mistake the current version for the one that was requested.
4. Compare bytes and requests under the existing part limits. Include empty, exact-boundary, one byte over, multiple parts, an interruption and the maximum size. Distinguish a schedule calculation, exercise of the client with generated bytes and full service interaction. Keep buffers independent of the number of parts. Charge any verification traffic in full. No live quota, scan, storage, spend or bandwidth assumption enters the result.

### Store and recover the maximum file locally

The installed package runs at `8440ecb` exercised actual part bodies with a counting service. They cannot establish that Drive, a database and a multipart storage backend will accept the entire schedule, return an accurate length over 4 GiB, or release a reservation. Try a second, opt-in exercise. Keep the product and Drive in separate Workers. Use local D1, the Drive schema and a local R2 bucket. Generate exactly 640 distinguishable parts. Lose the first accepted part reply and the commit reply. Check that only those two responses were hidden, the client observes one file and one version, the full download matches the original bytes, the database no longer carries a reservation or part rows and each part crossed the service binding once. Count calls. Separate these results from any production placement, pricing, limits or sustained rate claim.

## Observe an application charge · 27 December 2026

The product asks Billing to reserve or charge against its own wallet scope, once per operation key (ADR 0017). Research and Candor both have local HTTP clients. Connections prices an initial reservation in credits. The agent layer reserves for a turn and charges in steps, with the identity verified by the host. Can one opt-in backend protocol distinguish an authorized submission, an earlier debit and today's hold without changing existing price or wallet semantics?

1. Establish the control with the regular service and no payment configuration. Try usage before and after funding a purely synthetic account in the test database. Vary the original key, amount, units, action, hold, app, workspace and agent. Confirm the existing status for a missing observation route. No real funds, third-party services, real credentials or payment attempts are involved.
2. Require read-only inspection under the same product authority, a match against the actual stored request, and a separate, deliberate write path to the original ledger functions. Reuse the existing primary key, transaction and budget windows. Never use listing privilege or automatic submission for inspection. A refusal can leave no record. Compare a delayed delivery, a changed request under the same key, two partial captures for the same amount and concurrent twins. Review expiry, sweeping, releases, budget limits, permission withdrawal and provider failure independently.
3. Count the histories with equal totals and different evidence using the private workbench. Compare with the HTTP service, local D1, controls for ordinary legacy submissions, authentic synthetic Accounts grants, the actual agent wallet port and an installed consumer. Check every prior idempotency field. Require no release of private balances or payment instructions through this client. Keep the operator's domain decisions and existing clients intact.
4. Measure key retrieval under actual transaction schemas with one through many unrelated lines, a busy ledger and multiple applications and organizations. Price point reads by operations and storage work. Check the existing limiter. Distinguish a capacity floor on read windows, query cost and wallet serialization. Do not claim the product's geometry can divide a wallet or estimate production transactions per second.

### Point reads and the busy wallet

Use a temporary SQLite database per layout with the actual Billing migrations. Grow each to 1, 16, 256, 4,096, 65,536 and 1,000,000 synthetic jobs. Each job has one usage debit, one hold and one partial capture. Reuse short keys across principals. Compare one app in one workspace, eight apps spread over 4,096 workspaces and one workspace with half of all jobs while the rest use up to eight apps each. Use a single local store even for the spread. Count the work the store performs for exact lookups, independent of any routing choice.

Read the SQL from the service. Check the first, middle and last jobs and a deterministic sample, including misses, conflicts and equal ledger amounts. Record query plans, selected rows, SQLite instruction counts, index depth and the database file size. SQLite instructions omit work internal to each instruction. Walk the busiest workspace in order using the actual ledger page bound and cursor lookup. Count how many pages the default read limits can admit per minute. A ledger list lacks the original request key and needs a separate grant. It cannot replace the point observation.

Plan an independent check against the closed-form counts and the literal query interfaces. An index scan in a point query, a result belonging to a different job, a missing ledger prefix or any writes from a read invalidate that run. These are indexing fixtures. Exercise writes, enforcement and recovery separately in the real service.

### Admission with a full starting bucket

Billing uses two token buckets per request. A count in units of 300 or 600 reads describes demand. The implementation refills continuously, and every occupied app and workspace can start with a full bucket. Treat replaying many observations as a local scheduling experiment.

Use the installed `TokenBuckets` on one, 300, 301, 600, 601, 4,096 and 1,000,000 read observations per layout. Test the three database layouts and eight balanced apps in one workspace. Run one separate counter just before the first refill as a negative control. Calculate peak demand per principal and workspace independently, reconstruct the earliest possible last admission with full buckets, and check the scheduled work on both installed runtimes. No network traffic or waiting. A complete inventory of accepted instants is a lower bound on elapsed time only when the independent calculation proves no earlier finish. It never predicts physical service throughput. Keep the billion example arithmetic separate.

## A bounded counter for one or many workspaces · 27 December 2026

An initial control at `db82ffe` exposed two independent problems in `TokenBuckets`. Starting with two live keys in a table of three, a two-key decision left four entries. At the timestamp for midnight UTC on 27 December 2026, a fresh bucket set to 17 per minute admitted only 16 simultaneous requests. The deployed port is specified by ADR 0023. Recheck both the core and the adapters. This exercise is entirely local.

1. Replay a cold burst, the first refill and an idle period under integer millisecond clocks. Cover 1 through 1,000,000 as configured maxima including 7, 17, 120, 300 and 50,000. Compare repeated fractional additions with a reference using exact integer work units. Include an epoch-sized origin, a shifted origin, a multi-key refusal, repeated identical limits and a changed rate. Never discard an earlier obligation when changing a rate. Keep the original response shape and whole-second retry.
2. Compare a table with 1, 2, 3 and 8 places to independent state enumeration and larger mixed traces. An accepted request must retain every live counter and fit all distinct keys at once. Reusing an existing key never needs another place. When all places are needed, return the wait to reuse enough unrequested places together with any quota wait. The first cold input key, absent or fully refilled, names a storage wait. Refusal spends nothing. Reject impossible configuration before mutation. Check explicit idle cleanup and the case where a requested key becomes idle first.
3. Record the amount of work in a single decision at the default 50,000 occupied places. Exercise churn and repeated decisions on only the active keys. Establish a bound on index visits independent of the number of unrelated workspaces except for a logarithmic factor. Preserve the exact earlier 28 metering schedules on both installed runtimes. Measure memory separately from the place bound and CPU time separately from admission delay.
4. Distinguish the local memory adapter, a shared object per authority and an object restart. Confirm a refusal and its exact retry across the adapter boundary with synthetic traffic. Retain existing product outage policy and service defaults. Check compatibility against the original packages. A per-scope meter is separate from the records' home map. It must remain one authority even when a product splits or moves.
