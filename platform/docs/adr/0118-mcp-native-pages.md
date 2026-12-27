# 0118 Stop native discovery when the host page fills

Branch decision, 27 December 2026. Extends [0083](0083-mcp-adoption.md), [0084](0084-mcp-directory.md) and [0087](0087-mcp-key-metadata.md).

A host following `/all` expects names in order. A search client expects the best matches across a whole catalog window. Exhausting the same window for each successive native page repeatedly listed products behind and ahead of the next position.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D197 | Use the Accounts keyset boundary of the last complete product. Keep a name only within a partially consumed product. Retain the existing cursor format. | A process on a different machine can resume without sticky sessions. Every request rereads Accounts. Earlier positions can become stale. |
| D198 | Sort native names inside each product, including dotted aliases. Consume products in increasing ID order and stop at a count or byte boundary. | Concatenating these runs equals sorting by the product and name pair. Earlier products can be released immediately. Search still examines the entire admitted window. |
| D199 | Without reusable grouped discovery, forecast a prefix from current declarations. Only a validated product response can contribute a name. Allow one short wave, then use the full concurrency limit. | A fully populated catalog can avoid all speculative lookups past the page. When the forecast overstates live visibility, the extra scheduling cost is bounded. |
| D200 | With reusable grouped metadata, consume a cached prefix before opening a full discovery batch. Cache hints affect grouping only. | This trades up to five lookups beyond the page for fewer issuer requests over a complete traversal. Expired, evicted, changed and unauthorized items still meet the usual load and admission checks. |
| D201 | Test ordering, stale cursors, byte exhaustion, partial outages, changing visibility and both cache policies. Measure product requests and issuer exchanges separately. | One number hides costs when reuse or sparse visibility changes. These are request counts for fixtures. End-to-end delays depend on placement and the products involved. |

## Bounds

For a window of `m` remaining products, `m ≤ 24`. A full wave admits at most `b = 6` products. The planner can shorten one non-final wave. With a short wave of width `s` where `1 ≤ s < b`, the total wave count is at most `1 + ceil((m − s) / b) ≤ 1 + ceil(m / b)`. A full window therefore needs at most five waves. The existing absolute time and byte limits still apply. No product occurs twice in a request.

For a complete, static catalog with exact native declarations, count-limited pages and metadata reuse disabled, let `r` be the first product at which the cumulative number of remaining names reaches the available places. All preceding products must be resolved to establish the output prefix. The last scheduled batch ends at `r`. If there is no such product, exhaust the window. Every product with output must be checked again on any page on which it contributes. This accounts for the lower bound of 24 distinct products plus nine split products in the 970-tool fixture.

Liveness of pagination assumes unchanged visibility, a responding downstream and a directory with increasing positions. A single accepted tool fits beside the static core under the current per-tool and page bounds. The cursor moves past a completed product or the last accepted name. With concurrent edits, positions prevent earlier names from replaying when their anchor disappears. New earlier products can be missed. Refresh from the beginning for a new inventory. Unavailability applies to products reached by this page. A speculative product beyond its boundary will be assessed again on resumption.

See the [collector](../../apps/mcp/src/native-page.ts), [scheduler](../../apps/mcp/src/gateway.ts), [finite comparisons](../../apps/mcp/test/native-page.test.ts), [gateway cases](../../apps/mcp/test/directory.test.ts) and [measured work](../testing/mcp-evidence.md#native-tool-pages).
