# 0239 Live product inventory

29 December 2026. Related to [search windows](../specs/mcp-gateway.md#ranked-search-across-windows), [signed capacity](0237-mcp-signed-capacity.md) and [private directory transfer](0235-mcp-private-directory.md).

A host reviewing its connection can need every visible tool name and effect. Ranked search discards lower-ranked results, and native menus carry schemas and omit some names. In the signed capacity fixture, walking 10,049 product tools 100 at a time would already require at least 101 full-sized menu requests if all fit. The SDK's normal menu budget is 32 pages.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1737 | Offer an opt-in host projection through stateless `admetos_search` metadata. | Existing models and plugins keep their small menu. A supporting host can verify a closed, versioned response. |
| D1738 | Require an enterprise gateway, reviewed definitions and paged Accounts. | A compatibility adapter cannot establish the full contract. |
| D1739 | Accept only an optional effect and a cursor. | Ranking, query, app, schemas, budgets and action fields have different meanings. Reject all combinations instead of guessing intent. |
| D1740 | Refuse inventory controls on other operations and force credential delivery off. | An inventory request must never fall through to execution. |
| D1741 | Keep the authenticated caller, rate charge, permission intersection and read-only profiles. | Discovery confers no wider authority. A guarded connection can inspect its own selection without spending it. |
| D1742 | Use a fresh signed listing for each candidate product in each walk. | Local visibility can change under a stable grant. Avoid retained and in-flight metadata reuse, even across simultaneous inventories. |
| D1743 | Skip formatting and hashing metadata cache keys on that path. | A fresh request already carries independent isolation. Issuer grants and live definition checks remain mandatory. |
| D1744 | Keep a single ordinary discovery window and deadline per request. | Bounds fan-out, memory and load. A client can stop between windows. |
| D1745 | Return sorted canonical local names and declared effects grouped by product. | Preserves dotted and long names, including those without native spellings. There are no duplicate product prefixes on the wire. |
| D1746 | Put the list in result metadata. Limit model-visible output to a structured summary and matching text. | Hosts need identifiers. Agents usually need a few relevant tools. Metadata still belongs to the requesting user and needs protection. |
| D1747 | Exclude core wrappers, schemas, descriptions, scopes, approval details and credentials. | Minimize exposure. Exact inspection remains necessary for a chosen operation. |
| D1748 | Mark each position with the caller context and filter. Reauthorize on every request. | A cursor is a public lower bound. It can survive a removed anchor and cannot freeze old permissions. |
| D1749 | Validate the entire frame, exact echoes, counts, effects, ordering and strictly increasing continuations. | Any disagreement can conceal missing, duplicated or substituted entries. |
| D1750 | Follow empty nonterminal windows. | Effect filtering and local checks can make a particular slice empty. |
| D1751 | Reject a page on a product outage, timeout or definition failure. | Publishing the remaining subset could turn a temporary outage into an apparent removal. |
| D1752 | Discard partial walks in the SDK on error, cancellation or exhaustion. | A consumer gets all completed windows or an exception. The result is still a sequence of observations over time. |
| D1753 | Keep per-response, aggregate, window and tool ceilings. | A compact frame can still grow without bound. Charge actual body bytes while streaming, including whitespace. |
| D1754 | Verify ordinary tokens, scoped keys, agent selections and proof-bound OAuth sessions. | Reuse existing host authentication and cancellation paths. Require explicit support and fail on missing metadata. |
| D1755 | Reconcile every role and effect against the independent manifest inventory. | Exercise both inclusion and exclusion. Also check time-varying grants, links, provider outages and ticket preservation. |
| D1756 | Measure full walks in the same synthetic shapes as search. | Keep the distinction between transfer cost and product work. A complete fresh walk costs more downstream than a warm search. |

See [the wire contract](../specs/mcp-gateway.md#live-product-inventory), [SDK usage](../../packages/sdk/README.md#enumerate-visible-product-tools) and [tests](../testing/mcp-evidence.md#host-inventory).
