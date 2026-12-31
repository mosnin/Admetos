# Split a busy home

[Architecture](README.md) · [Geometry](geometry.md) · [Physical owners](owners.md) · [Verification](verification.md)

One workspace in the synthetic census contained **104 different records at home 198738**. No prefix can distinguish them. The operator can keep their original addresses, put those records into eight ordered intervals and send 13 records to each writer. A single popular record still needs one ordering authority.

Start with a single owner. Stay with ordinary [prefix groups](geometry.md) when they fit. Consider an ordered partition when several hot records share a home, when the number of available writers matters, or when a storage review has to bound how many records it touches. All calculations here are private. Issuers, agents and user interfaces need no directory of other people's keys.

## Try the two-workspace example

Run `npm run test:ranges` in the installed Field Notes project on recent Node 22 or 24. The fixture finds two notes from different workspaces at the same home. A person saves one. An agent saves the other using the same operation key. The operator divides a temporary SQLite file, reopens the retired parent and reconstructs the directory. Both original requests replay. An alternate principal cannot read the original receipt. A new note also routes correctly and three distinct events reach the recording bus. See `ranges.mjs` for the complete procedure.

## Pick the question

| Question | First tool | Inputs and guarantee |
|---|---|---|
| How close can each boundary come to an equal share? | `rangeSurvey` | Count nonempty homes, then inspect just the homes containing targets. Minimizes cumulative boundary error. |
| How small can the busiest writer be? | `minimizeRangePeak` | Supply ordered positive weights. Minimize the highest load under a position cap, then use the fewest positions. |
| Which current writers must change? | `planRangeGrowth` | Preserve all current boundaries. Minimize peak, then distinct records affected, then positions. |
| What if weights stay the same across many plans? | `indexRangeLoads` or `indexRangePages` | Reuse an immutable observation. Compare multiple limits before making a decision. |
| Can a running instance take the change? | `rangeAdmission` | Recount real reservations against proposed local limits. A refusal leaves the budget intact. |
| Can a quiet installation use fewer writers? | `recoverWriters` and `planJoins` | Inspect the exact split history. Price [eligible sibling joins](contraction.md) against a copy budget. |
| Can an operator divide this database? | `splitRange` | A separate, irreversible [storage operation](owners.md) under an explicit review of that file. |

A **position** is an ordinal inside one private partition. A **writer** is a physical identity selected under a storage authority. An extra cut can renumber almost every position while requiring replacement of only one writer. Keep traffic limits, credentials, file names and durable identities out of position numbers.

## Order and scope

An address sorts by numeric `home`, then `orgId`, then the complete `subject` URN. Compare strings lexicographically as unsigned UTF-16 code units. Do not fold case, normalize, compare as numbers or apply a locale. A bare `{ home }` precedes every record at that home. A record exactly equal to a boundary belongs on its **right**. A position extends up to, and excludes, the next lower bound. The first and last endpoints are implied by the existing binary prefix. The empty prefix covers the app.

- `RangePartition` v1 contains exactly `rangeVersion`, `appId`, `prefix` and `boundaries`. Supply 0–65,535 strictly increasing interior bounds. The directory copies the input, validates every exact coordinate and uses binary search. Lookups also recompute the address and reject an out-of-prefix record. A new record needs no new directory entry.
- `RangeSample` identifies one closed observation of the app, prefix and named domain. Choose a fresh snapshot id in the operation key grammar. Count each distinct workspace and URN once. For a physical review include tombstones and deduplicate across installation lifetimes. Use one positive integer weight per address. All counts and totals must fit in safe integers. An empty app can have a partition with no boundaries and needs no workload plan.
- Exact boundaries can contain identifying data. Keep the directory, evidence and backups under operator access and retention controls. Use `@admetos/contracts/placement` for portable ordering. See the [wire cases](interop.json), including two workspaces at home 16282799 whose Unicode scalar order differs from UTF-16 order.

## Three records, three different questions

The following examples form one TypeScript module. Three actual keys from the synthetic census share a home. For this exercise their activity is four, four and one unit in address order.

