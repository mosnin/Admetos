# Geometry v1

[Architecture](README.md) · [Measured results](verification.md) · [Operating a cut](operations.md)

A team should be able to start on one transactional store and keep its record names and operation semantics as it grows. The invariant is **one authoritative writer for each exact record at any instant**. An increase in traffic may change the way work is grouped, admitted and scheduled. It must never create a second ledger for a record.

To try the mapping on a few records, start with the [developer kit](kit.md). The short command `node checks/sdk-census.mjs field-notes` checks six populations against the installed package. Add `--billion` to place every synthetic profile in the full census. The kit also includes the independent C++ recount.

## Three different coordinates

| Coordinate | Example | Permitted use |
|---|---|---|
| Record | `("org_example1","urn:admetos:demo:profile:0")` | Ownership, authorization and exact reads. The persisted version is further scoped to the installation lifetime. |
| Home | `7,557,636` or `v1/735204` | Stable placement within an app's private namespace. Many records can share it. |
| Cell | `""` at the root, `011100110101` at depth 12 | Capacity budgets, admission and reporting for a particular layout revision. |

At any time, read and change, agent and person, retry and receipt lookup all compute the same home for the record. The actor *does* enter the operation key. Replacing the actor can change which evidence is visible without changing record placement.

For example, profiles `3642` and `6899` in `org_example1` both reach `v1/2960cf`. They must have separate versions, operations and access decisions. Full-key isolation for that pair is a regression test. Authorization never depends on knowing a home name.

## Coordinate function

1. Take the exact verified workspace id and the exact record URN accepted by `parseUrn`. The workspace string is 1–128 JavaScript code units without C0 controls or DEL. The URN is at most 256 code units. Use the workspace **id** even if a slug or display name changes. Retain case and Unicode spelling.
2. Serialize the ordered pair with ECMAScript `JSON.stringify([orgId, subject])`. No spaces or Unicode normalization. Iterate UTF-16 code units, including both halves of a supplementary character.
3. Use the two unsigned 32-bit lanes of the platform's `stableHash`. With every operation modulo 2³², start `a = 0x811c9dc5` and `b = 0x01000193`. For each code unit `c` update `a = (a xor c) * 0x01000193` and `b = (b xor c) * 0x5bd1e995`.
4. Set `x = a xor rotl32(b, 13)`. Apply the public-domain MurmurHash3 `fmix32` finalizer. Take the high 24 bits as an unsigned integer. The wire name is `v1/` followed by exactly six lowercase hexadecimal digits.

```text
x = (x xor (x >>> 16)) * 0x85ebca6b
x = (x xor (x >>> 13)) * 0xc2b2ae35
x =  x xor (x >>> 16)
home = x >>> 8
```

This is a deterministic load distribution function. It offers no authentication, secrecy or protection from deliberately concentrated demand. The independent vectors include quotes, backslashes, Unicode, a change in tenant, a change in app and a collision. See `packages/sdk/test/fixtures/geometry-v1.json` and `scripts/geometry-vectors.py`.

The uniform-placement planning estimate for a billion independent records is 59.6 records per home. Many orders of magnitude more logical records than groups are ordinary. The observed maximum in this particular population was 104. A 24-bit coordinate makes a complete 32-bit counter census 64 MiB. A production point lookup allocates no such table. A different width or coordinate algorithm requires a new geometry version and migration.

## Grouping homes

`CellLayout` is a complete binary tree represented by a **cut**. Every bit string shorter than `depth` is implicitly split. `splits` adds up to 4,096 distinct internal prefixes of length `depth` through 23. Every deeper prefix must have its parent in that set. Revision is a positive safe integer. Unknown fields, invalid bits, duplicates, gaps and attempts to split complete homes are rejected by the runtime validator.

```json
{ "geometryVersion": 1, "revision": 7, "depth": 1, "splits": ["0", "01"] }
```

