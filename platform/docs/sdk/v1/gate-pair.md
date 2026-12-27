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
