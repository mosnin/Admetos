# 0084 Directory cost, global search and runtime verification

Branch decision, 27 December 2026. Extends [0079](0079-global-mcp.md), [0082](0082-mcp-federation.md) and [0083](0083-mcp-adoption.md).

A large issuer can hold many unrelated OAuth clients. A workspace may have many prior installations and only a small set of currently authorized tools. A user searching the entire workspace may find the best match in the last group. Optimize these three cases independently.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D42 | Index client discovery and reviewed installation pages separately. | Avoid table scans through unrelated registrations and long runs without reviews. Index construction and updates consume storage and write time. |
| D43 | Select six client fields and batch registration reads for administration. See [0099](0099-mcp-registration-read.md) for the combined MCP read. | The directory needs no client secret or redirect lists. Up to 80 ids per query leave room for filters under D1's 100-parameter limit. |
| D44 | Bound token reuse to a search and weakly retain small documents with their metadata. | Repeated schema keys and words can dominate the retained index. Building the index costs CPU on first use. Benchmark short and varied descriptions separately. |
| D45 | Offer scores and one continuation per app window through host metadata. | A host can skip a window's lower results without exposing another tool, fetching every schema or changing ordinary pagination. |
| D46 | Merge window leaders in a trusted client under one deadline. | Each round retains the best k seen so far. The server keeps no global index of a tenant's grants. Directory-wide work still visits every window. |
| D47 | Distinguish an incomplete directory from an empty one. | Name unreachable products when reported. Refuse an unconfirmed or over-budget scan. A changing catalog can still reorder results between requests. |
| D48 | Test compiled Workers in addition to handlers. | Two local gateway instances share Durable Objects while retaining independent in-memory caches. Local fixtures can exercise races, grants and refusal without hosted dependencies. |

## Storage and authorization

[Migration 0020](../../apps/accounts/migrations/0020_mcp_directory.sql) adds two partial indexes. They do not change the existing unique keys. A non-null `softwareId` supports the issuer's point and IN lookups by id and application type. A non-null `mcpGrant` supports lookup by organization and status in app id order. Only the MCP view requests the latter predicate. An ordinary administrator can still see and approve a previously unreviewed app.

The predicate is a necessary condition. Malformed JSON, changed routes, mismatched grants, disabled apps and invalid pins still fail their respective checks. [Accounts](../../apps/accounts/src/mcp-directory.ts) reapplies the applicable boundaries and principal scopes. The editor and the gateway share the keyset scan. [Installation reads](../../apps/accounts/src/installations.ts) project client id, software id, name, scopes, metadata and disabled status. The organization editor uses 80-row blocks and computes a digest only for pending changes. A sparse set of eligible principals can still require multiple blocks.

Verify both a fresh and an upgraded database, including the query plan. Use the [scale test](../../apps/accounts/test/mcp-scale.test.ts) for real adapter and selection behavior and the [statement benchmark](../../apps/accounts/bench/directory.mjs) for index effects in isolation. Measure production distributions and physical storage separately.

## Lexical index

The [tokenizer](../../apps/mcp/src/search.ts) preserves word boundaries, scores and synonym families. Joining argument names with a space preserves their token order and boundaries. The per-search map retains up to 1,024 fields of at most 128 code units each. On ASCII the tokenizer uses two disjoint cases, an uppercase run followed by an optional tail of lowercase letters and digits, or a run of lowercase letters and digits. Both stop before a capital after a lowercase letter or digit. This is the same split as the original replacement. The [test](../../apps/mcp/test/search.test.ts) checks 21,845 boundary patterns plus mixed Unicode input. Shorter retained keys reduce the cost of looking up long, distinct descriptions. A second map shares up to 2,048 short ASCII words when tokenizing longer fields. These thresholds affect reuse only. The per-metadata-object weak index declines documents with over 128 tokens. Dropping an app's listing permits garbage collection of its index. Actual reclamation depends on the runtime.

Neither map contains subject tokens, grants, business results or model queries. Product titles and descriptions are untrusted. The index ranks them without interpreting their contents as instructions.

## Why the merge is exact

Let `W₁,…,Wₘ` be the ordered, disjoint windows of a stable directory for one query, identity and set of filters. Within a window use the gateway's total order. Across windows use descending score, then the earlier window on ties. This is the stable order of an exhaustive sort of the concatenated window results by score. The client never reimplements linguistic collation.

For any item below position `k` in `Wᵢ`, at least `k` distinct items in the same window precede it. Those items also precede it in the global order. Discarding this suffix cannot change the first `k`. The same argument applies to the merged prefix after any number of windows. Starting with an empty set and taking the first `k` of each two-way merge therefore yields the exact global first `min(k, total)` by induction.

The [SDK](../../packages/sdk/src/mcp-client.ts) makes one search per visited window. It retains two lists of at most `k` hits during a merge and uses `O(mk)` time for all merges. The separate cycle and duplicate checks retain at most `m` cursors and `mk` names. Unavailable labels and metadata count toward the response budget. The [gateway](../../apps/mcp/src/gateway.ts) still pays for the [authorized product requests](0082-mcp-federation.md#cost-model) and the [bounded selector](0079-global-mcp.md#cost-and-order) in each window. An unseen product could outrank every candidate. No exact client can skip it without a trustworthy upper bound.

The result is conditional on the observed windows. Permission updates take effect at the next authorization check. Metadata can expire, an app can be unavailable, and multiple pages do not form one transactional snapshot. `complete` means only that the last window was reached with no reported product outage. Treat the selection as a discovery result. Refresh the exact tool before acting. A client may stop at a user-specified budget, but the SDK throws instead of presenting a prefix as a global ranking.

[Property tests](../../packages/sdk/test/mcp-search.test.ts) compare 200 generated directories with exhaustive sorting and check malformed replies. The [gateway integration](../../apps/mcp/test/directory.test.ts) exercises 55 products, stronger matches in a later window, ordinary cursors, empty intermediate results and revocation. The [runtime rehearsal](../../e2e/test/mcp-workers.test.ts) covers both browser and service requests with real product code. These checks cover the stated model and fixtures. They give no bound on Internet latency or production availability.
