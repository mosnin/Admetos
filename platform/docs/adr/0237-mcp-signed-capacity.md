# 0237 Signed catalog capacity

29 December 2026. Related to [the private directory](0235-mcp-private-directory.md) and [metadata reuse](0236-mcp-scoped-metadata.md).

A limit on the number of applications does little to bound the work of visiting them. The same 24 slots can represent 24 or 12,000 tools. Discovery can spend much of its deadline listing the first few large services. In a local installation with 10,000 extra reads, just two native menu requests pulled over 2 MB of JSON from Accounts. A host may only want a small fraction.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1710 | Bound a private discovery page by 2,048 permitted declarations in addition to 24 products and 3 MiB. | A full page carries at most four whole 500-tool grants plus 48 declarations. The count mirrors the issuer compilation limit. Real work also depends on schema sizes and service behavior. |
| D1711 | Apply the bound to full and effect views after subject and policy checks, before effect projection and encoding. | The gateway may need the entire grant to validate one result. Choosing a different encoding cannot change the positions. |
| D1712 | Treat a product as indivisible. | The signed identity of a grant and its definition checks cover the whole product. Splitting it would change the protocol. |
| D1713 | Fill the longest prefix in database key order. | For fixed grants this needs the fewest pages under the three limits. Order matters to existing cursors. |
| D1714 | Keep public and browse widths, targeted lookup and plan semantics unchanged. | Browsing incurs no product listing costs. Exact lookups already have separate limits. |
| D1715 | Recompute each page from current authority. | An anchor can disappear. A page never grants future access. A moving directory can require a fresh walk. |
| D1716 | Rehearse shapes from bounded numeric dimensions only. | A team can evaluate private product sizes without sharing or running manifests, handlers or tenant data. |
| D1717 | Register synthetic reads beside the eight workspace products. | Real token verification, registration boundaries and routing stay in the path. Matching the count of an owner's tools alone cannot validate their behavior. |
| D1718 | Count listing requests separately from tool access checks. | Lookahead and parallel authorization waves can check more declarations than the number returned. |
| D1719 | Require cold and repeated global search to agree with the generated population. | A fast partial response would be misleading. The exercise holds synthetic access stable during the search. |
| D1720 | Keep the native SDK page and byte limits. | Hosts have different menu budgets. Above 3,000 added tools this test explicitly samples two pages and separately checks the tail. |
| D1721 | Check dotted names, ordering and exact preparation under both directory encodings. | Native aliases, canonical identifiers and structured results must agree regardless of private transfer choices. |
| D1722 | Check authorization at execution again after withdrawing the last read. | A warm listing cannot keep a product permission alive. The handler must see only one read. |
| D1723 | Compare directory body size for each task and shape. | Compact transfer wins these bytes. Measured latency can move in the other direction. Keep JSON as the default. |
| D1724 | Keep the largest cases opt-in with a small regression in the regular suite. | A 10,000-tool test shares real request deadlines with other activity on the runner. Repeat on an isolated runner before drawing capacity conclusions. |

See [page arithmetic](../specs/mcp-gateway.md#private-catalog-window), [rehearsal](../specs/mcp-ecosystem.md#rehearse-the-size-of-a-catalog) and [results](../testing/mcp-evidence.md#signed-catalog-capacity).
