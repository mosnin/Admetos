# 0114 Record and upgrade a reviewed product

Branch decision, 27 December 2026. Extends [0105](0105-mcp-registry.md) and [0113](0113-mcp-read-bindings.md).

A pilot can grow into a larger service. Its visible tool descriptions might remain identical when its agent permissions change. The operator needs to connect the review of the proposed release to the exact prior release while preserving unrelated work.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D177 | Record a separate identity for the full source manifest, reviewed registration, exact sorted listing and operator product row. | Extension-only, authority-only and description-only changes are distinguishable. Reordering manifest arrays changes the source identity. |
| D178 | Require the previous release id from an independent controlled record and reproduce the prior row before preparing an upgrade. | A changed baseline stops the proposal. An id is a digest. Its trust depends on provenance and review of the stored value. |
| D179 | Preserve product id, endpoint, protocol, transport, order and every other row. Retain a disabled state. | An upgrade cannot activate a product or introduce egress. Endpoint moves, transport changes and removals use separate operator procedures. |
| D180 | Compare registration and wire changes separately, including full provider input schemas. Stop if an existing provider exception would change. | A limited runtime digest may intentionally allow provider variation. The release id still covers the exact fixture, including those inputs. |
| D181 | Emit an exclusive new local proposal, whole-registry base and candidate digests and the new record. Make no grant, installation, approval or network call. | Independent product releases can advance concurrently. Before promotion the operator must still compare the whole current registry with the reviewed base and rebase any conflict. |

## Identity and verification

The format is `admetos.mcp-release/v1`. The [implementation](../../packages/conformance/src/mcp-release.ts) computes `releaseId` over the canonical JSON object containing `format`, `app`, `transport`, `manifestDigest`, `registeredBinding`, `listingDigest` and `entryDigest`. Object field order has no effect. The manifest digest includes all fields and array order. The listing digest uses the exact tool objects sorted by local name. The entry includes transport, destination, exception bits and the ordered, reviewed metadata digests. The registration covers the server's namespace, URL, protocol, scopes, agent ceiling and declarations. All digests use SHA-256. None authenticates the reviewer or the production state.

The [proposal tests](../../packages/conformance/test/mcp-stage.test.ts) exercise all transports, mismatched previous files, stale identifiers, independent edits, changes to access with identical tool schemas, hidden provider input changes and exclusive file creation. The [product test](../../e2e/test/mcp-listings.test.ts) reproduces records for all eight services and compares their registration and listing identities with the signed discovery fixture record. The [procedure](../specs/mcp-product-guide.md#upgrade-an-existing-product) covers independent review and recovery.
