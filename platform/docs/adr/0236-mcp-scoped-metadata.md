# 0236 Product-scoped metadata reuse

29 December 2026. Related to [private directory transfer](0235-mcp-private-directory.md), [the gateway contract](../specs/mcp-gateway.md#product-scoped-metadata-reuse) and [rollout](../runbooks/mcp.md#choose-products-for-metadata-reuse).

A tool can disappear from Connections when its owner removes a provider link. A signed workspace grant can remain unchanged across that event. A gateway that keeps descriptions for broad search may still show the tool until that entry expires. More generally, a product can depend on local conditions outside Accounts. Disabling reuse everywhere fixes this at the cost of opening every static product again.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1690 | Add a closed, versioned selection to the existing metadata setting. | An older gateway rejects an unknown value. A separate switch could be ignored during a mixed deployment. |
| D1691 | Restrict the selection to enterprise gateways with reviewed routes. | Public and compatibility deployments have no matching evidence of product behavior. |
| D1692 | Require one canonical encoding, bounded in bytes and product count. | Reviewers can compare exact settings without alternate representations, duplicate IDs or ambiguous keys. |
| D1693 | Require an active, privately bound service with a matching definition. | A suspended or unavailable product cannot retain a dormant permission. |
| D1694 | Exclude the entire product if any definition uses a provider schema or requires a read ticket. | The tool set is a product-level observation. Even one changing entry can affect visibility. |
| D1695 | Require the operator to review other local conditions as well. | Static schemas alone cannot certify stability of roles, resources or entitlements. |
| D1696 | Snapshot the selection at composition, with new apps omitted by default. | In-process edits cannot change behavior for a running deployment. |
| D1697 | Keep legacy strings with their original meanings and treat the empty selection as disabled. | Existing users keep their deployment choices. Operators can start from no reuse. |
| D1698 | Allow either a verified credential or an exact token as the subject partition. | A stable key can benefit across repeated redemptions. A token boundary is narrower. |
| D1699 | Also bind retained descriptions to the complete current product grant in either mode. | Editing tool grants without changing scopes or replacing a JWT must affect the next observation. |
| D1700 | Keep the Accounts lookup on every request. | The lookup checks current authority, installations and restrictions independently of the cached listing. |
| D1701 | Give each omitted product a distinct in-flight listing operation per request. | Overlapping searches can straddle a withdrawal. Sharing the first answer can show stale state. |
| D1702 | Do not retain handshakes or session secrets under the scoped setting. | The approved stateless products need none. |
| D1703 | Ignore early reuse hints for a selection that needs a live lookup. | Preparation cannot depend on another caller's pending response for that product. |
| D1704 | Continue charging deadline, capacity, response size and signing costs. | A burst of fresh listings can increase load. Saturation must leave unavailable entries unavailable. |
| D1705 | Cover native pagination, broad search and exact checks with the same selection. | Each mode can disclose current tool availability. |
| D1706 | Retain service checks at call time, including after a new listing. | Product state may change between a listing and dispatch, or an external host can keep an old copy. |
| D1707 | Validate in the target compiler, static preflight and runtime. Review changes and use `off` for rollback. | Operators need one explicit decision for the setting and actual routes together. |
| D1708 | Reproduce the finite selection matrix with real signed listings, same-token edits and product withdrawals. | Separates subject binding, product freshness and permission checks. |
| D1709 | Compare only equally fresh provider visibility on the compiled gateway. | Compare issuer work and host latency separately and include each order and process in the report. |

See [measurements and scope](../testing/mcp-evidence.md#scoped-metadata-reuse).
