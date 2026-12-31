# 0247 Authorize a single record by its signed ID

31 December 2026. Extends the [TypeScript adapter](0213-mcp-record-lookup.md) and [Python adapter](0243-mcp-python-local-reads.md). Many products can check a current account and assignment in one statement. Giving an identity service every argument of a read expands the data it can see. Fetching the result during that check puts private data ahead of ticket redemption.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1836 | Opt in by naming a required string field per read. | A stable ID has one unambiguous projection. A multi-object read still needs product-specific authorization. No change to tool declarations or protocol. |
| D1837 | Compare the exact signed scalar with the parsed value before lookup. | Trimming, case folding, coercion and implicit defaults cannot redirect a request. Products that accept aliases must select their canonical wire form. |
| D1838 | Give a dedicated resolver the key, tool and record ID. | The authorization query can use one snapshot without access to other options, credentials or result payloads. Each product owns the mapping and must suppress sensitive logs. |
| D1839 | Reject a missing or unused resolver at startup. Deny a missing row without a second attempt. | A product cannot turn a failed assignment into a workspace grant through fallback. Keep the identity resolver for pages and other operations. |
| D1840 | Require a role minimum on the joined result. | The authenticated person and local membership must both meet it. Agents need separate assignments. A local policy callback still checks other conditions. |
| D1841 | Keep the ticket claim between the authorization and the projection. | An unauthorized attempt cannot consume a ticket through this path. Once a claim has committed, a subsequent denial, timeout or lost response cannot refund it. |
| D1842 | Read the same ID and minimum again with the current source and projected fields. | A fresh, authorized row under a changed grant or threshold must start again. This costs a second product read. A revision change also invalidates a restored permission. |
| D1843 | Use request-local state only. | The optimization removes a database round trip in the common case without a permission cache, cross-request coordination or dependence on replica affinity. |

## Bounds and assumptions

Let signed and local roles be `s` and `l` in the ordered set {member, admin, owner}. For a record threshold `r`, the condition `min(s, l) >= r` equals the conjunction `s >= r` and `l >= r`. The number of admitting triples before any other restriction is `3² + 2² + 1² = 14` out of 27. Exact tool role sets remain separate tests. Agents lie outside that order.

For one tool backed by separate membership and record checks, a successful call needs two admission reads and one data read. A joined resolver and a purely local policy callback use one admission read and one data read. With a separate ticket statement the count falls from four to three. This is a count of application statements. It excludes the gateway, key retrieval, transaction protocol, driver calls and any additional checks required by the product. Measure actual plans and tail latency on the intended primary.

Each operation must use one current authority. The product must prove uniqueness, update revisions in the same transaction as changes, recheck access at projection and derive every proof field from the current row. A dishonest projection, delayed lifecycle update or stale replica can defeat that contract. A completed response cannot be recalled.

## Verification and rollback

See [the signed tests](../testing/mcp-evidence.md#single-record-lookups) and [integration guide](../specs/mcp-local.md#look-up-one-record-by-id). To roll back, restore the explicit separate assignment check and its tests before removing the record field, joined resolver and extra source coordinates together. Retain the final query, grant revisions and durable ticket ledger. Do not enable a route that cannot enforce its declared ticket requirement.
