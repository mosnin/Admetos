# 0202 Verify the same approved read across Python and TypeScript

29 December 2026. Applies to the [ASGI package](../../integrations/mcp/python/README.md#ticket-requirements), [product contract](../specs/mcp-product-guide.md#require-read-tickets) and [rehearsal](../testing/mcp-evidence.md#python-ticket-checks).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1106 | Add optional `read_ticket` to the frozen Python `Read`. | Keeps existing unguarded services compatible. Reject unknown values at definition time. |
| D1107 | Export `readTicket` on the declaration and include every minimum in the signed list namespace for guarded products. | Installation and review see the same policy. Public tool schemas stay stable. Even a change to a hidden sibling requires a new matching list. |
| D1108 | Refuse to start a guarded ASGI route without a callable redemption adapter. | A deployment error should surface before processing traffic. Durable behavior needs a separate test. |
| D1109 | Check the minimum before the record lookup. Apply a ticket only after live application authorization. | Keeps unqualified calls out of the domain. The issuer can still spend a grant on a local rejection. |
| D1110 | Permit exact agents only through the signed Govern exchange. Reject raw run claims and misplaced markers. | The product sees one audience and one approved read. A person key can never serve as an agent approval. |
| D1111 | Distinguish JSON `true`, the string `"once"` and the number `1` by type. | Numeric equality with a Python Boolean is insufficient to verify the exact class of approval. |
| D1112 | Bind the original argument digest and the current request, including its receipt, independently. | A new signed call cannot change the authorized record. A receipt taken from another request cannot authorize this call. |
| D1113 | Keep shared ticket identity and expiry compatible across runtime replacements. | A rolling migration cannot reset committed claims. This requires one primary that preserves commits across failure. |
| D1114 | Offer `verify_read_redemptions` with the same reports as the TypeScript fixture. | A product owner can exercise an asynchronous implementation against an isolated database. The check writes real rows and confers no deployment approval. |
| D1115 | Use the strongest ticket minimum and a person-only ACL in the Notes example. | The sample now requires an explicit store. Existing callers of the example builder must supply `redeem`. |
| D1116 | Recheck the same signed fixtures on both runtimes and retain a digest of their ordered decisions. | Detects disagreement even when aggregate accept counts are equal. The bounded classes do not model every possible token. |
| D1117 | Test committed claims across Node and Python in both directions and retry after a fresh process starts. | A matching schema alone would miss differences in ticket identity or commit behavior. A local file cannot establish production failover safety. |

## Rollout

Use the [product sequence](../specs/mcp-product-guide.md#require-read-tickets) and [store checks](../runbooks/mcp.md#single-use-read-rollout). Keep routes paused while incompatible issuers or adapters are reachable. Restore the matching definition, product code, signed-list version and ledger together. Keep exact approvals disabled if any runtime or store fails conformance.
