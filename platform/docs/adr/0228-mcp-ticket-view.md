# 0228 Displaying a ticket check

29 December 2026. Accepted as an extension to the [isolated search view](0127-mcp-search-view.md). Applies only where a host renders the optional directory resource.

A checked read can have a schema while its ticket is unavailable. A plan can also fail because of a missing required group or route. The display should tell a person what was actually established, without implying that a check reserves access.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1551 | Show a ticket summary only for versions 3 and 4. Keep the existing checks for the first two versions. | A complete schema result alone says nothing about ticket coverage. |
| D1552 | Keep ticket rows in request order. Display only the requested names, product identifiers, schema states and fixed help. | A per-row “Listed” describes a schema. The page-level statement is separate. Suppress schema fields, individual spend, guards and balances. |
| D1553 | Treat the outcome as a statement about the full selection at check time. Keep it unchanged during filtering or paging. | A visible subset cannot establish a fresh decision or become an independently authorized operation. |
| D1554 | For version 3 distinguish missing schemas, unavailable groups, partial groups, used tickets, shared shortages and unmetered reads. Reject any inconsistent decision. | Public fields support these distinctions. Do not attribute a missing schema to a particular permission or product. |
| D1555 | For version 4 report a negative whole-plan answer generically, except for missing schemas or an unmetered connection. | A supported route is also necessary. A negative bit alone does not establish who used a ticket or why the check failed. |
| D1556 | Share the credential prefix list with contracts. Compare the small [display validator](../../apps/mcp/src/view-tickets.ts) to both wire validators offline. | One prefix source stays current. The browser only needs a bounded projection. Full contract validation and authority checks remain the host and gateway's job. |
| D1557 | Bundle only the three reviewed sources using the pinned build tool. Hash the final script, style and page. | Preserve the 24 KiB cap and self-contained resource. Rebuild and refresh both surface snapshots after any input or compiler change. The compiler is a build dependency. |
| D1558 | Clear all prior labels on new input, rejected data, cancellation and teardown. Retain the original empty network and resource allowlists. | An invalid or interrupted result must not leave an earlier positive result on screen. A trusted sandbox and host are still required. |

## Verification and rollback

Run the [contract and browser checks](../testing/mcp-evidence.md#ticket-display). For a renderer or protocol issue follow [search display rollout](../runbooks/mcp.md#search-display-rollout). Turning the view off leaves the text and structured paths intact. Hosts can retain earlier results, including the original structured content. A display cannot revoke them.
