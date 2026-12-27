# 0092 Signed product discovery in CI

Branch decision, 27 December 2026. Extends [0079](0079-global-mcp.md) and [0091](0091-mcp-worksheets.md). Exported schemas alone cannot establish which tools a running handler returns. Product owners need a reproducible comparison under controlled identities before publishing a service.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D79 | Give the gateway and conformance suite one product transport and pagination implementation. | Identical request headers, complete-result checks, JSON and SSE handling, duplicate detection and cursor budgets. The SDK now owns that boundary. |
| D80 | Sign only list permits for a fixture with a temporary issuer. Call a local handler factory directly. | Real token verification and request dispatch without a running server. The factory remains trusted code. The owner must replace business dependencies and isolate test egress. |
| D81 | For each principal kind test the union of its required scopes and each distinct minimum. Require positive coverage of every declared principal and tool. | Bound cases by declarations instead of enumerating the entire scope power set. A dynamic product needs owner-supplied role and domain fixtures. |
| D82 | Compare exact canonical tool metadata with the independent listing and return a separate listing digest. | Detect changed descriptions, annotations and schemas even with a stable installation binding. A provider schema update requires review of that fixture. |
| D83 | Intersect a product's own list with the signed scopes and actor kind in the shared product adapter. | Omit out-of-scope metadata before it leaves a product. Only the gateway knows the narrower name-level selection behind the permit digest. |

## Coverage and limits

Let `R(t)` be a tool's nonempty set of required scopes. Let `T(p)` be tools declaring principal kind `p`. The default suite gives `p` the union of `R(t)` over all `t` in `T(p)`, then each distinct `R(t)`. For each scope set `S` the expected list is every `t` in `T(p)` with `R(t) ⊆ S`. A minimum case makes a tool visible without an unrelated scope. The union case checks the combined listing. At most `1 + |T(p)|` different sets arise for each nonempty kind. The runner caps the entire suite at 128 cases. Provide a smaller reviewed set if needed.

An owner may replace these cases with explicit person roles, agent grants and narrower expected sets. The runner validates every set against the manifest and checks that every declared pair occurs in some expected result before starting any fixture. No grant may include an unused scope. One product test can therefore include a restricted member alongside a permitted admin. Additional domain restrictions, resource ACLs, role combinations, named selections and revocation must still be exercised by the product and gateway tests.

Each case has an eight-second default deadline including setup and pagination. The shared reader limits a page to 4 MiB, one traversal to ten pages and 2,000 raw names. The independent release gate uses the stricter manifest maximum of 500 names, a 2 MiB combined listing and 64 KiB per definition. Unique names identify each tool, page order is irrelevant and any discrepancy fails the comparison. The handler must respect cancellation. The suite cannot terminate arbitrary in-process code. Keep CI sandboxing and an overall job timeout.

The report records aggregate observations, a digest of the reviewed listing in local-name order, the registration binding and per-case digests of observed name sets. A successful observation means the expected set matched exactly. Evidence is local to this build and these fixtures. The checks neither execute the tools nor prove deployment identity. Keep the source listing in the controlled review record. Do not use an observed listing to automatically regenerate expectations.

## Implementation

- [Runner](../../packages/conformance/src/mcp-discovery.ts), [temporary issuer](../../packages/conformance/src/issuer.ts), [transport](../../packages/sdk/src/mcp-downstream.ts) and [existing product adapter](../../packages/sdk/src/mcp-context.ts).
- [Product instructions](../specs/mcp-product-guide.md#exercise-the-handler-locally), [runner tests](../../packages/conformance/test/mcp-discovery.test.ts) and [built-in fixture matrix](../../e2e/test/mcp-discovery.test.ts).
