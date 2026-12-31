# Rolling out a fleet budget

[Architecture](README.md) · [Geometry](geometry.md) · [Operations](operations.md) · [Evidence](verification.md)

One [admission controller](geometry.md) can limit requests in a single process. A service can exceed a global limit even when every controller is working and both complete deployments fit. Different groups can finish their replacements at different times. Use `@admetos/sdk/fleet` to check the entire interval before changing the service.

**For a handful of users**, begin with one owner and one local gate. A fleet review becomes useful when processes share a hard concurrency budget. It runs at review and startup. Requests continue to use local counters. Nothing here assigns a writer, moves data or grants access.

For the complementary question of how much capacity one **unassigned batch** would need, [review gate demand](demand.md). That study assumes identical surviving gates and completely flexible placement. For two cuts and explicit side restrictions, [check a mixed assignment](gate-pair.md). The budget below must remain safe for every admitted combination during the whole change, including already pinned work.

## Count the positions

Use one private `FleetWindow` v1 per app, rollout domain and independently constrained service. An operator supplies a reference, a complete trusted inventory, expected counts from the supervisor and a fixed budget. Each group describes interchangeable positions. A position is its group name and a zero-based index. Include standby, replacement and draining processes if they may still do work.

| Field | Meaning |
|---|---|
| `budget` | A fixed partition of homes and the maximum concurrent reservations in total, in **any one** workspace and in **any one** cell of this partition. |
| `groups[].copies` | Count of distinct positions, even when each position runs the same code. |
| `before` and `after` | Local limits and local cut on each side. Use `null` for the missing side of an addition or removal. Local and budget cells can differ. |
| `handoff: "exclusive"` | For each position all old work has settled and the old gate is fenced before the new gate opens. |
| `handoff: "overlap"` | Each old gate and its replacement may both be active. If more generations can coexist, include every possible instance. |
| `expected` | Independent old and new counts. Disagreement stops the review. Matching counts cannot detect every missing or invented position. |

An application can use this at public ingress, at private owners or in two separately accounted budgets. Never count the same reserved capacity twice. An HTTP timeout at ingress cannot prove that an owner's remote execution ended. Size and supervise that execution independently. Discovery, webhook processing, asynchronous tasks, memory, CPU, spend and request rate need their own controls.

## See a failure before rollout

In this example, two gates each cover a left half and a right half. One gate divides the left into two local cells and one divides the right. On each side of the rollout a budget half can get at most three reservations. If the second gate switches first, both gates can divide the left and permit four there. The calculation uses every possible timing of the replacements.

```ts
import { geometry } from "@admetos/sdk/geometry";
import {
  reviewFleet, planFleetTransition, openFleetGate, type FleetInput,
} from "@admetos/sdk/fleet";

const halves = geometry({ geometryVersion: 1, depth: 1, revision: 1, splits: [] });
const profile = (side: string, revision: number) => ({
  layout: { ...halves.layout, revision, splits: [side] },
  limits: { total: 3, perWorkspace: 2, perCell: 1 },
});
const release = {
  fleetVersion: 1, appId: "demo", domain: "pilot", reference: "roll-03",
  expected: { before: 2, after: 2 },
  budget: {
    layout: halves.layout,
    limits: { total: 6, perWorkspace: 4, perCell: 3 },
  },
  groups: [
    { name: "east", copies: 1, handoff: "exclusive",
      before: profile("0", 1), after: profile("1", 3) },
    { name: "west", copies: 1, handoff: "exclusive",
      before: profile("1", 1), after: profile("0", 3) },
  ],
} as const satisfies FleetInput;

const review = await reviewFleet(release);
if (review.kind !== "hold" || review.rolling.perCell !== 4 ||
    review.rolling.excessCells !== 2) throw Error("Check the inventory");
```

A report gives separate maxima for `before`, `rolling` and `after`. The first worst prefix is lexical. The root is `""`. An excess count of two means that **either** half can exceed the budget. Those maxima need not occur together. The rolling bound covers both endpoints. A `fits` result depends on the complete inventory and handoff assumptions.

## Stage an exclusive change

The operator can request a proposal with two fresh review references and supply an intermediate revision when needed. For each retained position the SDK takes the lower of each pair of local limits. It keeps all splits shared by the two layouts. Its intermediate cut is the finest one that is coarser than or equal to both. This preserves as much subdivision as the two endpoint cuts have in common.

