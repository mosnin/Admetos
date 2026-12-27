# 0094 Discovery memory and static product schemas

Branch decision, 27 December 2026. Extends [0079](0079-global-mcp.md), [0087](0087-mcp-key-metadata.md) and [0092](0092-mcp-product-discovery.md). Counting concurrent loads alone cannot distinguish a few large bodies from many small ones. Eviction after parsing comes too late to control the amount of data under construction.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D88 | Cap a product listing traversal at 4 MiB of actual response body bytes across up to ten pages. | Even a filtered or unusual response consumes resources. Pagination cannot multiply the transfer allowance. Very large products must reduce their schemas. |
| D89 | Reserve at most 16 MiB across active listing loads per gateway cache, in addition to the 64-load count. Charge before decoding a chunk. | A wave of six normal product listings can carry 2 MiB each plus framing. A competing large load can end as unavailable. Each request still needs its own limits. |
| D90 | Charge the producer once. Keep the reservation through all pages and release it on settlement. | Joined requests do not multiply the charge. A stalled producer consumes its bytes until cancellation or timeout. No waiting queue is required. |
| D91 | Reuse frozen input schema projections per immutable product Zod instance. | Repeated Drive and Cards listings avoid rebuilding static JSON schemas. This optimization is unsuitable for changing provider metadata, permissions and caller data. |

## Accounting argument

For each active load `i` let `hᵢ` be the sum of admitted body chunks for that load. The shared counter `A` starts at zero. Admission of `n` bytes requires an open load, a nonnegative safe integer and `n ≤ 16 MiB − A`. A synchronous section increments both `A` and `hᵢ`. If the check fails neither changes. One `finally` closes the load and subtracts `hᵢ`, even on failure. A callback after closure refuses further charges. By induction `0 ≤ A = Σ hᵢ ≤ 16 MiB`. This assumes one JavaScript isolate for this counter and no asynchronous yield inside an update. The individual reader also requires each chunk to fit the remaining product traversal budget. A failed listing never publishes a prefix. A refresh of a legacy session uses the same active-load reservation.

The [reader](../../packages/sdk/src/mcp-wire.ts) measures application bytes delivered by the stream, after any decompression performed by the runtime. It counts JSON framing, UTF-8 multibyte sequences, SSE comments and ignored events as received. A rejected chunk has already reached the runtime but is cancelled before text conversion. This is an admission bound on charged bytes. Heap usage also includes buffered chunks, UTF-16 strings, JSON objects, retained responses, indexes, other concurrent requests, the separate LRU, runtime overhead and garbage collection. There is no process-wide or global memory guarantee. Monitor pressure and actual memory at the deployment scale.

[Tests](../../apps/mcp/test/catalog.test.ts) exercise JSON and SSE chunks with no content length, active-load saturation, joining, a failed page, abort, late callbacks and reuse after cleanup. A deterministic property test compares 128 interleaved histories against the direct sum of live reservations. [SDK tests](../../packages/sdk/test/mcp.test.ts) cover closed inputs, defaults and immutable schema reuse. See the [runbook](../runbooks/mcp.md#reading-a-gateway-trace) for interpreting pressure.
