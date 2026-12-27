# 0122 Match the directory to the authenticated workspace

Branch decision, 27 December 2026. Extends [0084](0084-mcp-directory.md) and [0121](0121-mcp-directory-views.md).

The gateway has already verified the incoming principal and its workspace before looking up products. Accounts independently validates that bearer and includes the live organization on every directory response. Matching these two values catches a misplaced response before the gateway publishes even a product name.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D217 | Supply the verified organization ID and slug to each directory reader. The bearer alone continues to select the organization at Accounts. | Two direct comparisons. No additional JWT parse, query parameter, secret, signature or network round trip. The display name may change independently. |
| D218 | In the enterprise adapter, validate both coordinates on the envelope before interpreting any page, targeted grant or projection. | The same invariant covers empty pages, older full responses, compact browse views and filtered searches. A stale slug cannot match a renamed workspace. |
| D219 | Request and serve uncached private data. Discard the entire mismatched reply and fail with a generic, uncached availability error. | No cross-workspace identifiers, destinations or names appear in the error. Do not substitute a cached grant or contact a product. |
| D220 | Keep live principal, installation, exchange, product and object checks independent. | Organization equality cannot distinguish two callers in one organization or prove that a role, client or grant is current. This guard assumes the authenticated issuer transport and is no substitute for it. |

## Operating rule

A directory failure is unknown availability. Do not translate it into an empty search result, more permissions or a fallback to the unfiltered directory. Check the workspace and connected identity, the configured issuer binding and deployment versions. Investigate repeated generic catalog failures without logging bearer values or response bodies. A new attempt still needs fresh authority.

## Evidence

[Verified caller](../../apps/mcp/src/gateway.ts), [issuer adapter](../../apps/mcp/src/accounts.ts), [envelope tests](../../apps/mcp/test/issuer-directory.test.ts), [real Accounts and gateway integration](../../e2e/test/mcp-products.test.ts).
