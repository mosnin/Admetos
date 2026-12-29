# 0178 Compare requests, listings, mixing and waves together

Branch decision, 29 December 2026. The [combined planner](../../packages/contracts/src/mcp-read-run.ts) uses [fixed-count assignments](../../packages/contracts/src/mcp-read-packing.ts), [wave scheduling](0176-mcp-waves.md) and the existing [three-count planner](0165-mcp-group-plans.md). See [host examples](../../packages/sdk/README.md#compare-schedules) and [verification](../testing/mcp-evidence.md#combined-read-planning).

Twelve reads in one app can run as four triples. With up to two groups but only four reads at once, each triple needs a wave to itself. Six pairs use three waves. A host paying mainly for requests may still prefer four triples.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D735 | Keep the three-count API intact. Add a separate comparison with wave limits. | Adding a dimension to the objective can make a previously omitted plan useful. Existing consumers keep their published results. |
| D736 | Minimize requests, fresh product listings, mixed requests and waves jointly. | A trade-off can matter even at the same request count. Never collapse listings and mixing into one score chosen by the library. |
| D737 | At a fixed request count and total reads, use one minimal wave count under both concurrency ceilings. | All assignments have the same numbers of pairs and triples. This requires unrestricted reordering of all selected reads. |
| D738 | Break scheduling ties with lowest peak reads then peak requests. | These are secondary values. To insist on a lower peak, specify a cap and recompute. |
| D739 | Enumerate possible counts of pure triples. Calculate the maximum remaining pair supply by parity. | The calculation avoids a dependency on an optimizer or a search over partitions of actual names. |
| D740 | Construct a witness for each efficient fixed-count option. | A lower bound alone gives no usable plan. Each witness must meet both cost bounds and cover every name exactly once. |
| D741 | Preserve previously published group membership and order whenever a cost point matches. | Deterministic review is worth the additional comparison to the existing planner. |
| D742 | Use a zero mixing limit and serial requests by default in the new planning and execution APIs. | Mixed-product disclosure and concurrency each require explicit host choices. An empty result can be the correct answer. |
| D743 | Permit independent caps on total reads, requests, listings, mixed requests and waves alongside the two simultaneous ceilings. | Every upper bound is hard. Invalid input raises an error. A well-formed but impossible set of caps produces no choices. |
| D744 | Order choices by requests, listings and mixing. Allow an explicit preference for fewer waves in a preview. | A preference for lower depth can mean greater total work. Review actual arguments and counts before deciding to run. |
| D745 | Allow a host to select a published point by combining exact request count and listing and mixing caps. | Two plans can have the same number of requests and waves while making opposite trades on the other axes. |
| D746 | Show actual wave order and both peaks in the offline read builder. | It uses public tool names only and sends nothing. A concurrency estimate gives no guarantee of eligibility, latency or a consistent snapshot. |
| D747 | Reset the estimate to serial and separate apps on selection changes. Preserve explicit caps while comparing concurrency. | A previously accepted data combination must never become implicit approval for different records. |
| D748 | Check every fixed-count assignment against a first-request solver and isolate scheduling by the resulting exact cost table. | The release check can take minutes. The smaller suite runs routinely. Both test actual membership as well as costs. |

## Scope and order

The selection contains `N` distinct, independent, small read requests from `P` products, under [the same conditions as the group planner](0165-mcp-group-plans.md#what-is-optimal). Each read appears once. Each group has width two or three. A wave starts groups concurrently within both caps. All members of a wave settle before the next starts. Costs assume all reads are eligible and the entire plan is started.

For fixed caps, write a point as `(g,L,M,D)`, the four counts in decision D736. A point dominates another if it is no greater in every coordinate and strictly smaller in at least one. The API returns one witness for every point that is not dominated. Filtering by upper bounds on these counts cannot reveal another efficient alternative, because the dominator would also meet the bounds. Concurrency caps are different. They influence the minimum achievable `D` and must be taken into account before pruning across request counts.

## Fixed request count

Let `ceil(N/3) ≤ g ≤ floor(N/2)`. Then `t = N − 2g` triples and `p = 3g − N` pairs are necessary. At this fixed shape the number of waves is independent of the grouping. Let `x` be the number of pure triples, each consisting of names from one product. For app sizes `nᵢ` write `fᵢ = floor(nᵢ/3)`. Consider every `x` from zero to `min(t, Σfᵢ)`.

Discard those pure triples temporarily. Among the remaining groups, a pair of names from one app can save one listing, whether in a pure pair or a triple mixing two apps. Each group has room for at most one such pair. Call these pairs **doubles**. After taking `xᵢ` pure triples from app `i`, its capacity for doubles is `floor((nᵢ − 3xᵢ)/2)`. Maximizing the sum of these capacities is equivalent to minimizing how many odd residuals remain.

For a singleton app the residual is always odd. Let `u` count those apps. Among the others let `b` count the initially odd sizes. Let `C` be the sum of the maximum numbers of triples that leave an even residual in each nonsingleton app. The contribution of app `i` is `fᵢ − 1[nᵢ mod 3 = 1]` for `nᵢ ≥ 2`. The number of odd residuals can attain the following minimum.

```text
O(x) = u + (b − x)           for x < b
O(x) = u + ((x − b) mod 2)  for b ≤ x ≤ C
O(x) = u + (x − C)           for x > C
```

Taking a triple flips one residual's parity. First take a triple from each eligible odd app, which removes one odd residual per step until `b`. Next take triples two at a time from individual apps, with at most one last unpaired triple. Up to `C` this attains the unavoidable parity bound on the sum. For `x > C`, each extra triple beyond an app's even maximum forces an odd residual and each app can contribute at most one such extra. This gives the last bound and its construction.

## Attainment

The maximum number of usable doubles and the two lower bounds at this `x` are

```text
A = min(g − x, (N − 3x − O(x))/2)
L ≥ N − 2x − A
M ≥ g − x − min(p,A).
```

A pure triple saves two listings relative to separate reads. A double saves one. To avoid mixing, only a pure triple or a double occupying a whole pair counts. These facts prove the inequalities for every assignment with exactly `x` pure triples.

Take the constructed pure triples, then any `A` available disjoint doubles. Use `min(p,A)` as whole pairs and put the remainder in distinct triple slots. Enough slots exist since `A ≤ g − x`. Fill all unoccupied positions with remaining singles in any deterministic order. This always works by counting positions. A coincidental match of apps within a filled group can only decrease the actual listing or mixing count. It might even change the number of pure triples.

Keep only nondominated lower-bound pairs at this request count. If the construction for any retained pair improved even one coordinate, its actual pure-triple count would itself have a lower-bound pair dominating the retained pair. That contradicts retention. Thus the construction attains every retained pair **exactly**. Conversely every possible grouping is bounded below by the pair for its actual `x`. The fixed-count frontier is complete.

As `x` increases by one, available double capacity drops by at most two, since one app always has room for the next pure triple until the maximum. Capping it by `g − x` preserves this bound. Thus the listing bound never increases as `x` increases. The implementation visits `x` in descending order and keeps strictly improving mixing counts, replacing any previous worse mixing count at the same listing total.

## Joint choices

For each request count, consider the [minimum-wave schedule](0176-mcp-waves.md#proof) with the supplied concurrency caps. Drop infeasible shapes. Check the earlier request counts for dominance in the other three costs. Later counts cannot dominate earlier counts. This yields exactly the requested four-dimensional frontier.

For sizes `[6,1,1,1,1,1,1]`, two groups at a time and five reads per wave, unrestricted mixing gives

| Requests | Listings | Mixed | Waves | Peak reads |
| ---: | ---: | ---: | ---: | ---: |
| 4 | 8 | 2 | 4 | 3 |
| 5 | 8 | 3 | 3 | 5 |
| 5 | 9 | 2 | 3 | 5 |

The fixed-count pass takes `O(P + N²)` time before cross-count comparisons. Under the current limits it checks at most eleven request counts and at most 22 pure-triple counts per request count. If `K` fixed-count witnesses survive, pairwise dominance costs at most `O(K²)`. A rendered assignment needs linear space and work after sorting, plus the bounded scheduling pass. The solver models logical counts. It has no knowledge of traffic, replicas, quota sharing, product cost, dependencies, latency, connection policy or the legality of joining records.
