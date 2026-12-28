# 0153 Check several exact product read schemas together

Branch decision, 28 December 2026. See [the operations contract](../specs/mcp-gateway.md#check-exact-product-reads), [client method](../../packages/sdk/README.md#check-exact-read-schemas) and [paired checks](../testing/mcp-evidence.md#exact-read-checks).

A cross-product task may already have exact tool names from a reviewed workflow. A series of individual descriptions repeats client validation, directory reads and, on misses, issuer exchanges. A text search may omit a known tool, particularly in a large workspace. The existing issuer snapshot supports up to six app IDs. The existing signed list grant protocol and gateway can load all six together.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D414 | Add `reads` as an exclusive form of `admetos_search`. Accept one to six distinct canonical product names. | The host keeps a ten-tool surface. Exact discovery needs no tool arguments or status fields. A host must check support before relying on the response. |
| D415 | Derive a sorted set of target app IDs, retaining request order separately. Require a new issuer response version and exact set acknowledgement. | A previous single-app reader cannot masquerade as a complete set. Mixed versions may return an error until the issuer has been upgraded. |
| D416 | Reuse the single identity, rule and product snapshot. Keep authorized entries whole, in canonical order. Omit inaccessible products. | A full grant is necessary for existing signing, cache and permit checks. Limit the response to 3 MiB. Reject larger sets and request smaller independent groups. |
| D417 | Require the enterprise path and current protocol. Skip product discovery unless a live grant contains at least one eligible requested read. | No lookup for a name known only as a mutation or a credential result. A malformed issuer selection fails as a unit. |
| D418 | Use one existing discovery wave and one deadline. Charge the usual search rate and the normal downstream listing controls. | At most six products, independent of installed count. Metadata misses can share a signed exchange. Individual list grants still have separate audiences. No result, execution grant or authorization is cached. |
| D419 | Reapply individual declaration, effect, access, scope, schema, route and definition checks. Keep credential, secret and irreversible declarations out. | A misleading product hint cannot confer eligibility. Names in the same scope remain independent. A live product can remove a declared tool. |
| D420 | Emit exactly one ordered slot per requested name. Return the matching read projection, an explicit size omission, or a generic unavailable result. | The host sees missing work without a reason that distinguishes invisible and nonexistent products. Timing is outside this response-shape guarantee. |
| D421 | Bound each detailed result to 8 KiB. Omit prose and return the same fields as search details. | Hosts with known names can save context. Descriptions or larger schemas require separate, deliberate requests. No argument value or product record is sent to the check. |
| D422 | Offer a typed client and proof-bound OAuth method. Require version, cardinality, order, consistent status, portable schemas and no credential opt-in. | A malformed answer never triggers execution or a fallback path. The metadata can still contain arbitrary text and cannot prove record access. |
| D423 | Use the same capability in the offline practice catalog and sandboxed search view. Check all visibility subsets and compare the local service path with parallel descriptions. | Static practice is safe for training. Local measurements are scoped to the named handlers and cannot predict remote workloads. |

## Bounds and interpretation

For `1 ≤ n ≤ 6` distinct requested names let `a` be their distinct app count and `v` the number of live approved targets with a potentially eligible name. Then `0 ≤ v ≤ a ≤ n`. Every target appears once in the directory request. There is one issuer snapshot for membership, limits and explicit app slots. There are no directory scans or cursor visits. A product may paginate an individual listing, under the existing byte and time limits. At most `v` independent products enter one wave. With grouping disabled each miss can require its own bounded exchange. A successful cache hit still requires the fresh directory.

Let `Eᵢ` mean that requested name `i` survived both the effective grant and the safely admitted live listing as an eligible read. Let `Bᵢ` mean that the projected schema fits 8,192 bytes. The three outcomes correspond to `Eᵢ ∧ Bᵢ`, `Eᵢ ∧ ¬Bᵢ` and `¬Eᵢ`. Overall completeness is the conjunction of the first case over the request. Ordering is reconstructed from the input after all product responses. The combined schema details budget is 49,152 bytes before JSON framing and the MCP text copy. Admission also enforces the ordinary transport, listing and concurrent-memory limits.

No product read occurs. A subsequent `admetos_read` is independently authorized, may cost money or be denied, and can observe a different record version. No cross-product snapshot or business transaction is promised. A client that needs one transaction must use an operation specifically provided by the owning product.
