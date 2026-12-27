# 0096 A review record for built-in product discovery

Branch decision, 27 December 2026. Extends [0092](0092-mcp-product-discovery.md). The configured handler and the product's listing exporter often share rendering code. A change to that code could alter both at once. A generated inventory alone also misses a change confined to an argument, description or output schema.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D96 | Pin the registration digest, entire product listing, individual definitions and signed-case results in a versioned source record. | A review can locate the affected products, actor grants and local tool names even when all code paths agree on a new schema. Digests require the actual manifests and listings to interpret. |
| D97 | Generate a separate candidate after all product cases pass. Existing records remain untouched. Require the normal tests to match the tracked record. | One local command prepares a diff. A human decides whether to accept it. CI never promotes an observation. |
| D98 | Keep source discovery evidence outside runtime authorization. | Dynamic connection, role and scope state can narrow actual listings. A passing fixture cannot grant access, attest a deployed service or approve an update to a user's selection. |

## Checks

The [fixture](../../e2e/test/mcp-discovery.test.ts) checks that every configured product has a local signed handler test. It extracts the complete JSON value of each tool and computes the same canonical digest used by the SDK. Products, definition keys and the combined listing use stable name order. Case order, scopes, roles, result sets, counts and page counts are intentional. No token, issuer key, database id, provider credential or execution result belongs in the [record](../../integrations/mcp/discovery.lock.json).

The file is a change detector. It is neither an approval signature nor a replacement for an independent listing from the owner. Protect the review branch with required checks and owner review. Review the [update procedure](../specs/mcp-product-guide.md#review-changes-to-a-built-in-product) before accepting a diff. Check the actual schema, behavior, effect and policy, including a description-only change that could affect an agent's decision. Dynamic external schemas require their own owner process.
