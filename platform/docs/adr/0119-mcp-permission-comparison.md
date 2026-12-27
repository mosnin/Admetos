# 0119 Compare complete MCP permission settings

Branch decision, 27 December 2026. Builds on [mandatory selections](0106-mcp-key-selection.md) and [private receipts](0117-mcp-revision-receipts.md).

A user can edit one page of an installed catalog. A reviewer can hold two private revisions of the same rule. A count of tools on either page cannot tell them whether the change allows more. Replacing a reviewed registration or product binding can keep the count constant. Selecting a single tool on a previously inheriting key can satisfy an enrollment requirement for the first time.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D202 | Compare the entire saved setting with the proposed setting in both Accounts editors. Keep the page-specific preview. | Review all settings without enumerating other users, live installations or additional pages. The summary exposes categories only. The visible tool list still shows the actionable detail. |
| D203 | Compare two directions of inclusion across times, enrollment states, connection classes, OAuth registrations, graph access and signed app selections. | An apparent reduction can allow something new. Changed pins count both ways. Over-approximating possible contexts can produce a warning even if the current workspace denies the action. |
| D204 | Use one pure implementation for Accounts, the offline client builder and the conformance package. Compare names and scopes at each app separately. | Expected linear time and linear working memory in the two saved rules using maps and sets. No product of tool and scope counts. No cache of customer rules. |
| D205 | Match each private file to its own independently obtained audit fingerprint before parsing. Check canonical encoding, schema, size, workspace, target tuple, revision order and nonce separation. | A digest confirms a byte match to the supplied value. Reviewers still need an independent source and the underlying approval. A later revision can be valid even when one is missing in between. |
| D206 | Report aggregates and possible changes. Warn on gaps. Offer a stricter offline exit check that requires adjacent revisions with no possible expansion. | A reviewer can reject incomplete evidence without exposing client IDs, tool names, pins, timestamps or nonces in the report. A passing check cannot authorize a write. |

## Model and limits

Represent one rule as a set of abstract requests. A request has an instant, a connection including its registration if available, an enrollment context and either graph access or a product tuple (app, binding, tool, scope). Treat all other independent constraints as fixed during a comparison.

- Off, a custom setting with no app and no graph, and a workspace that disables every route all represent the empty set.
- For a parent the enrollment coordinate is whether the individual selection exists. For an individual the coordinate is whether an enclosing rule or key requires that selection. Only a custom individual setting satisfies the latter. This distinction makes the comparison valid even when a parent changes later.
- Time runs up to the exclusive deadline or indefinitely. Compare intervals over all times. An old deadline can therefore affect the result even after expiry.
- Unmanaged clients admit unspecified connection types at this layer. Managed settings filter the three explicit switches and either all eligible OAuth clients or the exact registered ID and callback fingerprint pairs. Missing connection context is denied under management.
- Inherit covers graph and the entire product universe, including future apps. A custom setting has an independent graph bit. At each selected app it allows one binding and a rectangle of tool names and scopes. A nonempty rectangle is contained in another exactly when both component sets are contained and the binding matches.

For two nonempty rules, test every component of the later rule for inclusion in the earlier one. For each app, compare only the matching app. Repeat with the operands exchanged. Passing both directions means equivalent limits. Passing only the first means narrower. Passing only the second means broader. Failing both means a mixed change. Inactive choices can differ under equivalent limits. Any possible widening deserves review.

This order compares potential single-rule limits. It deliberately admits hypothetical settings, times and declarations. A particular app can require several scopes together, constrain actors or refuse a request. The live chain combines other rules, issued credentials, installation approval, membership, policy and record checks. The comparison cannot establish the effective access of any principal or prove that intervening revisions were safe.

## Evidence

- [Comparator](../../packages/contracts/src/mcp-comparison.ts), [independent finite enumeration](../../packages/contracts/test/mcp-comparison.test.ts) and [measurement record](../testing/mcp-evidence.md#comparing-saved-rules).
- [Offline verification](../../packages/conformance/src/mcp-receipts.ts), [CLI and file cases](../../packages/conformance/test/mcp-receipts.test.ts) and [browser checks](../../integrations/mcp/test/console.test.mjs).
- [User guide](../specs/mcp-permissions.md#compare-two-saved-revisions) and [release checks](../runbooks/mcp.md#receipt-rollout).
