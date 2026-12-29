# 0229 Concurrent ticket inspections

29 December 2026. Extends [ticket inspections](0226-mcp-ticket-snapshot.md) for gateways with reusable metadata and private resolution enabled.

A cold ticket inspection can ask Accounts to sign listing grants at the same time it checks current authority. While that reply is in transit, several more requests may see a cold catalog. The later product listing cache can merge their work but the issuer has already signed each set. A held-response test reproduced eight authorizations and eight early resolutions for two product listings. The [local Worker comparison](../testing/mcp-evidence.md#simultaneous-ticket-checks) measures the extra signatures.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1559 | Keep each credential check, live directory decision, deadline, nonce and response independent. | A competitor can spend a ticket while a prior positive answer is in transit. |
| D1560 | Use only the existing verified metadata partition and the exact sorted selection to recognize an overlap. | Reordering the same names cannot defeat the hint. A different grant, credential partition or selection has its own path. The inspection widths separate the two protocols. |
| D1561 | Mark a cold check before its private combined issuer request. Release it after the listing attempt in a finalizer, including on failure. | This covers the gap before the ordinary cache can see an in-progress listing. |
| D1562 | Bound the per-isolate map at 64 markers, each with the inspection's absolute end time. Discard expired entries under pressure. | No timer or cross-region coordination. Under saturation a caller can still take the ordinary directory path. |
| D1563 | Release by identity and keep only the key and expiration in the map. | A delayed finalizer cannot erase a newer marker. No bearer, delegated grant, response, waiter, policy or balance is kept there. |
| D1564 | Skip early signing on overlap. Never wait for that earlier inspection. | The later request may reach the product first. That can cost one additional set of signed listings and an extra exchange. |
| D1565 | Allow the original listing cache to serve metadata only after fresh authorization and a matching listing key. | The scheduling hint has no access to listings and cannot supply or deny a result. |
| D1566 | Preserve ordinary behavior for confirmation, changes, calls, disabled reuse and selections containing a reviewed dynamic provider. | No marker can substitute for fresh deployment or product checks. |
| D1567 | Preserve per-request listing checks on grants carrying a product ticket requirement. | Those are detected from the current directory. A follower may need an extra issuer exchange. There is no static reuse bound for such products. |
| D1568 | Test different selectors, identity changes, independent requests, held responses, a competing debit and a failed issuer request. | Counting calls alone would miss a stale budget reuse or a dependency on the first caller. |
| D1569 | Keep the controlled issuer example separate from the real compiled bursts. Count the signed listings in the issuer audit, including unused signatures. | One product call can hide many issuer grants. Neither signing nor listing is a read ticket debit. |
| D1570 | Keep the earlier three runs and require distinct trial formats for both revisions. Use a contemporaneous ordinary control in each process. | Avoid inspecting only the most favorable worker schedule. No two code revisions execute in the same process. |
| D1571 | Model one static product and count all labeled orders through eight requests. | An abstract single listing can establish an upper bound under an explicit lifetime assumption. It cannot predict which schedule a Worker will choose. |
| D1572 | Separate the goals of reducing signatures and minimizing round trips. | A later request can incur a directory plus a separate exchange. Sites with no interest in early signing can retain ordinary directory checks. |
| D1573 | Keep the existing deployment switches and the authenticated listing protocol. | No new grants, bindings, schema changes or recovery path. Roll back a problematic optimization by disabling early resolution. |

## Bound for one isolate

Assume an initially cold product with a static, approved listing for one identical authority and selection. All requests succeed. The marker has capacity and the first pending or completed listing remains usable until all requests reach it. No timeout, eviction, provider, product link, failure, token refresh or policy change occurs. Measure a start at scheduling admission and a finish at the product cache, where a request may still need to load the actual listing.

Let `j` requests arrive before the first finish. Uncoordinated early resolution signs `j` grants. With the marker, only the first arrival can ask for early signing. If it finishes first, everyone else joins a pending or completed listing. Otherwise one ordinary follower starts the listing and the remaining callers reuse it. The cost per product is one or two. It never exceeds `j`. Replicating this argument for `k` eligible products gives a bound of `2k` if all the assumptions hold per product.

Two is necessary in the worst case for a method that keeps both immediate early signing and independent progress. Hold the first issued reply until another caller completes. The second caller cannot access that credential and requires a current signed listing. A strategy that always waits or that forgoes early signing changes the premise. The ordinary directory path can use one grant and a separate exchange.

For `n` labeled arrivals and their associated finishes there are `(2n)! / 2ⁿ` admissible event orders. Exactly `j` starts precede the first finish in

`j × n!/(n−j)! × (2n−j−1)! / 2^(n−j)`

orders. Choose and order the first `j` starts, choose one of these to finish, then arrange the remaining events with `n−j` start constraints. Only one of the `j` choices finishes the first arrival. The public [order test](../../apps/mcp/test/inspection-order.test.ts) fixes the arrival order and walks every finish by index, multiplying by `n!` for the labelings. The independent calculation uses the formula. Neither assigns probabilities to arrival orders.

## Operations

See [the rollout](../runbooks/mcp.md#ticket-plan-rollout). Inspect both latency and grant volumes on the target deployment. To stop early resolution, select `MCP_BATCH_DISCOVERY=on` for ordinary grouped metadata exchanges. Leave the ticket, permission, group and audit checks in place.