```text
                    root
                 /        \
                0          1          ← 1/2
              /   \
             00    01                 ← 00 covers 1/4
                  /  \
                010  011              ← each covers 1/8
```

Begin at the first `depth` bits of a zero-padded, 24-bit big-endian path. While the current prefix is internal, append one bit. The stopping prefix is the cell. Every path terminates in at most 24 decisions and has exactly one stopping prefix. No leaf can be an ancestor of another leaf, so the cells are disjoint and cover every home. Cell count is `2^depth + splits.length`. A split replaces one leaf with its two children. An explicit sibling merge reverses that grouping and still advances the revision.

```ts
import { admission, geometry, homeName } from "@admetos/sdk/geometry";

const start = geometry();
const point = start.route("org_example1", "urn:admetos:demo:profile:0");
const first = start.split("");
const next = first.split("0").split("01");
if (homeName(point.home) !== "v1/735204" || next.cell(point.home) !== "011") {
  throw new Error("Geometry v1 disagrees with the reference vector");
}
const gate = admission({ total: 64, perWorkspace: 8, perCell: 24 }, start);
const ticket = gate.enter(point.orgId, point.subject);
if (ticket.ok) {
  try {
    if (gate.reconfigure(1, next)) throw new Error("Changed a busy cut");
  } finally {
    ticket.release();
  }
}
if (!gate.reconfigure(1, next)) throw new Error("Lost the expected revision");
```

`geometry()` starts with revision 1, depth zero and no exceptions. It can represent all 16,777,216 singleton cells with depth 24 and zero exceptions. Metadata scales with the explicit split count. Lookup cost depends on the input lengths and the fixed 24-bit path. Admission counters exist only for active requests. A cut can change the cell for a record. Its durable home and the data key stay fixed.

### How the fast path works

The prefix walk above is normative. The reference implementation compiles an immutable cut once and looks up prefix lengths. A uniform cut needs no table. With explicit splits in the first 12 bits, a table of at most 4,096 bytes stores the depth reached in each interval. Process parents first. Each child overwrites only its own subinterval. Deeper internal nodes use the integer represented by `1` followed by the bits of the prefix, so leading zeroes survive. Continue the walk from the table's depth or the uniform depth until that integer is absent.

The router formats a label from at most two 12-bit pieces. One lazy dictionary per module keeps at most 4,096 binary spellings. A root lookup never populates it. No label depends on a user or a previous routing decision. Share a router across calls and replace it only when adopting a reviewed layout. Repeated construction can cost more than walking an occasional long path. See [the comparison](verification.md).

### Reserve capacity before you know the target

`serveApp` and `routeApp` reserve from the same total before token verification, attach the verified workspace before consuming its body and charge a cell once the subject is known. A timeout can finish the HTTP reply while unfinished work still holds capacity. This keeps a slow lookup from disappearing from the budget. An installation with one shared endpoint still needs edge protection and the platform's rate limits. A local process cannot guarantee fair allocation among unknown callers.

For custom ingress code, `gate.prepare()` returns a reservation or `undefined` at the total limit. Call `identify` exactly once with the authenticated org. A false result rejects the workspace and releases the reservation. After validating the body, `enter` binds the subject against the current cut. Release in `finally` even after a failure. A ticket and its reservation release the same slot at most once. The synchronous `gate.enter(orgId, subject)` shorthand remains available for work with known identity and target.

```ts
const pending = gate.prepare();
if (!pending) throw new Error("Process is busy");
try {
  if (!pending.identify(point.orgId)) throw new Error("Workspace is busy");
  const ready = pending.enter(point.subject);
  if (!ready.ok) throw new Error("Group is busy");
  if (ready.route.home !== point.home) throw new Error("Record moved");
} finally {
  pending.release();
}
if (gate.stats().active !== 0) throw new Error("Capacity leaked");
```

## Advising a split

Use one **closed observation window**. Pick a single additive unit appropriate to the bottleneck, such as writes, bytes or service microseconds. Aggregate positive demand per home, sort the distinct rows by ascending home and supply independent control totals. Define the maximum permissible units per cell and a change budget. Do not feed this planner percentages, averages or latency percentiles.

