# 0157 Plan the fewest requests and product listings for one read list

Branch decision, 28 December 2026. Extends [conditional reads](0156-mcp-conditional-reads.md). See the [operator guide](../specs/mcp-permissions.md#check-a-read-list-after-setup), [host contract](../../packages/sdk/README.md#inspect-a-complete-read-list), [implementation](../../packages/contracts/src/mcp-read-plan.ts) and [checks](../testing/mcp-evidence.md#read-plan-verification).

A host can check six names at a time. An approved list can have 64 names across 12 apps. For example, three Collab reads followed by six Drive reads fit two checks. Cutting after name six asks Drive to list twice. Giving Collab and Drive separate checks uses the same two gateway requests with one fewer product listing.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D458 | Minimize host requests first, then the sum of distinct apps in each request. | Each request needs a current directory. On a cold cache each fully available product in a group needs a signed listing. Elapsed time also depends on the slowest service, locality and contention. |
| D459 | Reuse the conditional check protocol. Limit a plan to one reviewed workspace and connection. | Existing tooling, per-request budgets, denials and permission controls still apply. No new multi-app authorization primitive is needed. |
| D460 | Validate all canonical names and enforce the list limits before any I/O. Use the existing list grammar for file-based review. | No valid prefix of a malformed list can be inspected. Bare names alone cannot establish scope, caller, eligibility or user intent. |
| D461 | Form the largest possible number of disjoint components compatible with the minimum request count. | A bipartite graph gives an exact bound. Within each component, sequential filling attains it. Partial groups before the last group are useful. |
| D462 | Use a direct construction for width six. Pin this dependency in the type checker. | After sorting, grouping is linear. No exponential search, result cache, random seed or external solver is needed. A width change requires a new construction or a general solver. |
| D463 | Sort app IDs and canonical names by code units. Break ties deterministically. Reuse immutable input names. | The same selection yields the same groups across locales and entry orders. Only inspection order can change. |
| D464 | A trusted SDK host compares the independently supplied caller kind and every live scope set. OAuth accepts only person lists. | A saved file cannot switch authentication mode or choose a connection. An advertised principal is a description of eligibility. Identity and authority still come from the configured connection. |
| D465 | Inspect one group at a time under the caller’s deadline. Stop on missing evidence or drift. | Up to eleven requests can take longer than concurrent discovery. This bounds pressure on the directory and prevents disclosing subsequent names after an observed failure. |
| D466 | Release comparison values only when every group succeeds. Reject repeats across groups and any downgrade. | Applications cannot accidentally take an incomplete SDK review as a complete preparation. Independent calls still require their own approval and fresh comparison. |
| D467 | Offer only inspection arguments in the offline planner. Keep operator input, selected role and actual data separate. | A user can inspect one group at a time from a trusted client. The planner never needs access to a live credential. |
| D468 | Test request contents, listing counts and optimality separately from timing. Cover the actual catalog with exact integer multiplicities. | Changing product mix or user behavior changes expected savings. The calculation is reproducible without observing anyone's usage. |

## Objective and proof

Let `N` be the number of distinct selected names, `P` the number of nonempty products, and `w = 6` the check width. Each name must occur exactly once. A product can send multiple names in one listing. The model treats all names as available and assumes no useful cached or overlapping result. Its second cost is still an exact count of app appearances in a plan when cache hits or denials reduce actual listings.

1. The minimum request count is `B = ceil(N / w)`. Capacity proves the lower bound and copying arbitrary runs of at most six proves attainability.
2. Make a graph with one vertex per product, one per request and one edge for each product present in that request. A connected component on `v` vertices needs at least `v − 1` edges. With `k` components any plan needs at least `P + B − k` edges.
3. In a minimum-request plan each component containing `s` names uses exactly `ceil(s / w)` requests. Each component needs at least that many and the sum of these ceilings is at least `B`. Any excess would contradict minimality.
4. Conversely take any partition of the products whose independently rounded request counts sum to `B`. Within each part put the names of each app together and cut at every sixth name. The first appearance of every app costs one edge. Only a cut inside an app adds another edge. A part using `b` requests has at most `b − 1` such cuts. For `k` parts the plan costs at most `P + B − k`.
5. Hence maximizing the number of feasible parts gives the exact second optimum. No plan can beat `P + B − max(k)` and the construction attains it. The graph alone gives an upper bound of `P + B − 1` for the optimal appearance count. The construction below gives a sharper capacity bound.

### Constructing the maximum number of parts

Use each app's size modulo six. Add `6B − N` separate virtual ones, enough to fill all unused slots. There are at most five. A feasible partition can distribute the virtual ones to fill each part exactly. Conversely every partition with all sums divisible by six gives a feasible partition when the virtual ones are removed. No part can contain only virtual ones and no part loses a full request. The virtual slots exist only in the proof and the local calculation.

A zero residue is its own part. A complementary pair can always be taken together. If an optimal partition puts them in separate parts, take out the pair and merge both remainders. The merged part still sums to zero modulo six and the part count does not decrease. If both are in one larger part, separating them would improve it. Remove complementary pairs until none remain, including pairs of threes.

Negating all residues preserves divisibility. If any fives remain, negate to turn them into ones. The remainder consists of ones, either twos or fours, and at most one three. Write `S` for the sum of these oriented residues and `L` for their count. Every part needs at least three items and sum at least six. The two upper bounds on the remaining number of parts are `floor(L / 3)` and `S / 6`.

- **Ones and twos.** If there is a three the number of ones is odd. Use a one and a two with it if possible, otherwise three ones. Pair the remaining ones into twos. The resulting number of twos is divisible by three. Every part sums to six, attaining the sum bound.
- **Ones and fours without a three.** Ones occur in pairs. Use one four with two ones while possible. The remainder is all fours or all ones. In the first case triples of fours finish and every part uses three items. In the second, groups of six ones finish and every part sums to six. This attains the smaller bound.
- **Ones, fours and a three.** The one count is odd. If at least three are available, take three ones with the three. This consumes sum six and four items. Since `L` is one modulo three, each upper bound decreases by exactly one. Finish as above. If there is just one one, the number of fours is two modulo three. Take the three, the one and two fours together. Group the remaining fours in triples. This attains the count bound.

## A tight budget from the two counts

Every part constructed above uses at most six items including virtual ones. Thus `k ≥ ceil((P + 6B − N) / 6)`. Substitution in the edge count gives

```text
optimal appearances ≤ P + B − ceil((P + 6B − N) / 6)
                    = P + floor((N − P) / 6)
```

This bound is sharp for **every** valid pair of counts. Give one app `N − P + 1` names and each other app one name. Any plan must list that first app at least `ceil((N − P + 1) / 6)` times and list all the others. Their sum equals the bound. At 64 reads across 12 apps, one app with 53 reads and eleven singletons attains 20 listings in 11 requests. Each term is monotone in the allowed counts, so these are also the global worst cases for the optimizer. The [signed maximum case](../testing/mcp-evidence.md#maximum-signed-plan) exercises this distribution from key issuance through execution and revocation. The host can reserve a discovery budget before learning the actual identities with `mcpReadPlanBudget(N, P)`. Exact pair counts still require the distribution.

This bound covers logical metadata work in one plan. It excludes cross-request retries, transport round trips inside a listing, authentication, the separate cost of checking excluded names and actual business reads with fresh comparison.

## Complexity and limits

The full construction takes linear work after sorting, with linear space. Sorting up to `P` apps, their items and the resulting parts adds at most `O(N log N)` comparisons on bounded strings. The proof does not imply optimal latency, byte count, authorization, live availability or ordering for a sequence of actual actions. In particular 11 names from three apps need three appearances for sizes `1, 5, 5` but four for `3, 4, 4`. Totals alone lose decision-relevant information.
