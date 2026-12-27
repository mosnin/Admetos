# 0099 Pair installation and registration in one read

Branch decision, 27 December 2026. Updates D43 in [0084](0084-mcp-directory.md) for the MCP data path. Retains the [independent authority checks](0089-mcp-identities.md).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D108 | Select the installation pin and live web registration together. Project four columns from each table. | The pair comes from one database statement. Each block saves a second trip. Changes to the Accounts schema need migration and query plan tests. |
| D109 | Require exactly one web registration for the software id, even if a duplicate is disabled. | Row order cannot choose the client that receives a grant. The operator must reconcile ambiguous registrations. A native client for the same product is independent. |
| D110 | Page by scanned installations internally and by visible products externally. Supply exact candidate ids when available. | An empty block of disabled clients cannot end a scan early. The client sees no cursor pointing at an unauthorized installation. A sparse grant may require more than one statement. |
| D111 | Reuse the Zod validator for app metadata. Parse the current row on every access. | Recompiling the same validator per row wastes CPU. Caching a validation result would need an invalidation rule. |

## Query and correctness

The [directory](../../apps/accounts/src/mcp-directory.ts) uses the existing partial indexes for active installations with a review and for clients by software id and application type. For each installation, consider the first two matching web client rows in any order. A count of one returns that row's primary key. Zero or two returns no key. The scalar subquery therefore identifies a unique client regardless of row order or the number of additional matches. The left join requires the client to be enabled. A client without a valid registration, matching manifest id or reviewed destination contributes nothing. Apply the effective declarations, scope intersection, subject restrictions, deadlines, operator route, definitions and product authorization as usual.

[0107](0107-mcp-sparse.md) subsequently filters impossible rows before paging. The left join preserves exactly one internal position per scanned installation. For a fixed database the keyset moves strictly forward in binary app id order. For a public page of size `p` a full dense block of `p + 1` rows is sufficient to detect continuation. For sparse projections, advance past every full block until the extra visible result or the end. For a fixed set of candidate ids, read only those ids. SQL parameters stay below the D1 limit even for an 80-id block. The unpaged compatibility route reads up to 80 installations per statement. The public gateway and permission editor normally ask for 25 and 13 respectively, including the position used to detect continuation.

A single statement captures the pair. The gateway does multiple reads and a person can change permissions between them. This optimization does not turn the whole request, a series of pages or a downstream action into a transaction.

## Verification

[Scale tests](../../apps/accounts/test/mcp-scale.test.ts) check index use, column minimization, the 1,000-row traversal, a late single candidate, disabled and duplicate registrations, a native client, a completely hidden block and edited grants. [Issuer tests](../../apps/accounts/test/mcp.test.ts) cap total statement counts for OAuth, an access key and an agent. Compare [installation measurements](../testing/mcp-evidence.md#installation-count) and [issuer counts](../testing/mcp-evidence.md#identity-and-issuer-work) with a representative database at rollout.

If a product disappears, confirm the owning web registration through the operator's approved inventory. Suspend ambiguous routes until the owner has reconciled their identity and approvals. Preserve existing decisions and audit data.
