# 0240 Compare visible tools

29 December 2026. Builds on [live inventory](0239-mcp-host-inventory.md) and [OAuth clients](0132-mcp-oauth-hosts.md).

An operator editing access needs to see which tools are actually discoverable from one connection. The local host knows both the verified identity and the profile used to enroll that connection. It can compare two observations without creating a history of tool names in the gateway.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1757 | Provide a standard desktop command and an OAuth SDK method. | The host verifies the identity it is comparing. There is no model tool for opening a file, launching consent or writing a baseline. |
| D1758 | Keep the ticket-only distribution separate. | A file can further restrict this distribution to specific names. A broad comparison could exceed that local selection. |
| D1759 | Use the approved SHA-256 of the standard registration profile. | File edits, a changed client, another address and a different scope request require a new baseline. |
| D1760 | Pin the prior file independently. | Two private files side by side do not by themselves establish which version a reviewer approved. |
| D1761 | Require owner-private regular files, exact bytes and one link on the desktop path. | Avoid ambiguous encodings and accidentally shared copies. Windows operators must check their folder access control lists. |
| D1762 | Bind a comparison to issuer, client, gateway address, organization, subject and profile using a random salt. | Compare the verified person across renewed authorizations. Keep identifiers and credentials out of the file. This digest offers consistency, with no promise of anonymity. |
| D1763 | Exclude changing scopes, roles and grant identifiers from that identity comparison. | An access change is a reason to compare. Validate each new grant independently. |
| D1764 | Require the same effect filter and one canonical compact encoding. | A different subset could create apparent removals. Reject duplicate keys, reordered names and unsupported fields. |
| D1765 | Reuse the complete inventory walk with its default limits. | The SDK cannot produce a comparison from an incomplete prefix. |
| D1766 | Use one merge over product and local name order. | Deterministic additions, removals and effect changes take linear time in the two observations. |
| D1767 | Emit counts by default and names only in a newly requested private directory. | A terminal transcript should not become a tool directory. |
| D1768 | Let the user opt into exit status 2 for changes. | Automation can distinguish a completed comparison with differences from a failure. No command widens authority or automatically replaces the previous file. |
| D1769 | Sign in anew and require a confirmed desktop disconnect before publishing results. | Loss of revocation confirmation must remain visible. The connection's consent can persist in Accounts. |
| D1770 | Include before and after fingerprints with any exported changes. | An operator can verify the exact pair without remote storage of either file. |
| D1771 | Validate every transition among three tools with all four effects and absence. | Catches accidental effect substitution, prefix ordering, omissions and double counting. |
| D1772 | Exercise a real local packaged process with consent, suspension, interrupted discovery and unconfirmed shutdown. | Verify that changes never execute a business action and failures issue no successful comparison. |

The comparison is about visibility. An unchanged result cannot verify a schema, input limit, resource ACL, price or approval threshold. Use [exact checks](../../packages/sdk/README.md#check-exact-read-schemas) and [the permission editor](../specs/mcp-permissions.md) for those decisions. See [the run instructions](../../integrations/mcp/stdio/README.md#compare-visible-tools) and [measurements](../testing/mcp-evidence.md#inventory-comparisons).