```ts
import { capacitySurvey } from "@admetos/sdk/capacity";

const survey = capacitySurvey(start, {
  capacity: 8, expectedHomes: 3, expectedUnits: 15, maxNewSplits: 2,
});
survey.add(0x000001, 5);
survey.add(0x400001, 5);
survey.add(0x800001, 5);
const result = survey.finish();
if (result.kind !== "review" || result.proposed.cellCount !== 3 ||
    result.stats.peakBefore !== 15 || result.stats.peakAfter !== 5) {
  throw new Error("Unexpected capacity recommendation");
}
```

**Why the proposal is minimal.** For each current leaf, retaining it when its total exceeds the ceiling violates the constraint. Its split is therefore compulsory in every feasible refinement. Apply the same argument recursively. When a node fits, all its descendants fit because demand is nonnegative. Splitting it further is unnecessary. An overloaded single home has no solution under the prefix constraint. This proves minimality of the *number of additional binary splits* among refinements of this cut, for the observed additive demand and ceiling. It assumes no redistribution between homes. It says nothing about minimum cost, number of servers, future demand, reclaiming cold groups or joint latency objectives.

The streaming implementation closes sibling ranges as they leave the input, retains a path of 25 counters per measure, the current exceptions, a bounded proposal and up to eight hot examples. It uses O(24 × populated homes) time plus bounded layout construction and O(24 + current exceptions + change budget) auxiliary space. Sorting and collecting the input occur upstream. Total checks catch truncation. Equal totals do not prove that an observation is fresh or honest.

| Decision | Operator response |
|---|---|
| `fits` | Leave the layout alone. Examine other resources separately. |
| `review` | Recount independently. Inspect costs, skew, tenant fairness and headroom. Compare-and-set the proposed layout only after review. |
| `hold/incomplete` | Rebuild the source window. Never extrapolate omitted rows silently. |
| `hold/change_limit` or `hold/layout_limit` | No partial proposal. Use a separately reviewed staged layout or a larger uniform depth, then resurvey. |
| `hold/overloaded_home` | Inspect the exact hot records. If several are responsible, review [ordered ranges](ranges.md). |

Invalid input ordering, duplicate homes, overflow or nonpositive demand throws and closes the survey. The method never modifies a running controller. For several bottlenecks use one closed interval and the joint review below.

## Reviewing several resources together

A service can have room for more profiles in one cell while running out of write capacity in a different cell. Give each resource its own additive measure and ceiling. An empty range still needs to report, even when all expected totals have already arrived. Otherwise a later reader cannot distinguish a measured zero from an unobserved part of the population.

```ts
import { workloadSurvey } from "@admetos/sdk/layouts";

const study = await workloadSurvey({
  windowVersion: 1, appId: "demo", domain: "production", snapshot: "export-004",
  start: 0, end: 60_000, layout: start.layout, expectedHomes: 4, maxNewSplits: 3,
  metrics: [
    { name: "records", capacity: 5, expectedUnits: 9 },
    { name: "writes", capacity: 4, expectedUnits: 8 },
  ],
});
const west = study.partition("0");
west.add(0x000001, [4, 1]);
west.add(0x400001, [3, 0]);
const east = study.partition("1");
east.add(0x800001, [1, 4]);
east.add(0xc00001, [1, 3]);
const decision = study.review([west.finish(), east.finish()]);
if (decision.kind !== "review" || decision.proposed.cellCount !== 4 ||
    decision.stats.metrics[1]!.peakAfter !== 4) throw new Error("Check joint capacity");
```

Here the western half exceeds its record ceiling and the eastern half exceeds its write ceiling. Both halves must split. Even without a complete roster at the coordinator, the two reports suffice to reconstruct the proposed four cells and both measured peaks.

