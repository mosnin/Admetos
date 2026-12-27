# Place work during a rollout

[Gate demand](demand.md) · [Fleet safety](fleet.md) · [Admission](geometry.md) · [Operations](operations.md)

**How much work can stay on the current version while a new layout comes online?** Use `planGatePair` for a private offline calculation. Give each side its own cut, limits, number of interchangeable admission gates and known losses. The result either gives the exact range of possible left totals or explains why no assignment works.

Count a single, simultaneous observation. A person and an agent each consume the slots their requests actually need. Their workspace, identity, approvals, record key and durable writer stay unchanged. Two versions must already be compatible with those requirements. This calculation covers concurrency at one service boundary.

## Three requests, four slots, no room

The left gate has divided the first half of the homes into two quarters. The right gate has divided the *other* half. Each gate allows two requests in total, one from any workspace and one in any of its own cells. Three requests touch the first two quarters.

| Row | Workspace | Quarter | Eligible gate |
|---|---|---|---|
| 0 | A | 00 | Either |
| 1 | A | 01 | Already running on the left |
| 2 | B | 01 | Either |

Row 1 consumes the left allowance for A and for cell `01`. Row 0 needs the right gate because of A. Row 2 needs the right gate because of `01`. Both now need right cell `0`, which has one slot. Counting the workspaces and cells in separate plans can miss this conflict.

```ts
import { geometry } from "@admetos/sdk/geometry";
import {
  planGatePair, verifyGateConflict, type GatePairInput, type GatePairRow,
} from "@admetos/sdk/fleet";

const halves = geometry().split("");
const limits = { total: 2, perWorkspace: 1, perCell: 1 };
const review = {
  left:  { layout: halves.split("0").layout, limits, copies: 1 },
  right: { layout: halves.split("1").layout, limits, copies: 1 },
  expected: { rows: 3, total: 3, identified: 3, placed: 3,
              leftOnly: 1, rightOnly: 0, running: 1 },
} satisfies GatePairInput;
const rows = [
  { count: 1, orgId: "org_example1", home: 0 },
  { count: 1, orgId: "org_example1", home: 2 ** 22,
    only: "left", running: true },
  { count: 1, orgId: "org_example2", home: 2 ** 22 },
] satisfies GatePairRow[];

const before = planGatePair(review, rows);
if (before.kind !== "shortfall" ||
    !verifyGateConflict(review, rows, before.conflict)) {
  throw Error("Expected a verifiable shortfall");
}
```

The example uses quarter starts for clarity. Get real homes with `homeOf(orgId, urn)` using verified identities and full keys. No row grants permission to deliver a request.

## Add a gate on the right

The left gate still has the same running work. The two unstarted requests can now use different gates on the right.

```ts
const after = planGatePair({
  ...review, right: { ...review.right, copies: 2 },
}, rows);
if (after.kind !== "fits" || after.minLeft !== 1 || after.maxLeft !== 1) {
  throw Error("Expected just the existing request on the left");
}
const proposal = after.at(1);
for (const gate of proposal.right.assignments()) {
  if (gate.total !== 1 || gate.rows.some(item => item.row === 1)) {
    throw Error("Unexpected reassignment");
  }
}
if (proposal.left.gate(0).rows[0]?.row !== 1) {
  throw Error("Lost the existing request");
}
```

`at(n)` constructs one assignment for any integer from `minLeft` through `maxLeft` inclusive. It includes running work in `n` and in all returned rows. **Never send a running row again.** `gate(i)` inspects a zero-based survivor position, even if empty. `assignments()` yields nonempty positions in order. Each entry gives the original row index and the number of units. A row may be divided. A unit cannot be divided. Repeated calls calculate from the captured counts. Keep a private copy of the original row order.

## Describe only work you can place

Follow the [stage counts](demand.md). Unidentified work still occupies total capacity. A known workspace also consumes its own limit. Only a mapped record consumes a cell slot. A later identification or mapping can fail. Use independent counts rather than deriving the controls from the observation under review.

| Restriction | Meaning |
|---|---|
| No `only` | Unstarted units can go anywhere in the two pools. |
| `only: "left"` or `"right"` | Unstarted units can use any survivor on the named side. |
| `running: true` with `only` | These units already occupy the sole surviving gate on that side. |

`expected.rows` counts input rows. All other controls count units. `leftOnly` and `rightOnly` each include running work on that side. `running` counts all holds. Omit `running` for unstarted work. Do not attach individual running reservations to a pool with multiple survivors. The planner would need the original gate for each one. Wait for a drain, isolate the two processes involved, or hold the rollout.

Each pool supplies 1 to 1,000,000 copies before subtracting `unavailable`. A side can have no survivors. Each local limit is a positive integer up to one billion. Use an array with at most 65,536 rows and at most 10¹⁵ units in total. Supply ordinary data objects. Bad observations throw. A mathematical shortfall is a result. A valid, complete observation remains the operator's responsibility.

## Read the reason for a refusal

Write `x₀`, `x₁` and `x₂` for the number of units assigned left from each input row. Each list in the returned `conflict` adds bounds on the same expression, here `x₀ + 2x₁ + x₂`.

