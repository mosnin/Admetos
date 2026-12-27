# 0079 Global MCP discovery and transport

Implemented in this branch on 2026-12-26. Deployment is a separate decision. Extends ADRs 0012, 0049 and 0058. See [access control](0080-mcp-authority.md), [execution](0081-mcp-execution.md), [the wire contract](../specs/mcp-gateway.md) and [measured results](../testing/mcp-evidence.md).

## Context

The baseline already had Accounts, OAuth, Govern, a workspace gateway, namespaced tools, graph reads and an approval journal. A workspace can install many more products than any single model should load at startup. The technical problem is to bound discovery work while preserving the same authority at discovery, execution, follow-up and undo.

The initial public route may be a dedicated hostname or an agreed path on an existing host. The shared-host routing changes derive from the Admetos branch `codex/scalar-mcp-authority` at `aed71a51`. They are integrated here against `7b600ce`. Keep the published resource URL identical in Accounts, the Worker, OAuth metadata, front-door routing and client configuration.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D01 | One workspace URL and one confidential gateway per deployment | One user connection can reach multiple installations. The gateway becomes a privileged service, so isolate its secret and keep product enforcement independent. |
| D02 | Start with nine tools on the default surface. [0104](0104-mcp-reads.md) adds a tenth for product reads. Add individual products on `/all`. | Startup does no downstream enumeration on the default surface. Flat hosts can request direct tools. Both surfaces share call authorization. Neither URL expresses a permission. |
| D03 | Pin the 2026-07-28 stateless transport per registered product. Keep the three initialize-era client versions. | A modern product gets one POST per RPC or page. A legacy product receives the handshake it expects. Never retry a mutation using a different protocol. |
| D04 | Ship literal routing headers, verify matching body metadata and return complete, private results. | Routing is observable before parsing. Authenticated discovery has zero advertised freshness. No shared proxy cache for workspace results. |
| D05 | Use Cloudflare service bindings for Accounts, Events and local products. Admit external origins only by an exact, explicit route. | Private traffic avoids public resolution. A new service requires a reviewed config change. Public egress has additional DNS and isolation requirements. |
| D06 | Load single-app declarations by id. Use batched, keyset-paged discovery for browsing. | Describing or invoking one tool avoids a directory scan. An all-app listing can take multiple requests. Empty continuation pages are valid. |
| D07 | Bound per-request product fan-out, time, parsing, cache admission and response sizes. | Preserve partial service when a product fails. Availability is explicit. A caller must resolve missing products before claiming exhaustiveness. |
| D08 | Reuse only caller-specific discovery metadata and short discovery sessions. Coalesce concurrent identical misses. | An isolate cache improves repeat reads. Cold isolates, refreshed credentials and different scope ceilings pay for independent reads. Revocation still reaches the next Accounts check. |
| D09 | Rank a window locally with an exact bounded heap. | No third-party embeddings, extra prompts, arbitrary code interpreter or cross-tenant index. Lexical search can miss paraphrases. Prefer an app filter when ownership is known. |
| D10 | Generate platform packages from one address, one set of skills and two small local adapters. | Host contracts and OAuth metadata differ. Package tests can run without credentials. Host installation, account linking, review and policy remain separate. |

## Cost and order

Let `n` be the visible tools in a window, `k` the requested result count and `C(t,q)` the text-scoring cost of one tool. The heap retains at most `k` hits. It processes the window in `O(Σ C(t,q) + n log(k+1) + k log(k+1))` time and `O(k)` extra ranking space in addition to catalog data and bounded tokenization caches. A cold document costs a scan of its text. A warm lookup can still examine many distinct words for prefix comparisons. There is no constant-time search claim.

The total order is descending score then a deterministic name comparison. After any prefix, the heap contains its best `min(k, eligible)` items. Each candidate replaces the current worst exactly when it outranks it. Induction gives the same first page as an exhaustive sort. The continuation compares against the last returned score and name. The full-sort reference and seeded tests exercise ties, empty queries and all pages.

For a stable catalog the result order is exact **within each window**. A later app can have a higher score. A global top-k would require reading all apps, or a complete, authorization-aware index with reliable invalidation. No such index exists in this checkout. The gateway returns `ranking: "per_window"` when results span multiple windows. A cursor carries a position and query identity. It conveys no authority. Changes to installed tools can invalidate anchors or reorder later pages. Restart when an anchor no longer matches. Use `admetos_describe` immediately before an important action.

## Resource budgets

| Boundary | Current limit | Behavior |
| --- | --- | --- |
| RPC body, product reply, JSON nesting | 1 MiB, 4 MiB, depth 64 | Count actual bytes, validate UTF-8, cancel the stream on failure. A matching SSE result ends the read. |
| Accounts directory | 24 visible apps, 3 MiB of entries, one lookahead | Candidate filters shrink custom selections. A sparse directory may require more than one SQL block. |
| Gateway fan-out | Six concurrent products in waves under an 8 s listing deadline | Each wave reserves time for the others. Order follows the directory. Dead products appear in unavailable metadata. |
| Product listing | 10 pages, 2,000 names, [4 MiB across pages](0094-mcp-discovery-memory.md), 2 MiB of accepted tools, 64 KiB per tool | Reject duplicate names, repeated cursors and overflow. Drop unsafe schema extensions, invalid tools and unauthorised entries. |
| Metadata cache | 12 MiB retained charge, 1 KiB minimum per entry, 64 simultaneous loads with [16 MiB of active body charges](0094-mcp-discovery-memory.md), up to 30 s | LRU per isolate. No storage of business results. Charges are admission estimates, not heap measurements. |
| Aggregate discovery and direct page | 12 MiB charged per window, 2 MiB page allowance, 100 tools including core | Resume before the next complete product or tool. Output includes framing and server metadata. |
| Search | 500 UTF-16 code units, 32 distinct terms after tokenization, up to 25 results | Default 8. Use an exact app filter for targeted lookup. |
| Deadlines | Accounts 5 s, policy 1.5 s, approval lookup 3 s, app call 30 s, graph 5 s | Per phase. A deadline after possible delivery is an uncertain outcome. |
| First-party client page iterator | 32 pages and 8 MiB accumulated | Stop on loops or overflow. Narrow permission scope or use progressive discovery. |

The token digest, product id, destination, protocol and effective scopes separate discovery caches. [0087](0087-mcp-key-metadata.md) defines the optional verified-key partition and removes stateless product tokens from the session cache. Live access, declaration and scope metadata are applied to cached tools again. Membership, policy decisions, results, write credentials and approval authority are never reused as discovery data. Listings can temporarily lag a product's own dynamic grants. Products must check those grants on every invocation.

## Instrumentation

D07 and D08 use request-local counts for cache hits, joins, admitted loads, pressure refusals, waves and unavailable products. The [runbook](../runbooks/mcp.md#reading-a-gateway-trace) explains the denominators. Use a fixed request path label and a closed set of operation names. Exposing arbitrary RPC method names, model input, tenant slugs or approval handles as dimensions would increase cardinality and disclosure risk. A trace requires restricted access even with those fields omitted.

## Deployment consequences

Run [the release procedure](../runbooks/mcp.md) with real region, latency and spend budgets. A global Worker entry point does not remove origin latency, physical data residency constraints, D1 write serialization, rate-counter contention or vendor quotas. The correct next optimization depends on measured p95 and p99 per phase. Preserve a single owner for a given mutation when changing topology.
