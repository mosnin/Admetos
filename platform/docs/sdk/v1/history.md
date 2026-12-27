# Capacity over time

[Architecture](README.md) · [Geometry](geometry.md) · [Fleet budgets](fleet.md)

A split can help during a burst and cost money while a group sits idle. If demand returns quickly, two changes can cost more than keeping the group. Use `reviewLayoutHistory` to compare four strategies using your own estimates. The calculation concerns admission groups. It leaves every record, writer and receipt in place.

## Replay a series

Begin with a trusted initial cut. Supply one minimum required cut for each interval, in order. Choose a common integer unit for the costs of keeping an extra cell for an interval, opening a split and retiring a split. The single root group is present in every strategy and has no incremental charge.

```ts
import { geometry } from "@admetos/sdk/geometry";
import { reviewLayoutHistory } from "@admetos/sdk/layouts";

const scope = { appId: "demo", domain: "production" };
const small = geometry();
const busy = small.split("");
const demands = [busy, small, small, busy, small, small, small, small, small];
const intervalMs = 900_000;
const report = reviewLayoutHistory({
  ...scope, initial: small.layout, prices: { cell: 1, split: 3, merge: 1 },
  start: 0, end: intervalMs * demands.length, intervalMs,
  windows: demands.map((cut, i) => ({
    ...scope, snapshot: "capture-" + i, required: cut.layout,
    start: i * intervalMs, end: (i + 1) * intervalMs,
  })),
});
if (report.delayed.totalCost !== 11 || report.hindsight.totalCost !== 8) {
  throw new Error("Review the supplied evidence and prices");
}
```

| Strategy | Decision in each interval | Example cost |
|---|---|---:|
| `immediate` | Match the current requirement exactly. | 10 |
| `growOnly` | Keep every split seen so far, including the initial ones. | 12 |
| `delayed` | Keep a spare split until paying for another interval would reach the price of merging and opening again. | 11 |
| `hindsight` | Use the entire series to minimize cost under this model. | 8 |

Hindsight keeps the split through the two quiet intervals between peaks. It retires the split immediately after the final peak. The delayed rule keeps it for three more intervals while waiting for a possible return. A calculation with future information is a benchmark. Only the first three strategies can make decisions from past and current requirements alone.

### Prepare the data

- Define an app and rollout domain. Use one trusted snapshot id for each interval. Timestamps are safe integer milliseconds, start inclusive and end exclusive. All intervals must have the same duration and cover the declared range exactly. Include the quiet intervals.
- `required` is the smallest cut you will accept for that interval. Use [a complete workload review](geometry.md) against an independently chosen baseline. Take the proposed layout on `review` or the baseline on `fits`. Stop on `hold`. A missing report, an overloaded home and an idle period are different conditions.
- A workload review only refines its baseline. Starting each review from the last expanded result can make a temporary split appear permanently required. Choose the minimum deployment you are prepared to keep. Document changes to that baseline, the metrics and their capacities.
- The replay checks scope, chronology, distinct snapshot references, layout structure and integer bounds. The host must authenticate the source and verify that the required cuts, quantities, prices and time range describe the intended workload. A label or a revision cannot certify those facts.
- Use 1–4,096 intervals with up to 1,048,576 explicit split entries across the inputs including the initial layout. Each layout retains the v1 limit of 4,096 exceptions. Costs must be positive safe integers. Overflow of a reported cost stops the calculation.

## Review a possible change

First check for intervals that exceed the layout format. The report keeps mathematical costs separate from the cost of adding extra groups for representation. The last shape is the smallest encodable refinement of the final cut. A `refined` result reports its additional cells explicitly. Reprice it before considering a rollout. Do not install the replay's source revisions.

```ts
import type { Geometry } from "@admetos/sdk/geometry";

export function candidate(live: Geometry) {
  const { final, unencodableIntervals } = report.delayed;
  if (unencodableIntervals || final.kind !== "exact") return;
  if (live.layout.revision === Number.MAX_SAFE_INTEGER) return;
  return geometry({
    geometryVersion: 1, revision: live.layout.revision + 1, ...final.shape,
  });
}
```

This example constructs a candidate only. A final shape based on an observed period can already be obsolete. Check the latest requirements and head revision, omit a redundant change, price the actual transition, test the [fleet budget](fleet.md) and obtain operator approval. Use the existing [journal and live admission procedure](geometry.md). Include time for draining, confirmation, failure and rollback. Physical ownership has [separate migration rules](owners.md).

## What the model captures