| List | First term | Second term | Sum |
|---|---|---|---|
| Lower | Running row 1 requires `x₁ ≥ 1` | Right cell `0` requires `x₀ + x₁ + x₂ ≥ 2` | At least 3 |
| Upper | Workspace A allows `x₀ + x₁ ≤ 1` | Left cell `01` allows `x₁ + x₂ ≤ 1` | At most 2 |

A term names a row, a workspace, a cell on one cut, or the total. A group uses its first row as the reference. A leaf shared by both sides is named on the left. `verifyGateConflict` recomputes the bounds and compares row multiplicities without solving another flow problem. Invalid evidence returns `false`. Keep the observation and proof together. Row numbers and counts can reveal activity. The gap is a contradiction in that expression. Multiple terms can count the same row, so a gap need not be the minimum number of requests to remove.

## Why every total in the interval works

For an input row with `n` units, choose an integer left count `x`. Its right count is `n − x`. A side restriction fixes `x` to zero or `n`. For any group of `N` units with aggregate quotas `L` and `R` on the respective sides, the sum of the chosen left counts must be at least `max(0, N − R)` and at most `min(N, L)`. A leaf present on only one side contributes only that side's quota. A known workspace and the overall total always use both.

Represent each row with a directed edge. The complete path for a fully classified unit is

```text
source → workspace → finer leaf → coarser leaf → sink
                   ↑ row edge
sink → source closes the flow at the total assigned left
```

Both leaves are prefixes of the same home. The shorter one contains the longer one, and a finer leaf has just one coarser parent in this construction. This remains true when a different side goes deeper in another region. Collapse equal leaves into one. Bypass cells for a workspace-only row and both group kinds for an unidentified row. Conservation now forces the group edges to carry exactly the left counts of their rows. Every valid assignment yields such a circulation and the row edges of any integral circulation recover the assignment.

A single crossed bound immediately proves a conflict. Otherwise subtract the lower bounds and solve for the resulting vertex imbalances with an auxiliary source and sink. Integer augmentations suffice. If the required amount cannot be sent, the reachable side of the final residual cut has more lower capacity entering than upper capacity leaving. Every row traverses a closed path, so it crosses into this set as often as it leaves. This yields the two lists above.

Starting from a feasible circulation, hold the closing edge out of the search. A residual path from the original sink to the source replaces one or more units of closing flow. Stop at the lower bound or when no such path remains. Run the opposite search to increase the total. Any other feasible assignment would give a flow difference along these paths and cycles. Exhausting the paths therefore gives both endpoints. Integer increments can stop at any intermediate value. `at(n)` solves with that closing edge fixed and then uses the [integer rounding construction](demand.md) separately on each side.

The mixed network uses one edge per row, workspace, occupied leaf and total. Each unit contributes to at most five bounds. Even sums of bounds fit exactly within JavaScript's safe integers. A count of 10¹⁵ need not become a list of units. The iterative maximum flow can cost up to `O(V²E)` for `V` vertices and `E` edges. Checking a conflict uses linear work in the observation and proof after preparing the two cuts, assuming constant-time map access and bounded identifiers. Constructing the full gate list adds the divisions inside each pool and the cost of every output entry. Keep this off the request path.

## Plan for one gate loss

The [recorded rehearsal](verification.md) uses one workspace and one synthetic unit per profile from the billion-profile census. Left has 500 copies with 240 slots per 12-bit prefix. Right has 520 copies with 121 slots per 13-bit prefix. Each copy permits a million overall and a million for the workspace. All work is unsent and eligible on either side.

| Copies before loss | Left totals feasible both intact and after either single loss | Same row counts on each side after either loss |
|---|---:|---|
| 500 + 520 | None | No |
| 501 + 520 | 485,550,592 to 491,520,000 | No |
| 500 + 521 | 484,559,360 to 490,536,960 | No |
| 501 + 521 | Includes 484,559,360 to 491,520,000 | Yes, use 500 + 520 for the plan |

The two largest prefixes explain the difference. A common total permits the planner to change *which* requests go left. To hold every row's split fixed across the two loss cases, meet each side's strictest surviving limits simultaneously. Each constraint concerns just one side. For unstarted requests on interchangeable gates this is equivalent to a separate review with one fewer copy on **both** sides. This argument assumes the row inventory and eligibility stay the same. It allows different physical assignments within a side.

At a common left total of 488,039,680 the ordinary independent proposals differed by over 1.8 million units between loss cases. In this particular census the minimum is **850** with a left spare and **842** with a right spare. The two affected prefixes need 425 or 421 additional left slots after a right loss compared with the left-loss case. Exactly as many units must change the other way to keep the total fixed. Filling the same slack elsewhere first attains this bound. The rehearsal fixes the proposed row counts using `only` and checks every surviving gate. This special construction relies on the single workspace and paired leaves. `at(n)` makes no promise about movement.

Use [fleet safety](fleet.md) separately to check all combinations over time, including overlapping processes. Continue to enforce each live controller, check current authorization and respect the actual record owner. A feasible snapshot cannot grant capacity, cancel a running call or predict the next request.