**The private reporting protocol** uses `WorkloadWindow` and `WorkloadReport` v1. All observers use one authenticated, immutable source snapshot. Give it a unique reference, app and rollout domain, a start and exclusive end in UTC milliseconds, the current layout, independent totals and a change budget. Name 1–8 resources in fixed order. One row contains all nonnegative integer quantities at a home. At least one must be positive. Expected home count refers to this union of occupied homes. Every quantity and column sum must be a safe integer. Keep rates, percentiles, lag objectives and non-additive constraints separate.

1. Normalize the current layout by sorting its exceptional prefixes lexically. The window binding is the platform `argumentsHash` of `{protocol: "admetos.workload.window.v1", window}`. A digest identifies the question. The host still has to authenticate the answer and verify its source.
2. Assign each worker a binary prefix, including `""` for a single worker. Read occupied homes inside that range once in strictly increasing numeric order. Call `finish()` even on an empty region. A report carries metric totals and peaks, required split count, up to eight overloaded home numbers and the complete extra prefixes in lexical order. If the count exceeds the change budget, the list is `null`.
3. Fold adjacent siblings with `study.combine(left, right)` or stream a complete ordered cover using `study.collect()`, `add(report)` and `finish()`. A worker boundary can lie inside an active cell. At its parent, add totals. An existing division or an excess in **any** column requires taking the larger child peak in **each** column for the new cut. An undivided parent within all limits uses its total. The reported post-change peaks therefore correspond to the same cut. The minimality argument above applies independently at every over-limit node.
4. A gap before the next report, overlap, reversed input, mismatched binding or inconsistent report throws and closes the collector. Missing final coverage or different control totals put the review on hold. Inspect any overloaded home separately. A valid recommendation still needs independent review, a fresh revision comparison and physical resource checks.

The ordered reduction retains at most 25 pending summaries. Each contains at most eight columns and the bounded split list. The worker keeps one path plus exceptions and its bounded proposal. Subdivision changes no full identity. A faulty trusted observer can invent internally consistent reports. Compare source watermarks, sample the underlying measurements and reconstruct the plan independently before acting. The [billion-profile comparison](verification.md) demonstrates both resource conflicts.

## How long to keep a split

A capacity report describes one interval. To understand switching cost, collect consecutive reports against the same minimum deployment. Compare [four strategies over time](history.md) with `reviewLayoutHistory`. This replay uses the required cut for each interval and an explicit price for keeping, opening and retiring capacity. Check the actual workload, current revision and fleet limits again before applying any result.

## Changing a live layout

The SDK separates the planner, the retained operator decision and each running gate. A planner cannot install its own recommendation. A running process never reads the journal on the routing path. Authenticate the control channel and make the application and rollout domain explicit. A typical domain is `production` with an independent journal for `staging`.

```ts
import { layoutJournal } from "@admetos/sdk/layouts";
import { memoryStore } from "@admetos/sdk/storage";

// In production, place the journal on one durable administrative owner.
const journal = layoutJournal({
  store: memoryStore(), appId: "demo", domain: "production",
});
const live = admission({ total: 32, perWorkspace: 8, perCell: 8 }, start);
journal.record(0, start.layout, "initial");
const active = live.enter(point.orgId, point.subject);
if (!active.ok) throw new Error("Expected a permit");
try {
  // The operator has reviewed the proposal from the preceding example.
  const saved = journal.record(result.expectedRevision, result.proposed.layout, "review-024");
  if (saved.kind === "conflict") throw new Error("Review the newer head");
  const head = journal.read();
  if (!head) throw new Error("Missing control record");
  const applied = live.regroup(live.stats().revision, geometry(head.layout));
  if (applied.kind !== "applied" || applied.active !== 1) throw new Error("Hold rollout");
  if (active.route.revision !== 1) throw new Error("Original ticket changed");
} finally {
  active.release();
}
if (live.stats().cells !== 0) throw new Error("Leaked charge");
```

