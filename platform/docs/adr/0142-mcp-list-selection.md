# 0142 Bind product discovery to the user's exact names

Branch decision, 27 December 2026. Extends [request authority](0080-mcp-authority.md), [discovery review](../specs/mcp-product-guide.md#exercise-the-handler-locally), [roles](0134-mcp-product-audience.md) and [Python reads](0140-mcp-python-products.md).

An owner can have two tools with the same scope and select only one for a connection. The gateway already enforces that choice. The delegated product must be able to enforce it too, before it sends any schema or description to the gateway.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D327 | Issue `admetos_mcp_selection` inside the signed JWT for each current, explicitly declared list. Derive names from the same Accounts snapshot as the grant, in both ordinary and grouped exchange. | No contribution from host arguments or extra database request. The existing `admetos_mcp` permit stays strict. Older product implementations can still verify their original claim during rollout. |
| D328 | Index the complete reviewed local name set in ASCII order. Bind version, application and names through a domain-separated catalog digest. Never index by response order, qualified alias, principal or installation subset. | A reordered registration is harmless. A name change, addition or removal stops discovery until the issuer and product match. The separate installation and definition checks remain responsible for changes to existing names. |
| D329 | Use one bit per name in a canonical unpadded Base64url string. Reject unsupported versions, extraneous fields, count and digest mismatches, noncanonical or unused bits and empty grants. | Bounded by 63 bytes of raw bits for 500 names. The signed claim adds metadata, transport expansion and a small product-side check. A sparse selection may have a shorter variable-size representation. |
| D330 | Require the signed selection on delegated lists in both SDKs and the adapter for existing products. Intersect before application ACL checks when using the typed handlers. For existing providers filter returned definitions again. | The product can always deny. This requires an issuer-first upgrade. Direct application access has its own authentication path. List claims give no permission to call, check command status or query Events. |
| D331 | Cache only the static registration index and a completed digest per immutable namespace. Recheck name membership on each list page and retain gateway checks on every route. | Repeated pages can share indexing without sharing permissions. A previously issued list token is an upper bound until expiry. Live product permissions can narrow it sooner. |
| D332 | In conformance, first challenge independent role and scope filtering with the full catalog. Then apply two complementary signed subsets where possible and require explicit denials for missing and mismatched selections. | Exercises the same live handler and identity under different restrictions. Additional requests remain inside the fixture deadline. Existing reviewed definition and observation digests remain comparable. |

For a fixed namespace of size `n ≥ 2` there are `2ⁿ − 1` nonempty subsets. Any exact fixed-width code distinguishing them needs at least `n` bits, because `2ⁿ⁻¹ < 2ⁿ − 1`. One bit per position meets that bound before the final byte padding. We also use one bit in the trivial one-name case. This argument covers the selection information alone. It does not optimize the full token or predict network performance.

See the [wire contract](../specs/mcp-gateway.md#signed-product-list-selection), [codec](../../packages/contracts/src/mcp-list-selection.ts), [bounded evidence](../testing/mcp-evidence.md#signed-product-list-selection) and [rollout procedure](../runbooks/mcp.md#signed-product-list-selection).