```ts
import { address } from "@admetos/sdk/geometry";
import { rangeSurvey, type RangeSample } from "@admetos/sdk/ranges";

const rows = [102339493, 110628891, 119975205].map((id, i) => ({
  ...address("org_example1", "urn:admetos:demo:profile:" + id),
  units: i === 2 ? 1 : 4,
}));
const sample: RangeSample = {
  appId: "demo", prefix: "", domain: "profiles",
  snapshot: "example-1", records: 3, units: 9,
};
const survey = rangeSurvey(sample, 3, [
  { home: 198738, records: 3, units: 9 },
]);
const refined = survey.refine(sample, rows);
if (survey.whole.peak !== 9 || refined.peak !== 5) throw Error("Survey");
```

### Aim at equal shares

For `K` requested positions and `U` total units, boundary `j` aims at `j × U / K`. Choose the nearest available cumulative load, breaking ties downward. Repeated cuts and the endpoints collapse. Here the targets are 3 and 6. Both choose 4, so the two realized loads are **4 and 5**. The maximum absolute error is 2. Each boundary can be chosen independently because nearest prefixes never go backward.

Supply one row per nonempty home in increasing order. The first pass works even when no exact keys can be read. `survey.detail` identifies at most `K − 1` homes needing a closer look. Supply *all* their records in the stated order from the original observation. The SDK checks page-independent totals, addresses, order and membership. It retains target information proportional to `K`. A target on an existing edge needs no detail. Integer comparisons avoid rounding the target. The reported maximum error rounds up.

Closer boundaries need not lower the busiest load. For weights `[2,3] | [3,2]` with two records in each home and three requested positions, the home plan yields `[5,5]`. The refined plan yields `[2,6,2]`. Use the next calculation when six units would be unsafe.

### Minimize the peak

```ts
import {
  indexRangeLoads, rangeDirectory, type RangeRank,
} from "@admetos/sdk/ranges";

const index = indexRangeLoads(sample, [
  { records: 2, weight: 4 }, { records: 1, weight: 1 },
]);
const free = index.minimizePeak(3);
const neighbors = ({ rank, unitsBefore }: RangeRank) => ({
  rank, unitsBefore, previous: rows[rank - 1]!, next: rows[rank]!,
});
const partition = free.bind(sample, free.boundaries.map(neighbors));
const directory = rangeDirectory(partition);
if (free.peak !== 4 || directory.locate(rows[2]!) !== 2) throw Error("Rank");
```

This time three positions hold **4, 4 and 1**. Three units cannot hold the first record. The review includes that failed trial in `rejected`. It records the threshold one below the optimum, how many positions were filled, how far those positions got and the next weight.

For a trial limit, put the longest affordable prefix in the first position and repeat on the remainder. By induction no other partition reaches a later record after the same number of positions. Moving the start forward can only make a fixed suffix cheaper. This proves feasibility and the minimum number of positions for that limit. Feasibility is monotone. Binary search starts at the larger of the heaviest record and the rounded-up mean. Adding the heaviest weight minus one to that bound suffices, because every nonfinal group must then reach at least the bound.

`minimizeRangePeak(sample, K, runs)` is the one-shot form. A run lists adjacent records of the same weight. One run may cross a home, and one cut may fall inside a run. The result has at most `K − 1` ranks. Rank `r` is the number of records strictly before the proposed right side. Read entries `r − 1` and `r` together with the true cumulative weight at `r`. Use the same snapshot for binding even if the weight index was discarded. The SDK verifies the claimed ranks, cumulative weights, neighboring weights, coordinate calculations and order. The operator must establish completeness and real adjacency. A matching snapshot label cannot do that.

### Keep existing boundaries

Suppose a writer already serves the first record and another serves the last two. Saving one more unit of peak load requires replacing the second writer. A budget of one affected record precludes that move.

```ts
const current = refined.partition;
function grow(maxAffectedRecords: number) {
  return index.planGrowth({
    current, occupancy: refined.loads,
    maxPositions: 3, maxAffectedRecords,
  });
}
const held = grow(1);
const ready = grow(2);
const change = ready.bind(sample, ready.boundaries.map(neighbors));
if (held.peak !== 5 || ready.peak !== 4 ||
    change.steps.length !== 1 || change.steps[0]!.position !== 1) {
  throw Error("Growth window");
}
```