`layoutJournal` requires a dedicated `AtomicStore`, app id and rollout domain. The initial revision is one. Each new record requires the expected head, exactly the next revision and a unique opaque review reference. A repeat of the same reference and normalized layout can recover the old entry after an ambiguous response. Conflicting references and stale proposals return `conflict`. Every accepted entry is retained. Read the current head explicitly before rollout. Reversing a grouping is another reviewed change at a higher revision.

There are two adoption methods.

- `reconfigure` requires a drained gate. When an owner can drain cheaply this is the simplest method.
- `regroup` can act while calls are in progress. It folds counts of the currently occupied homes under the new grouping. If any resulting group would exceed the cell cap or the revision check fails, it leaves the old layout and all counters unchanged. Otherwise one synchronous swap adopts the complete projection. This requires a temporary map of occupied groups and at most 24 prefix decisions per occupied home per layout. Bound this pause using the process concurrency limit. A release discharges the **current** group for that home exactly once. Its original route stays readable for tracing.

**Why this preserves admission.** Every routed ticket adds one unit at its home. A cut partitions all homes, so summing their counts under any cut counts every routed ticket exactly once. Preparing requests already count toward the total and any attached workspace. They join a cell only after routing against the current cut. Testing the proposed sums before swapping preserves every cell limit. The process and workspace counts are untouched. A replacement controller initialized with zero counts can exceed the cap immediately. The two colliding records above are an executable example. Neither method changes identity, ordering, storage placement or an active caller's authority.

These checks apply to one controller. A fleet can temporarily contain several revisions during rollout. Use an independent [fleet budget](fleet.md) and [the operational checklist](operations.md) to manage skew, process restarts and change approval.

## From one process to a fleet

| Stage | Placement | What changes |
|---|---|---|
| Five people | One process with a dedicated SQLite connection or a small hosted owner | One root cell. No cluster controller, user directory lookup for routing or empty-shard provisioning. |
| Many records | Fixed groups of homes assigned to independent SQLite writers, or one lazy Durable Object per home | Scale by demand. Send the request to the correct writer before a transaction starts. Keep all of a record's operations and event state together. |
| Large population | App-specific private owner namespace, distributed ingress, bounded access projections and separate asynchronous read models | Direct one-home routing. Reconfigure admission locally and enforce global ceilings separately. Distribute membership withdrawals and reconcile lag. |
| Several hot records at one home | [Private exact intervals](ranges.md) within the existing prefix | Require exact addresses at both hops, separate admission checks and approved changes to the writer tree. |
| One dominant record | One single-writer history regardless of cell depth | Shed optional work, coalesce loss-tolerant updates, batch operations or redesign the domain into independently valid records. Preserve each required order. |

An admission split never copies data. A move from one SQLite database to several, or a change of physical binding for a home, **is** a data migration. Fence the old writer, drain pending work, capture a complete consistent image, verify versions, receipts, inbox, schedules and grants, cut over once and deny writes at the old owner. Never dual-write or fall back to a second writer on timeout. See [the migration runbook](operations.md). A [dedicated SQLite owner](owners.md) can perform this subdivision on one host in a single attached transaction. The directory of physical prefixes and intervals has a separate history from admission groups.

### Count active owners as well as occupied homes

One durable timer per active physical owner can cover publication and maintenance without waking every possible home. Fix the binding before committing any rows. Retain an independent repair path for exhausted runtime retries. In the [scheduling experiment](verification.md) a burst of 65,536 distinct profiles needed 4,097 pages under a fixed 12-bit binding and 65,406 under 24 bits. The busiest owner needed two pages in the first case and one in the second. A single hot record needed 2,048 pages either way. The tradeoff is between parallelism, work per owner and timer cost. Measure active jobs and oldest pending age at real service rates before choosing.

### Apply the same principle to access

For a small team, keep the roster with the records. Replicating every person's membership into every record partition would make the number of rows grow as the product of those counts. The [optional private directory](protocol.md) places each full principal once in a separate namespace. Record owners retain their own installation and local product rules. A large workspace still needs distribution of installation observations, withdrawal, key retirement and erasure. Limit refreshes to active owners and refuse a cold start without fresh authority.

