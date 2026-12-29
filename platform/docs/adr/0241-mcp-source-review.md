# 0241 Check a changed product before adoption

29 December 2026. Extends [product worksheets](0091-mcp-worksheets.md). See [operator instructions](../../packages/conformance/README.md#compare-source-revisions-before-adoption).

A service owner can change registration, scope requests and tool declarations during a migration. The earlier worksheet then fails its source check. Reviewers need to identify the changes even when neither revision qualifies for a release.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1773 | Compare two complete sources for one product id. | A worksheet omits fields such as destinations, output trust and extension data. A cross-product comparison would suggest continuity of ownership. |
| D1774 | Check both canonical source ids in order. | An independent reference selects the intended pair. Review commit ancestry, deployment and file provenance separately. |
| D1775 | Accept legacy manifests when the base and worksheet validators both pass. | Owners can review a migration before the first signed release. Existing release requirements remain in force. |
| D1776 | Reject repeated JSON object members in local conformance inputs. | A parser could silently retain a later value even under an escaped spelling. Require unambiguous files for planning, comparison, listing and preparation. |
| D1777 | Count every requested app scope and the agent ceiling separately. | A person-only scope can change while the agent ceiling and MCP names remain identical. Count each distinct scope once per side. |
| D1778 | Compare raw authentication, registration and MCP fields alongside normalized sets. | A changed callback, reordered scope array or additional extension requires review, even with an empty scope difference. |
| D1779 | Join on exact product names and compare the common sequence separately. | Inserting a tool should leave the order indicator quiet when existing names retain their relative order. A rename counts as removal and addition. |
| D1780 | Use the policy schema for known field names. Collect all other differences under extensions. | The report includes changes to tickets, actors, credential flags, compensation and output classification. No extension name or value comes from the report's field vocabulary. |
| D1781 | Print only counts and flags. Save the detailed report only to an explicit, exclusive private file. | CI can check for drift without publishing addresses, scopes, tool names or pins in its stdout. Arguments and local files still need protection. |
| D1782 | Keep equality as the only automatic acceptance check. | Interpreting a change as safe requires reviewing the handler, listing, installation, domain authorization and deployment. |
| D1783 | Require a fresh worksheet after any source change. | This comparison cannot release, install, grant or carry over owner decisions. |
| D1784 | Keep the review offline and bound each source at 4 MiB and 500 tools. | No repository credentials, manifest URLs or issuer queries enter the service. Two disjoint sets produce at most 1,000 changes. |

## Verification and limits

Run `pnpm mcp:verify:sources`. The [test](../../packages/conformance/test/mcp-sources.test.ts) covers malformed and cross-product pairs, links, output collisions, boundary sizes and order changes. In the finite check, each of two optional scopes is absent, requested by the app or requested by the app and agent. Seven choices for a further declaration include absence, undecided access, person access, both ticket levels, a trust change and a write. Two existing names have two possible orders. This gives `3² × 7 × 2 = 126` states. The 15,876 directed pairs include 126 identities, 9,720 modifications to a retained declaration and 7,938 order changes. Each scope ceiling has 14,112 additions and removals combined. The test pins a digest of the ordered classifications as well as those totals.

The name join uses two maps and sorts at most the union of names. Canonical comparisons also sort object keys. Memory includes both parsed documents, indexes and the report. Canonical identity follows the platform's JSON value semantics. It ignores object-key order and formatting. Preserve the original bytes and trusted build pin for exact file checks. Matching declarations alone establish nothing about the server's implementation or current visibility.
