# 0165 Compare read group costs

Branch decision, 28 December 2026. Extends [guarded read groups](0162-mcp-read-group.md) and [review selection](0164-mcp-read-selection.md). See the [SDK contract](../../packages/sdk/README.md#compare-group-plans), [operator instructions](../specs/mcp-permissions.md#compare-grouped-reads), [planner](../../packages/contracts/src/mcp-read-group-plan.ts) and [verification](../testing/mcp-evidence.md#group-plan-verification).

Suppose a user independently approved two small reads in each of three apps. Two requests of three each require four fresh product listings and mix products twice. Three single-app requests of two each use three listings. Both choices still require six independent guard comparisons, decisions and receipts. The preferred choice depends on what the host needs to limit.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D551 | Compare three integer counts. Minimize requests, fresh product listings and requests spanning multiple apps. | These reflect different costs. They do not predict latency or determine whether any records may be combined. |
| D552 | Return every nondominated cost combination, ordered by requests, with one reproducible realization each. | A host can pick its own trade-off. Alternative partitions at identical cost are omitted. |
| D553 | Require 2–64 unique canonical names across at most 12 apps. Each request contains two or three names. | These are the reviewed list and guarded group limits. Singles require a separate decision. |
| D554 | Limit the model to freely reorderable, independent, small reads sharing a connection, purpose and provenance. | The planner sees no arguments, latency estimates, barriers or safety constraints. A host must resolve those before planning. |
| D555 | Reject malformed limits. Return an empty array on infeasibility. Never relax a limit. | A caller can require zero mixed groups or bound directory and product work. These are host planning constraints. The output cannot set authorization policy. |
| D556 | Offer exact counts from just the app sizes. Separately give a sharp worst case from the number of apps and reads. | Teams can plan capacity without exchanging identifiers. Counts cannot establish availability or membership. |
| D557 | Derive simultaneous lower bounds and construct a partition that reaches both until no further gain is possible. | The cost calculation is linear and independent of any search engine. The proof depends on widths two and three. |
| D558 | Give each app complete triples first, then use residual pairs and singles. Convert some blocks of four into two pairs. | This reduces mixing without increasing app appearances. A lone unit alongside multiples of three requires a special split. |
| D559 | Keep planning local with no grants, operation inputs, retries, queue or execution primitive. | Review, selection, authorization, receipt handling and stop conditions remain independent responsibilities. |
| D560 | Start the offline estimate with separate apps. Reset it when the selection changes. | A comparison cannot silently carry an earlier mixing preference to a new selection. It changes neither the Accounts text nor live permissions. |
| D561 | Count catalog subsets with exact integer multiplicities. Compare the same request count to canonical grouping. | This measures logical work over a declared inventory. Real traffic patterns, current permissions and eligible outputs can change the result. |
| D562 | Check costs using independent assignment, exact membership and signed end-to-end tests. | An optimal numeric triple alone says nothing about dropped reads, implementation mistakes, effective grants or delivery. |

## What is optimal

Fix the selected names and assume all can be grouped with each other. A plan uses every name once, in a pair or a triple. Each request touches the directory once. Each distinct product in that request needs one fresh listing. Count requests, product listings and mixed requests. A plan dominates another if all three counts are at most as large and at least one is smaller. A **frontier** contains one realization of every cost triple that survives this test.

The planner computes the exact frontier under any combination of upper bounds on these counts. Filtering to upper bounds cannot expose a previously dominated point. Its dominator would also satisfy those bounds. The least-request choice breaks ties by listings then mixing. No comparison between workspaces, inference about approval, egress permission, argument size, quota, execution time, result contents or savings in physical infrastructure enters this theorem.

## Lower bounds

For positive app counts `nᵢ`, let `N` be their sum and `P` their number. Write `nᵢ = 3fᵢ + rᵢ`. Define

- `F = Σ fᵢ`, the possible full triples within apps
- `a` and `b`, the numbers of remainders one and two
- `u`, the number of apps of size exactly one
- `S = F + a + b`, the sum of the per-app ceiling bounds
- `e = 1` when `a = u = 1` and `b = 0`, otherwise zero.

Choose a request count `g` between `ceil(N/3)` and `floor(N/2)`. The plan must have `p = 3g − N` pairs and `g − p` triples. Denote listings by `L` and mixed requests by `M`.

```text
L ≥ max(S + e, N − g − F)
M ≥ max(ceil(u/3), g − F − min(p, floor((p+b)/2)))
```

1. Every app needs at least `ceil(nᵢ/3)` appearances. When `e = 1` the single name needs a partner. All other apps would have to occupy full triples to meet their individual minima, so one extra appearance is unavoidable.
2. Grouping saves at most one appearance relative to separate reads per request, except that a pure triple can save two. There are at most `F` such triples. Thus `N − L ≤ g + F`.
3. An app with only one name always participates in a mixed request. One request covers at most three such apps.
4. Suppose app `i` supplies `qᵢ` pure pairs. Its number of pure requests is at most `floor((nᵢ + qᵢ)/3)`. In excess of `fᵢ` this adds at most `qᵢ`, and twice the excess is at most `qᵢ + 1[rᵢ = 2]`. These inequalities follow by taking `qᵢ = 0,1,2` and then increasing by three. Sum and use `Σ qᵢ ≤ p`. All other requests must mix apps.

## Attainment and termination

Increase `g` from its minimum, so `p` increases by three. Stop when `M = ceil(u/3)`. The construction below simultaneously meets both bounds through this point. At that point `L = S + e` as well. Later plans can only tie or worsen at least one count and have more requests.

**Case 1, at least as many double remainders as pairs.** If `p ≤ b`, take the `F` pure triples and make `p` of the doubles into pure pairs. Match singles to remaining doubles to form triples. The leftover singles or leftover doubles occur in multiples of three. Put three singles together. Put three doubles into two triples by splitting one double between the other two. Only these splits increase listings over `S`. There are `max(0, (b − p − a)/3)` splits. Substitution gives the stated lower bound on `L`. Every request outside the `F+p` pure ones is mixed, attaining the bound on `M`. If there is even one split, `b − p ≥ a + 3` implies `M = (a + 2(b − p))/3 > ceil(u/3)`.

**Case 2, extra pairs.** If `p > b` put `d = p − b`. Give each double a pure pair. In `c = min(a − u, floor(d/2))` apps with remainder one and at least four reads, convert a triple and the remaining single into two pure pairs. This preserves the number of appearances for every app. We need `z = d − 2c` more pairs among `r = a − c` remaining singles, then triples of singles. Here `r − 2z` is divisible by three.

- When `z = 0` or `1` this is feasible. In particular `z = 1` implies `r` is two modulo three. Pure requests total `F + b + c`, attaining the mixing bound. If every convertible app has been used, `r = u` and this also reaches the absolute minimum mixing.
- If `z ≥ 2` all convertible apps have been used. For `z ≥ 3` the preceding step has already reached minimum mixing. For `z = 2` and `c > 0`, the preceding step would have left `u+1` singles and one pair, giving `(u+2)/3 = ceil(u/3)` mixed requests. If `z = 2`, `c = 0` and `b > 0`, the preceding step instead had one double and `u` singles, giving the same number. Such steps are never needed.
- This leaves `p = 2`, `b = c = 0` and `a = u` at the first step. If `u ≥ 4`, make two pairs of singles and use triples for the rest. This reaches `ceil(u/3)` mixed requests. If `u = 1`, split a pure triple into a pure pair and one partner for the single. This realizes exactly the extra listing `e` and one mixed request. At least one triple exists since `N ≥ 2`.

The listing bound never increases as `g` increases. The mixing bound also never increases, since adding three pairs increases the bonus inside `min` by at least one. Skip equal-cost repeats at larger `g`. The resulting choices are precisely the frontier. There are at most eleven request counts to consider at these limits. The cost pass takes `O(P+N)` time and `O(1)` extra working space apart from its output. After validation and sorting, rendering one assignment costs `O(N)` time and space. The planner uses no persistent state.

## A sharp capacity estimate

With no additional caps and the fewest requests, the maximum optimal listing count over distributions with given `N,P` is

```text
P + floor((N − P)/3) + 1[P = 2 and N is one modulo three].
```

For `B = floor((N + 2P)/3)`, summing `ceil(nᵢ/3) ≤ (nᵢ+2)/3` gives `S ≤ B`. Also `F ≥ ceil((N − 2P)/3)`. With `g = ceil(N/3)` the second listing bound `N − g − F` is at most `B`. For the exceptional split, `N = 3F + 1` and `S + e = F + 2`. This fits `B` whenever `P ≥ 3`. It requires one extra listing for `P = 2` and cannot occur for one app.

For every pair of counts, one app with `N − P + 1` names and the rest with one each has `S = B`. When the extra term applies this same distribution forces the exceptional split. The bound is therefore sharp at every allowed pair, including **22 requests and 29 listings** at 64 reads across 12 apps. A limit on mixing can change the best counts or leave no feasible plan.
