# 0223 Required ticket groups

29 December 2026. Accepted for the issuer, private gateway, trusted hosts and local receipt tools.

The [request condition](0222-mcp-ticket-plans.md) lets a host decide whether tickets can be debited separately. A person can now require this restriction for a particular approval. Govern can require it for an agent run. The restriction concerns which grants Accounts may issue. Even with all grants issued, either the host or a product can withhold, lose or reject an individual request or result.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1464 | Make “Require all tickets in one request” optional and off by default. | Existing independent approvals stay independent. A reader who needs all results delivered together must decline the operation. |
| D1465 | Support one set of two or three exact, one-use tool grants. | The reviewed set fits one gateway group. A pooled balance can pay for repeated members. A larger list needs multiple independent decisions. |
| D1466 | Express the restriction as `issueTogether: true` in the strict fixed-input commitment. | The same commitment travels with a key, task or delegated agent. Old strict decoders refuse this form. No false, inferred or ignored option is valid. |
| D1467 | Preserve the established, per-tool input proof with the same nonce for the approval. | A product verifies one request. It receives no sibling identifiers, payloads or new responsibility. |
| D1468 | Bind the option to the full review and resulting authority. | A change between review and confirmation requires fresh review. An agent host verifies the returned run digest including the requirement. |
| D1469 | Keep the authority immutable. | Review a new key, consent or run for a different set. An OAuth refresh or later sign-in cannot relax the requirement or reset tickets. |
| D1470 | Apply [0042](../../apps/accounts/migrations/0042_mcp_issue_together.sql) without rewriting approvals or counters. | Preserve prior grants. Check the new field and bounds in the key and OAuth approval writers. Accounts still performs schema validation and all read admission checks. |
| D1471 | Require `requireAllTickets: true` from the host. | Presence of all names cannot establish that the host accepted a complete debit. An ordinary group or single call remains ineligible. |
| D1472 | Prove coverage in the common issuer slot selection. | A distinct authorized slot per requested position, with matching total count, suffices. This is independent of permutation and covers key, OAuth and agent paths. |
| D1473 | Retain the live principal, workspace, product, scope, proof and policy checks. | The option only reduces authority. The same checks are needed after a successful preview. |
| D1474 | Reuse the single guarded issuer statement and transaction for all slots and success events. | Contenders share the existing ledger. No new network round trip, lease, distributed lock or release operation. |
| D1475 | Project `requiredGroup` only for constrained approvals. | Return the width only after every required name is visible. A subset gets `"incomplete"` and cannot be prepared. Keep missing names, ticket positions and proofs private. |
| D1476 | Report `groupUnavailable: true` on a complete required set whose route cannot honor it. | A well-funded set cannot use a gateway without private group issuance. Discovery and dispatch check the same configuration. |
| D1477 | Require a fitting version 3 observation before preparing a ticket plan. | The TypeScript SDK stops on incomplete groups or missing service, and carries the required width to the frozen preview. It never falls back to individual grants. |
| D1478 | Keep mandatory grouping distinct from the optional whole-group operation. | Discovery for an ordinary credential does not promise a stored restriction. Clients must preserve any stricter request of their own. |
| D1479 | Warn in key creation, OAuth consent, repeat sign-in, permission review and agent instructions. | An issuer debit is final even when delivery is partial. The UI works without client-side script. |
| D1480 | Check the original requirement with the exact list, arguments and independent audit fingerprint. | A receipt for independently spendable tickets cannot pass a grouped expectation or vice versa. Historical evidence cannot prove current access. |
| D1481 | Treat loss of the requirement or of a required companion as possible expansion. | A subset can newly admit a stand-alone debit. Compare the actual selected names even when the count narrows. |
| D1482 | Mark each issued slot in the issuer audit. | Owners can reconcile successful debits separately from product redemptions. Avoid introducing raw arguments or an additional group identifier. |
| D1483 | Keep hosts from retrying, splitting or refunding after an uncertain response. | A lost reply can follow a committed debit. The owner needs issuer and product evidence for the original operation. |
| D1484 | Verify all admission shapes, visibility projections, script-free screens and competing compiled Workers. | Finite checks validate the bounded rule. Remote deployment consistency, client behavior and product outcomes need site-specific review. |

## Coverage argument

Let `S` be the committed slot set of size `k ∈ {2,3}`. For each authorized request position, the issuer maps the app, nonce and per-input digest to a member of `S`. It rejects a partial map and keeps at most one occurrence of each slot. Requiring `k` accepted distinct slots and exactly as many submitted positions therefore gives a bijection onto `S`. The caller supplies neither a position in `S` nor a mask. The request must also explicitly demand one debit. No membership check can substitute for the guarded ledger write.

The extra comparisons are constant time at this bound. The common slot lookup scans at most `k` hashes per position. A full group has at most nine hash comparisons. This bound excludes validation, hashing, I/O, contention and downstream work.

[Owner guide](../specs/mcp-permissions.md#require-all-tickets-in-one-request) · [Wire behavior](../specs/mcp-gateway.md#required-ticket-groups) · [Rollout](../runbooks/mcp.md#required-ticket-group-rollout) · [Evidence](../testing/mcp-evidence.md#required-ticket-groups)