Use `writerIndex(root, history).partition` for a history of subdivisions. Once joins are possible, use `recoverWriters` on the authoritative files or `replayWriters` on a verified complete inventory. Count records and units in *each* old position at the snapshot, including `{ records: 0, units: 0 }` where needed. Check every old boundary and the inventory against the storage authority. The SDK checks sums at every old rank. Both neighbors at each new boundary must lie in the same original position. For a one-shot request use `planRangeGrowth(sample, window, runs)`.

At limit `L`, any old position exceeding `L` must be divided. Charge all of its distinct records once. Keep the other positions intact and reserve one position for each original interval. Apply longest-prefix packing independently inside each overloaded interval. If the mandatory population or the minimum required positions exceed the budget, no allowable refinement can succeed. The current peak always supplies a feasible upper bound. `rejected` shows the first failure encountered at one unit lower. Possible reasons are `movement`, `positions` and `record`. There may be more than one obstruction.

This calculation has **one additive resource** and two limits. A plan that reduces activity can increase the largest record count. For multiple simultaneous ceilings use the [joint prefix review](geometry.md) or separately verify every proposed interval against all resources before adoption.

## Price an installation

A growth review prices both distinct keys and repeated work. `affectedRecords` counts each original key once. `recordCopies` sums both child populations at every step as an exact decimal string. It can exceed the largest safe integer. `maxDepth` bounds how often a key is copied. File capacity must also cover operation evidence, queue entries, duplicated authorization rows, indexes, journals and backups.

For each old writer ending in `m` nonempty intervals, any binary schedule needs at least `ceil(log2 m)` levels. At this height a leaf can occupy a power-of-two block of aligned slots. Each doubling puts that leaf a level closer to the root and saves its population in copies. The planner considers these blocks in order and retains the greatest saving for each reachable offset. Ties give the later leaf the smaller block.

When the next power of two leaves over 256 spare slots, first split at the median interval count and repeat the calculation in each half. This bounds the per-subtree decision table below 16 MiB for at most 65,536 positions. Each leaf considers at most 257 offsets and nine block sizes per offset. A positive `fixedSplits` counts forced median choices where a cheaper order might exist. The depth stays minimal and the schedule costs no more copies than recursive median splits. Zero certifies minimum copies at that depth for each original writer **with these final boundaries**.

Steps are in parent-before-child order. A null parent names the original writer at `position`. Otherwise use the recorded child on `side` from the earlier zero-based `step`. Each cut needs new approval and a separate transaction. A stop between steps leaves a valid intermediate tree. Rebuild from permanent decisions, reconcile access, inventory the remaining work and obtain a fresh review. Reversing the array cannot undo a committed subdivision.

## Reuse a closed observation

The run index accepts up to 2,097,152 input rows, including consecutive equal rows. It coalesces equal neighbors into two cumulative arrays, each bounded at 16 MiB of numeric payload. Capacity grows by doubling. Allow transient old and new arrays during growth. Indexing is linear in input rows. Each greedy step uses a binary search over maximal runs. For a free plan with maximum weight `W` this takes at most `ceil(log2 W)` search trials plus the accepted and rejected trials. A growth plan uses the current peak for the upper bound and inspects the old positions in each trial.

For a dense signal, use the opt-in synchronous Node maintenance import in a private worker. Here a three-byte buffer stands in for a random-access snapshot.

```ts
import { indexRangePages } from "@admetos/sdk/range-pages";

const bytes = Uint8Array.of(4, 4, 1);
const paged = indexRangePages(sample, {
  pageSize: 2, cachePages: 1,
  read(start, count) { return bytes.subarray(start, start + count); },
});
if (paged.minimizePeak(3).peak !== free.peak) throw Error("Page order");
```

The caller owns the source. Pin **one immutable revision before the first read** and supply positive safe integers at consecutive zero-based ranks. A read must return the requested count, including a short final page. Scratch buffers may be reused. Keep file handles open for every index query and release them afterward. Bind a completed review separately from the trusted address inventory.

| Resource | Bound |
|---|---|
| Page width | Power of two from 1 to 65,536. Default 4,096. |
| Page count | At most 1,048,576. The default width covers 4,294,967,296 records. |
| Numeric directory and checksums | `40 × pages + 8` bytes plus object overhead. Each page stores an ending total and 32 checksum bytes. |
| Cached numeric payload | At most 8,192 pages and 32 MiB. Default at most 1,024 pages and 8 MiB. Set `cachePages: 0` to disable caching. |
| Temporary and other state | Account separately for the current page, source buffers, planner results, scheduling tables, caller data and runtime overhead. |

