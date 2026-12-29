# 0231 Guarded personal ticket menu

29 December 2026. Extends [one-time OAuth](0204-mcp-oauth-tickets.md) and the [local installer](0230-mcp-skill-installation.md) with a dedicated [personal connection](../specs/mcp-gateway.md#guarded-personal-ticket-menu).

A person may give a host just enough authority for one task. Under the standard configuration that host still sees change, approval, compatibility and graph wrappers. A read with missing or stale context can also spend a scarce ticket. A dedicated menu can make these errors less likely. It must still enforce the rules if the client retains an old menu or submits a name directly.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1588 | Opt in using the enterprise gateway setting `MCP_TICKET_TOOLS=guarded`. Leave `standard` as the default. | Existing clients may rely on native names, the compatibility wrapper or an unguarded read. |
| D1589 | Apply the restriction to verified personal keys with a lifetime read grant limit, including per-tool tickets, and to one-time OAuth consent. | Accounts already signs or encodes these restrictions. No new token claims or authorization migrations. |
| D1590 | Keep unmetered selections, ordinary OAuth, ordinary machine identities and governed agent runs on their existing surfaces. | Insufficient scope, exact arguments, a name or a fixed duration alone do not establish a ticketed credential. |
| D1591 | Use the same menu at both addresses. Suppress all direct product names and reject list cursors in the guarded profile. | Native requests carry no supported wrapper guard. A guarded host must support discovery through search. |
| D1592 | Reuse the existing resource indicator, authorization, DPoP and proof replay controls. | Moving a proof between endpoints or creating a third address could obscure its intended resource. |
| D1593 | Require an enterprise gateway that can perform selected lookups and check live budgets. Reject unknown option values. | This setting cannot be activated on a partially configured public gateway. |
| D1594 | Derive the menu from the verified caller at each request. Compose its tool schemas once per runtime. | An old client cache cannot authorize a change. The server keeps no menu session. |
| D1595 | Restrict the core allowlist and dispatch together to search, describe, read and read group. Reject a direct name before any directory lookup. | A smaller list alone would leave requests reachable through alternate names. Key redemption, authentication and rate accounting still apply. |
| D1596 | Describe only a name and allow only the read effect in search. Deny approval status on the separate HTTP route. | A task cannot use a tool description to preview a change or look up an operation. |
| D1597 | Validate current restricted declarations even when a caller only asks which products are visible. | A projected directory must contain person reads within both application and credential scopes. A names-only lookup can cost more than the ordinary browse optimization. |
| D1598 | Require `ifReadMatches` on a single read in the schema, wrapper and downstream dispatch path. Groups already require each guard. | Missing conditions stop before a product action. A changed listing stops independently of a valid guard format. |
| D1599 | Accept matching guards from the existing check protocols. Recommend checking the budget and never reserve a ticket during inspection. | A listing digest cannot establish a budget check, user intent, data freshness or the remaining allowance. |
| D1600 | Preserve the still-live intersection of product permissions, approved inputs, policy, receipts, grouping rules and ledgers. | The new menu can only remove paths. A read may still be refused after the menu was loaded. |
| D1601 | Preserve the optional group and wider check fields only on deployments already supporting them. | Guarded reads still work with independent issuance. Never split a required group. |
| D1602 | Keep authenticated discovery instructions, live listing and description in agreement on both protocols. | A pre-login stdio probe has no authority context and the client must refresh after sign-in. |
| D1603 | Offer a dedicated guide and the inventory prompt. Omit templates and shared, product and agent-run instructions. | The guidance matches the actual task, including shared-key and one-time behavior. |
| D1604 | Preserve the optional interactive search view for personal tickets. | Ticket presentation and guard transport already have independent tests. The sandbox has no direct tool channel. |
| D1605 | Add `ticketed` as an independent local installer profile. Keep the standard and other selections unchanged. | Hosts with no skill extension can review the exact same file before use. |
| D1606 | Keep the setting in the deployment cache identity, preflight, target templates and rollout comparison. | Replacing the setting invalidates the previous composed runtime. A change of the effective menu requires review. |
| D1607 | Compare seven credential types, both addresses, protocol generations and group settings with the switch on and off. | The [menu grid](../../e2e/test/mcp-ticket-menu.test.ts) measures the effects separately from network timing. |
| D1608 | Exercise actual compiled Workers and synthetic records, including proof-bound OAuth. | Compare response bodies, grants, host calls and delivery. Verify the other protocol paths with the in-process grid. |
| D1609 | Pause affected traffic on mixed deployments, including rollback. Invalidate cached menus and check effective authority separately. | Restoring the compatibility menu widens the available calling conventions. Neither direction invalidates outstanding credentials or spent tickets. |

## Limits and verification

One global setting covers all eligible connections served by that deployment. Users choose the actual reads, arguments, ticket restrictions and expiry in Accounts. For organization-specific rollout use an isolated deployment with a reviewed issuer and resource boundary. Never claim a smaller grant based on a host filter or four-tool listing.

A fixed credential may lack an issuer-approved input restriction. The menu does not supply one. The owner should specify input conditions for a one-record task. A server cannot infer which information a human reviewed from a matching guard. Check the approval privately before calling.

See [operator instructions](../runbooks/mcp.md#guarded-menu-rollout) and [evidence](../testing/mcp-evidence.md#guarded-ticket-tools).
