# 0149 Compare leading matches across directory windows in one call

Branch decision, 28 December 2026. Extends [directory search](0084-mcp-directory.md), [discovery memory bounds](0094-mcp-discovery-memory.md) and [scope filtering](0121-mcp-directory-views.md). See the [host contract](../specs/mcp-gateway.md#compare-the-best-hits-in-one-call) and [wire measurements](../testing/mcp-evidence.md#ranked-directory-requests).

Some hosts can use an ordinary tool argument but cannot request custom MCP metadata or run an SDK merge. A directory larger than one group of apps can put the most relevant tool behind many pages of weaker results. Asking for a ranked comparison should preserve both the gateway's budget and the ability to see every match through ordinary search.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D377 | Add an explicit `rankWindows` argument to `admetos_search`. Keep ordinary paging and the version 1 SDK path unchanged. | One portable tool works in hosts with different capabilities. A caller seeking every match still needs ordinary paging. |
| D378 | Require a query with a searchable term, reject an app filter and do not mix the two protocols. Visit one to three windows of up to 24 positions in order. | A direct product lookup already has one destination. Ranked work can fan out to many services. The cap is independent of product count and result limit. |
| D379 | Use one listing deadline for the ranked scan, including directory reads and extra rate decisions. Keep the six-product fan-out and current byte limits. Charge each new group before reading it. | Grouping saves host round trips. It confers no extra request allowance. A quota rejection can cost searches already attempted. An issuer or quota failure withholds all earlier hits. |
| D380 | Keep at most k leaders from preceding windows, merge by descending score and take earlier windows first on ties. Use the same merge in the gateway and SDK. | The ordering is composable and independent of the client's collation library. A changed directory or memory boundary can change the observed order. |
| D381 | Bind the ranked cursor to mode, workspace, query, effect, limit and schema selection. Allow a smaller final window budget. Resolve current grants at every read. | A resume starts at the next group. Neither a cursor nor its checksum carries an authorization decision. The caller can change cost without silently changing the meaning of a leader. |
| D382 | Return scores, matches, coverage and any unavailable products explicitly. Require a positive result for single-response coverage. | A missing product or untouched tail can contain a stronger match. The SDK combines the coverage of all groups and rejects incompatible servers. |
| D383 | Count attempts and actual work across the whole call. Put only numeric totals and closed labels in operational telemetry. | One grouped request and three ordinary requests can impose the same discovery load. Host byte savings and product work need separate measurements. |
| D384 | Compare both association orders against an exhaustive stable sort. Test a late winner, byte cuts, revocation, quota refusal, issuer failure and both host generations. | Sharing a merge between gateway and SDK makes comparing only those two implementations insufficient. The oracle retains every hit on purpose. |

## Order and resource bounds

Fix the live sequence of observed windows and use the existing score and local order within each. Order the combined sequence by descending score, then earlier window, then local position. For each window or consecutive group let `T(k, A)` be its first k hits in that order. If a hit falls outside this prefix, k hits from A already precede it in any union that preserves this order. Removing that hit therefore preserves the first k of the union.

```text
T(k, A ++ B) = T(k, T(k, A) ++ T(k, B))
```

Here `++` preserves window order before ranking. Iterating the identity proves that grouping the same windows at the gateway, across host requests or both yields exactly the same leaders. The proof does not require scores to be distinct. The implementation makes one forward pass over two sorted prefixes, favoring the left on equality. Selection uses O(k) extra references between windows and at most k writes per merge. The scorer and per-window heap still inspect the live tools. At k ≤ 25 each retained tool passed the 64 KiB product admission bound. This accounting excludes the metadata cache, live directory grants and JavaScript overhead. Per-window weights are admission estimates. They cannot predict peak resident memory.

An enterprise request visits at most 72 positions. The product path permits at most ten pages per stateless listing and uses at most one request for each product's list grant, often fewer with grouping. That gives upper bounds of 720 product page requests, 72 grant exchanges and three directory requests at this layer. These exclude authentication, rate checks, network infrastructure and work inside each bound service. Confirm quotas for the actual Worker plan, including internal service calls. A saturated system can stop earlier. A memory cut can cause a speculative product listing to be requested again in the next window, subject to the same limits. A live catalog can add, remove or change visible tools. A hit gives no new authority and invocation always has its own checks.

## Deployment

Deploy the gateway before updating trusted clients to request grouping. Verify the advertised schema and run an authorized read-only search. Check `ranking`, `coverage` and the set of visible tools, including a role that must see a narrower set. Monitor group counts, bytes, unavailable apps and admission pressure by request. To stop using this option, remove it at the host, restart paging and revert the gateway build if required. There is no migration, stored cursor, extra service binding or new credential.
