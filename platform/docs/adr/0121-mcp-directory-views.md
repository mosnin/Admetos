# 0121 Reduce directory traffic for app names and filtered searches

Branch decision, 27 December 2026. Extends [0084](0084-mcp-directory.md), [0097](0097-mcp-definitions.md) and [0118](0118-mcp-native-pages.md).

The default first request, `admetos_search({})`, needs only a list of app names. A search filtered by effect cannot match a product whose current authorized declarations exclude the requested effect. Both requests previously transferred every declaration in the visible directory window. The filtered search also asked each product for its current tool list.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D212 | Compute each authorized page before projecting it. Keep a position for every already-visible product. | Page order, the byte ceiling and continuation are identical. The issuer still pays the existing selection and authorization cost. |
| D213 | Return only the ID, display name, destination and current protocol for a supported app in a browse request. Validate the deployed route before showing the name. | A browse entry cannot satisfy the product-grant type. Avoid downstream discovery and per-product cache keys for a name-only request. |
| D214 | On an exact allowlist, omit listings for products that cannot match the requested effect. Retain all authorized declarations and scopes for any matching app. | Fewer exchanges and product calls without weakening a scope or changing a cache partition. Search availability reflects only relevant products. Keep ordinary unrestricted legacy fallback behavior. |
| D215 | Match the requested view and format exactly. Accept the original full format for an older issuer or a dense window. Use only full grants for named operations and native listing. | Either side can deploy first. An incomplete name row can never be mistaken for a tool grant. A dense page retains its original size. |
| D216 | Keep the second per-tool check at the gateway for new listings, warm entries and merged search windows. | The directory is an upper bound. Provider and record grants can further narrow it. A product with at least one possible match can still contribute zero results. |

## Why it preserves discovery

For a restricted product let `A` be the current authorized names and their installed effects. Let `L` be the product's current listing. A search for effect `e` considers only `{t in L ∩ A | A[t].effect = e}`. If the range of `A` excludes `e`, this set is empty for every possible `L`. Filtering before contacting the product therefore cannot remove a result. When a product might match, the gateway rechecks the projection and membership of each result. The fallback for unrestricted legacy listings is unchanged.

A request can still hit a time or memory limit. A revised budget distribution can allow a later matching product to finish. The search still reports missing relevant products and keeps the continuation contract. Skipping an unrelated outage is intentional. Use product health checks to determine deployment availability.

No product output, approval, credential or policy decision is cached by this change. The [wire format](../specs/mcp-gateway.md#directory-views) has no authority outside discovery.

## Evidence

[Projection](../../packages/contracts/src/mcp-directory.ts), [decoder](../../apps/mcp/src/issuer-directory.ts), [page tests](../../apps/mcp/test/issuer-directory.test.ts), [cold and warm listings](../../apps/mcp/test/directory.test.ts) and [measured request counts](../testing/mcp-evidence.md#directory-views).
