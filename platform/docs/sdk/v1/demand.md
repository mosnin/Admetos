# Size a batch of requests

[Architecture](README.md) · [Geometry](geometry.md) · [Fleet safety](fleet.md) · [Measurements](metrics.md)

**How many identical admission gates could hold this work at one instant?** Count total reservations, the busiest workspace and the busiest cell. Take the largest of their three copy requirements. This gives the exact minimum for a fresh assignment when every request can use any surviving gate.

Use this for a rehearsal on a trusted, closed observation. A gate could sit at a stateless router in front of a product. A placement here consumes concurrency slots. The product's actual record owner stays fixed.

When a rollout mixes prefix layouts or some units must stay on one side, use [two admission pools](gate-pair.md) to review the attainable assignments and any conflict.

Concurrency and rate answer different questions. A short request releases its gate when it finishes. Its share of a rate allowance refills over time. A workspace can have many free gates while waiting for a shared allowance. Check the [same principal and workspace together](protocol.md) before distributing admitted work. Use [charge observations](meter.md) to compare how concentration affects the earliest start time.

## Six requests on two gates

Each gate can accept three requests in total, two from any workspace and two in any cell. A0 means workspace A, cell 0. The batch arrives in pairs of A0, A1 and B0.

| Assignment | First gate | Second gate | Left over |
|---|---|---|---|
| First gate with space, in arrival order | A0, A0 | A1, A1, B0 | B0 |
| Fresh assignment | A0, A1, B0 | A0, A1, B0 | None |

In the first row, the remaining slot on the first gate cannot accept any more work for cell 0. A new assignment can share the work evenly. Never release a live reservation to implement the second row. Existing work can be pinned until it finishes.

## Review the count

The TypeScript examples compile together in the [installed notebook](quickstart.md). The two example homes are the first in each half of the address space. For real calls derive the home from `homeOf(orgId, urn)` after validating the full workspace and record.

```ts
import { geometry, homeOf } from "@admetos/sdk/geometry";
import {
  reviewGateDemand, planGateBatch, type GateDemandInput, type GateDemandRow,
} from "@admetos/sdk/fleet";

const cut = geometry().split("");
const supply = {
  layout: cut.layout,
  limits: { total: 3, perWorkspace: 2, perCell: 2 },
  copies: 3,
  unavailable: 1,
  expected: { rows: 3, total: 6, identified: 6, placed: 6 },
} satisfies GateDemandInput;
const demand = [
  { orgId: "org_example1", home: 0, count: 2 },
  { orgId: "org_example1", home: 1 << 23, count: 2 },
  { orgId: "org_example2", home: 0, count: 2 },
] satisfies GateDemandRow[];

const review = reviewGateDemand(supply, demand);
if (review.minimum !== 2 || review.available !== 2 ||
    review.peak.perWorkspace !== 4 || review.peak.perCell !== 4) {
  throw Error("Check the observation");
}
```

`peak` reports the combined load, the maximum from one workspace and the maximum for one cell. `required` gives each ceiling division by its local limit. `minimum` is their maximum. `available` equals copies minus those unavailable **before** placing the work. With one more loss, this example returns `shortfall`.

Use one cut, one service role and one observer instant. Include all simultaneous work, even requests that are still running after their HTTP reply ended. A row represents a positive number of interchangeable, independent slots at their **current** stage.

| Stage | Row fields | Count in |
|---|---|---|
| Awaiting verified identity | `count` | `total` |
| Verified workspace, no record yet | `count`, `orgId` | `total` and `identified` |
| Mapped to a record | `count`, `orgId`, `home` | `total`, `identified` and `placed` |

Pass independent control totals. `expected.rows` counts the compressed input rows. The other totals count units at least as far as that stage. A mismatch or invalid input throws. Matching control totals cannot prove completeness, source identity or clock alignment. Do not infer outstanding demand from a cumulative call counter, combine isolated maxima as a single batch or assume already refused attempts occupied slots. An observed gate alone only knows the reservations it accepted.

## Inspect a feasible distribution

```ts
const plan = planGateBatch(supply, demand);
if (plan.kind === "shortfall") throw Error("Review capacity");
for (const assignment of plan.assignments()) {
  if (assignment.total !== 3 ||
      !assignment.rows.every(item => item.count === 1)) {
    throw Error("Unexpected share");
  }
}
const first = plan.gate(0);
if (first.rows.length !== 3) throw Error("Expected one of each pair");
```

The batch constructor accepts at most 65,536 rows in any order. It retains anonymous numerical labels and counts. Each allocation identifies an input row by its zero-based index and gives a positive integer count. Keep that input in the same order for interpretation. `assignments()` emits only nonempty gates by ascending index. `gate(i)` can inspect any one available gate, even an empty one. The example divides work across **all** surviving copies. Use the minimum as the copy count in a fresh review to inspect a smallest distribution.