Write `r` for the price of one additional cell for one interval, `a` for a split and `b` for a merge. Each internal binary prefix contributes one extra cell. Each required cut fixes a set of internal prefixes. A feasible strategy must include them. At each interval the cost is

```text
r × open internal prefixes
+ a × prefixes newly opened
+ b × prefixes retired
```

The initial cut is already open. There is no fee for holding it before the start and no requirement to dismantle it after the end. Each requirement is known at the start of its interval in this replay. Operationally, observations usually arrive later. Validate forecast error, reaction time and service limits separately. The model has no physical data movement, installation charge per deployment wave, switching delay, cap on simultaneous changes or cost difference between prefixes.

### Why hindsight gives the minimum

For one internal prefix required on both sides of a quiet gap of length `g`, keep it for `g × r` or retire and restore it for `b + a`. Any partial hold with the same two changes adds cost. Before its first use an initially absent prefix opens only when required. After its last use the comparison changes to `g × r` against `b` because there is no future opening charge. An initially present prefix counts as a requirement just before the first interval. The implementation retires on a tie.

These individual choices produce valid cuts. Whenever a child prefix is required, every ancestor is also required. An ancestor's quiet gap covering a retained child is no longer than the child's gap. If the ancestor has a future use, its break-even price includes reopening. Thus an ancestor stays open whenever a child does. The sum of the individual minima is achievable for the complete tree before format and operating constraints.

### What delaying a merge guarantees

The delayed rule keeps the union of the latest `ceil((a + b) / r)` requirements, counting the initial cut if still in range. It never pays a full round trip in spare rent before retiring. A short gap costs the minimum. For an interior gap long enough to trigger a retirement, rent plus the two changes costs at most twice the minimum.

For the final gap the rule may still be waiting for demand that never returns. It costs at most twice the tail minimum plus one opening price. An initially absent prefix that ever becomes active already required an opening, which pays for this difference in the doubled comparison. Initially open prefixes need a separate allowance. Over the full history,

```text
delayed cost ≤ 2 × hindsight cost + a × (initial cells − 1)
```

For a root start the final term vanishes. For an inherited split with four idle intervals and prices `r = 1`, `a = 3` and `b = 1`, delaying costs four while retiring at once costs one. The extra term matters. A price tie supplies no positive savings and no authority to make an operational change.

### How the replay stays small

A uniform depth includes a complete series of internal levels. At each level, count prefixes with the same mandatory dates together. Between two full-level dates, track only exceptional prefixes with their own requirements. Each gap contributes at most one removal and one subsequent addition per strategy. Accumulate those counts by level and interval, with no scan of possible home ids.

With `N` intervals and `E` explicit input prefixes, the accounting takes work proportional to `24 × N + E` at fixed key length, plus sorting up to 4,096 final exceptions per strategy. To encode a final cut at uniform depth `d`, every required split at depth `d` or deeper must be explicit. Increasing `d` can only add mandatory internal nodes. Fold all complete levels and choose the first depth satisfying the exception budget. This minimizes extra cells at that instant. It does not optimize the cost of a whole schedule under a format constraint.

## Compare the measured inputs

The table uses the [archived population counts](evidence/workload-ranges.json) for one billion synthetic profiles. Each day contains 96 intervals of 15 minutes. The prices are illustrative units of 1 for holding, 5 for opening and 3 for retiring. A busy interval uses the original profile and activity ceilings. A quiet interval gives all profiles equal weight. The rotating case shifts the popular counts by 257 groups each interval. The expansion case uses one required group before and after 64 peak intervals. These changes are simulated.

| Day | Immediate | Keep all | Delayed | Hindsight |
|---|---:|---:|---:|---:|
| Steady peak | 636,025 | 636,025 | 636,025 | 636,025 |
| Alternating | 921,347 | 636,025 | 636,025 | 636,025 |
| Rotating | 1,070,543 | 801,810 | 812,539 | 796,062 |
| One short peak | 556,721 | 633,439 | 562,755 | 556,721 |
| Eight quiet intervals between peaks | 634,301 | 636,025 | 696,365 | 634,301 |
| Expansion and return | 468,000 | 604,500 | 513,500 | 468,000 |

Alternating demand needed 84,295 changes under immediate tracking and 2,405 with delayed retirement. Eight quiet intervals were just long enough for the delayed rule to retire a split before another peak. For that history it performed worse than keeping every split.

Run `node checks/sdk-history.mjs field-notes` from an installed kit to repeat the comparisons, including complete enumeration on small cuts. See the [verification record](verification.md) for the independent counts and scope.