In [the directory experiment](evidence/directory-linux-x64.json), 10,000 principals visited four of 64 record partitions each. The directory held 10,000 roster rows. Full roster replication would have used 640,000. The private check trades replication for an extra lookup at each authorization boundary. A single busy agent still concentrates its directory reads. Give that identity an explicit limit. Keep a reserved budget for withdrawals and recovery.

A [paired replay](directory.md) compares the record owner with the principal owner. At depth 12, even the best one-to-one placement of directory groups could keep only 652,556 of two billion synthetic contacts on one machine. Prefer measuring the cost of a real lookup before relocating groups. An optional private transport can group up to 32 questions for the same workspace and directory cell. A full group still requires 32 independent checks.

### Moving one busy group

Separating storage has a different cost from changing admission. A [local split](owners.md) can attach three files. An [independent transfer](transfer.md) reserves two new writers and retires the source only after both destinations confirm their complete rows. It can pre-copy while the source is live. The final pass still stops this writer. In the [peak prefix trial](transfer-checks.md), cold copying used 157,236,036 bytes of requests and replies. With a prior copy and changes to every 64th profile, the stopped copy used 15,952,672 bytes but nearly twice as many exchanges. Price both directions and the earlier copy before deciding.

### The cost of removing a boundary

Retain the history behind a physical cut. The same regions can have different legal moves and very different copy costs on the way back. For a stopped SQLite deployment, [price the return](contraction.md) and compare with the cost of carrying spare capacity. Keep a shallow split history when other costs are equal. An [experiment on the same billion keys](verification.md) compares a depth of 16 with 65,535 for the same 65,536 regions.

### How many gates could accept the work?

For a trusted snapshot, [size a batch](demand.md) from total slots, the busiest workspace and the busiest cell. Each is a separate bound. With identical gates, unassigned unit requests and no forced destination, the greatest of the three copy counts is attainable. With the example limits, a million simultaneous requests in a million workspaces need two gates. Concentrating them in one workspace requires at least 1,000 for the workspace limit alone. With one billion simultaneous requests spread one per synthetic workspace the total fits 1,000 gates, but the busiest of 4,096 cells requires 1,009. [Compare three distributions](verification.md) at that load. Existing placements, online arrival order and physical writers need separate treatment.

### A workload budget for a billion accounts

Treat the following as a sizing example. Assume 1,000,000,000 accounts, 1% active in a busy minute and three record calls per active account in that minute. That gives 500,000 calls/s on average during that minute. A 3× instantaneous burst gives 1,500,000 calls/s. At 100 ms mean service time, Little's law gives approximately 150,000 concurrent calls at sustained burst load. At 4,096 balanced cells, the mean is about 366 calls/s per cell. Each additional receipt read, approval, token exchange, CRDT room or event fan-out adds separate work. A cell may contain thousands of distinct physical writers.

If 10% of the busy-minute calls are writes, 50,000 writes/s at one KiB of retained evidence per operation would generate 4.42 TB per day at that sustained rate, before indexes, backups and replication. This makes retention, archival lookup, cardinality and revocation distribution first-order design constraints. Never drop evidence and then accept an old command as new. Establish a product-specific replay horizon and a refusal rule for retired keys, or preserve exact evidence permanently. The default retains operation evidence. The [optional prepared key](protocol.md) binds the predecessor and installation independently of later receipt availability. Budget both the active window and a delayed maintenance backlog. [SQLite measurements](verification.md) show why deletion and physical reclamation need separate estimates.

Measure **per-home** contention, application permit cost, effective workspace limits and every dependency before setting an SLO. The census proves address coverage for its inputs. A commercial deployment still needs provisioned capacity, a demand trace, destructive-failure rehearsals in an isolated environment, real key sizes, a cost model and staged production evidence.