```ts
const plan = await planFleetTransition(release, {
  first: "roll-03-narrow", second: "roll-03-finish", intermediateRevision: 2,
});
if (plan.kind !== "staged") throw Error("Review " + plan.kind);
if (plan.first.review.rolling.perCell !== 3 ||
    plan.second.review.rolling.perCell !== 3) throw Error("Unexpected peak");
```

Removing a local split cannot increase the number of that gate's cells intersecting a fixed budget cell. A transition from old to intermediate therefore contributes at most the old bound to each budget dimension. Intermediate to new contributes at most the new bound. The first stage removes departing positions. The second adds newcomers. Both windows are rechecked. Either stage can reduce service capacity. Reserve headroom for maintenance and prove that the remaining gates can serve the offered work.

| Result | Action |
|---|---|
| `direct` | Review the original change with normal approval, capacity and recovery checks. |
| `staged` | Review the two windows together. **Confirm every first-stage handoff before any second-stage start.** Keep shared intermediate gates running across the barrier. |
| `hold / endpoint` | A full endpoint already exceeds the budget. Reduce its local reservations or revise a provisioned budget. |
| `hold / overlap` | A simultaneous pair breaks the assumptions of the exclusive procedure. Budget for overlap or establish real fencing first. |
| `hold / no_retained_group` | There is no shared position to carry service through the intermediate state. Review availability separately. |
| `hold / revision_gap` | Supply a free revision strictly between the two versions for every genuinely new intermediate cut. An identical endpoint cut may keep its own description. |
| `hold / description_limit` | At least one proposed stage exceeds the window's explicit split limit. Simplify the descriptions or plan smaller, separately checked waves. |

## Bind the actual process

After authorization, deliver the accepted `windowHash`, app, domain, side and unique position through authenticated supervisor configuration. Keep that assurance independent of the submitted window. A digest does not attest to an operator or prove that another process is gone. Pass a single fixed gate as `admission` to `routeApp`, `serveApp` or the starter's `createService`. Instantiate it once for the process.

```ts
// This local example uses its own hash to exercise the binding with no deployment.
const stage = plan.first;
const gate = await openFleetGate(stage.window, {
  appId: "demo", domain: "pilot", windowHash: stage.review.windowHash,
  group: "east", index: 0, side: "after",
});
const reservation = gate.prepare();
if (!reservation) throw Error("Missing slot");
gate.retire();
if (gate.stats().phase !== "draining") throw Error("Lost pending work");
reservation.release();
if (gate.stats().phase !== "retired" || gate.prepare()) throw Error("Still live");
```

1. **Before opening**, compare the actual inventory, old bindings, active versions and authorized references. The SDK rechecks the full window and refuses a hold, a mismatched binding or an absent position. A profile cannot regroup in place behind the review.
2. **During replacement**, call `retire()` to close new MCP reservations. An in-flight reservation may still authenticate, route and finish. Wait for `stats().phase === "retired"`. Verify the independent writer and external work conditions. Fence the process and prevent a stale configuration from restarting it. Missing heartbeats never prove retirement.
3. **At the barrier**, reconcile the entire supervisor inventory against the first stage's destination and the second stage's source. The same continuing gate occupies the position across those descriptions. Never open a second copy as the next source. If lag or missing evidence prevents confirmation, hold the second stage.
4. **On failure**, keep the last verified budget, fence uncertain processes and calculate the next window from all live and possibly live gates. Rollback is a fresh review with forward revisions. Avoid resetting a controller simply to clear its counts.

## Calculation and limits

A gate can fill all total slots before authentication and up to the smaller of total and workspace limits before routing. For a budget leaf of length `k` and a gate with uniform depth `d`, the number of intersecting local cells starts at `2^max(0,d−k)`. Add one for each explicit split at or below that leaf. Splitting a strict ancestor still leaves just one child touching the budget leaf. The gate's contribution is the smaller of its total limit and that intersection count times its per-cell limit.

For each dimension use the greater endpoint contribution at each exclusive position, or their sum where both can coexist. Multiply by copies and sum across groups. These are bounds for arbitrary arrivals. A particular population may never reach a given bound. The calculation keeps one ordinary value per occupied depth and adjusts only affected prefixes. It visits neither every home nor every process. Input size and work depend on group count, at most 25 depths, explicit splits and the cost of ordering those splits.

A window supports 1–256 named groups and up to one million positions at each endpoint. One gate has positive integer limits up to one billion. The budget accepts positive safe integers. All sums stay below the safe integer ceiling even during full overlap. Each layout has at most 4,096 explicit splits. Together the local descriptions may use at most 65,536. These are review limits, separate from the number of users or records. See [verification](verification.md) for the production assumptions, small exhaustive check and the 4,096-position example.