Multiplicities can be large. A row of ten units can use several processes. One unit cannot be divided. Keep this private. Even position numbers and counts can be sensitive. The calculation provides no credential, address for a live instance or restart instructions.

## Stream a large observation

For counts alone, feed `reviewGateDemand` an iterable. Put unknown workspaces first. Order all other rows by their exact workspace id using JavaScript string comparison. Within a workspace any order works. A source sorted by a different database collation must produce the required order before review.

```ts
function* observations(): Iterable<GateDemandRow> {
  yield { count: 1 };
  for (const orgId of ["org_example1", "org_example2"]) {
    yield { orgId, count: 1 };
    yield { orgId, home: homeOf(orgId, "urn:admetos:demo:job:1"), count: 3 };
  }
}
const mixed = reviewGateDemand({
  ...supply, copies: 1, unavailable: 0,
  expected: { rows: 5, total: 9, identified: 8, placed: 6 },
}, observations());
if (mixed.kind !== "shortfall" || mixed.peak.total !== 9) {
  throw Error("Missing work");
}
```

The scan retains one current workspace and pages of 256 counters for the cells it visits. Prefix length distinguishes a parent code from its descendants. A 12-bit uniform layout touches at most 16 pages, 32 KiB of counters, plus the runtime, geometry and map overhead. The maximum uniform depth of 24 can use 128 MiB of counters if every cell is visited. Work per row is bounded by the workspace length and the 24 placement bits. It never allocates a table of all workspaces, gates or units.

The [one-billion-row replay](verification.md) illustrates a shortfall that a total counter would miss. Each synthetic workspace occupies one slot. The 1,000 surviving copies have exactly one billion total slots, yet the busiest of 4,096 cells has 246,192 simultaneous requests. With a cap of 244 per copy it needs **1,009** copies. Use the actual per-cell and per-workspace peaks, including when planning the first process split.

Inputs admit 1 to 1,000,000 copies, zero through that many unavailable, positive local limits through one billion and at most 10¹⁵ simultaneous units. Zero work needs zero copies. A nonempty batch with no survivors returns `shortfall`. A calculated minimum can exceed the supported inventory. Revise the architecture in that case.

## Why the minimum is attainable

For each dimension, fewer copies than its ceiling division cannot hold its load. To show that the largest bound suffices, view a row as an edge from a workspace to a cell. Its integer count is the amount to distribute. A missing label uses an extra unconstrained vertex on that side. Every row still consumes a total slot for each unit.

1. Add an input vertex with one edge to each workspace carrying its total. From every cell send its total to an output vertex. Close the diagram with one edge carrying all units from output back to input. The incoming and outgoing amounts match at every vertex.
2. Divide `k` copies into groups of `p` and `k − p`, using a nearly equal split. Giving the first group `p/k` of each edge preserves balance but may create fractions. Allow each edge only its floor or ceiling for that group.
3. Subtract those floors. Each remaining optional edge can take zero or one. Connect excess vertices to a temporary source and deficit vertices to a temporary sink. The fractional solution shows that a flow can repair every imbalance. Integer augmentations suffice because every remaining capacity is integral. The solver uses a level graph and an explicit path stack.
4. Keep the resulting integers on the first group and the remainder on the second. Repeat until each group contains one gate. If an edge of size `n` fits between `k × low` and `k × high` for integer bounds, the rounded share lies between `p × low` and `p × high`. The complement preserves the corresponding bounds too. Applying this at every split keeps every row, workspace, cell and combined load within one unit of its ideal per-copy share.

A gate at the calculated minimum therefore respects all three limits. The construction works for odd numbers of copies. It multiplies a quotient and a bounded remainder separately to preserve integer exactness. Looking up one copy needs at most 20 successive division problems for the supported fleet. Each problem uses space proportional to the remaining rows and labels. The full iterator can emit many row shares. Run construction offline with a time and memory budget.

## Where this answer ends

- **Online placement.** If A0 is pinned to gate 1 and B1 to gate 2, and each gate permits just one per workspace and cell, A1 has no legal position. All three fit from scratch. A later identity or cell can similarly require a charge that was free at the earlier stage. Hold each current reservation through release.
- **Unequal or constrained work.** Affinity, unequal costs, cells with their own limits, distinct gate configurations and restrictions on the permitted destinations require separate models. An ordered writer cannot be duplicated to meet a concurrency bound.
- **Safety and availability.** [Review the fleet](fleet.md) separately for overlapping releases and global ceilings. Confirm which processes are active with the supervisor. Do not discard live work from accounting just because its process is unreachable. A local admission controller retains final responsibility for its actual slots.
- **Service quality.** The [installed comparisons](verification.md) check integer assignments, including a 150,000-unit example. Set actual caps from measurements of service time, skew, storage, authentication, policy and fan-out. A feasible assignment is no promise of latency, throughput or regional failover.