One full scan checks totals and records a SHA-256 checksum over the local bytes of each page's cumulative values. A lookup searches the page totals, then the selected page. On a cache miss it verifies the page again. A change in order under an unchanged total matters. With two positions, `[1,2,1]` needs a peak of three and `[2,1,1]` needs two. Read errors and mismatches invalidate the index and clear its cache. Start a new index from a verified capture.

A hit answers for the original snapshot. A reread can tell you about the page just read. Neither observes changes elsewhere. A first pass spanning two revisions can store an inconsistent combination and subsequently verify those same bytes. Take a database snapshot or seal an ordered export first. Never treat the checksum as authentication, a publication signal or evidence of the latest writer.

## Change admission independently

```ts
import { admission } from "@admetos/sdk/geometry";
import { rangeAdmission } from "@admetos/sdk/ranges";

const base = admission({ total: 8, perWorkspace: 4, perCell: 8 });
const gate = rangeAdmission(base, {
  revision: 1, partition: current, limits: [2, 2],
});
const result = gate.regroup(1, {
  revision: 2, partition: change.partition, limits: [2, 1, 1],
});
if (result.kind !== "applied") throw Error("Unexpected hold");
```

Pass `gate` as the app's `admission` port. It requires the full app prefix and adds per-position limits to the underlying service, workspace and cell limits. Zero closes an interval to new work. Each assigned ticket retains its complete address until release. Preparing and identifying a ticket still charge the base. The new interval charge begins on entering a subject. Finish work before releasing, including when a caller has disconnected.

A synchronous regroup compares the expected revision, requires a newer revision, projects all assigned tickets into a temporary set of counters and adopts only if every counter fits. A release then decrements the new counter. A hold can mean revision mismatch, insufficient capacity or retirement. `retire()` stops new reservations on this gate while old work drains. A handler that never settles can prevent retirement.

A range budget governs **one instance**. Use independent supervision and account for every overlapping process. The [fleet planner](fleet.md) prices the base prefix limits. It does not certify a global interval budget. Keep pressure and placement private and make the app return its normal capacity refusal.

## Bind a physical decision

For a mixed tree, use `writerDecision`, `writerIndex` and `openWriter`. Read the actual parent files. A trusted root plus a complete set of decisions gives an ordered list of leaves and the partition used in later reviews. A well-formed but incomplete history can still be stale.

```ts
import {
  writerIndex, type OwnerBinding, type WriterSplit,
} from "@admetos/sdk/owners";
import type { PrivateOwner } from "@admetos/sdk/app";
import type { RecordAddress } from "@admetos/sdk/geometry";

export function routing(root: OwnerBinding, history: WriterSplit[],
                        services: ReadonlyMap<string, PrivateOwner>) {
  const writers = writerIndex(root, history);
  function ownerFor(point: RecordAddress) {
    const service = services.get(writers.locate(point).ownerId);
    if (!service) throw Error("Owner unavailable");
    return service;
  }
  return { writers, ownerFor };
}
```

Use `ownerFor` on `routeApp` and an independently checked `ownsRecord` on `serveApp` at each writer. The writer must check the selected id against its own trusted binding and open the guarded store. Both hops authenticate and authorize the caller. Never derive a service URL from a key. A home-only lookup cannot select between two intervals in one home.

Follow the [offline SQLite procedure](owners.md) for each `splitRange`. Each side must contain a positive number of distinct records. The operator supplies the exact counts and pivot. An exact pivot must be a real record on the right. The transaction rechecks row placement, schedules, shared-row limits and the distinct counts. A repeat must match both review and cut. Only the retained parent decision can authorize recovery of its named descendants under the operator's own controls.

For independent files, supply the same `cut` to [writer transfer v1](transfer.md). The source verifies both counts and any exact pivot after stopping, then checks them again when retiring. Treat a plan or a partially copied interval as private maintenance state. Only the matching permanent decision and the complete sealed file can open a child.

[Verification](verification.md) compares the algorithms, the full synthetic census and the physical experiment. [Reproduce the interval checks](range-checks.md) from the kit without access to live workspaces.
