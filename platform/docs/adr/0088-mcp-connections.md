# 0088 Managing connections at workspace scale

Branch decision, 27 December 2026. Extends [0080](0080-mcp-authority.md) and [0085](0085-mcp-expiry.md).

An administrator planning to require an individual selection needs to see which kinds of connection still inherit. A person with many keys, clients or workspaces needs to reach even the last connection. A specialist in the Admetos dock uses a live session without an ordinary OAuth consent record. Its user also needs a way to choose a limit.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D62 | Page memberships by workspace id in groups of 80, then sort personal first and teams by display name. | Better Auth otherwise stops at its default limit and large IN lists exceed D1's parameter budget. Rendering a full workspace chooser still costs work proportional to the person's memberships. |
| D63 | Resolve the signed-in user's OAuth clients and current keys, plus active agents for admins, in independent pages of 12. Repeat the owner and status checks on an exact selection. | A search or page position cannot change identity. Name matching can scan the eligible rows. Record ids keep pages stable across renames. |
| D64 | Let a member select the registered first-party specialists client separately. Pin it to the dock's single context read scope. | This lets a user opt in under mandatory selection without letting a client id stand in for consent or a valid dock session. |
| D65 | Count connection settings when previewing a workspace or personal limit, up to 1,000 per kind. | One aggregate query helps plan changes without returning identities, data, or selections. A small expression index increases storage and write costs. Counts give no guarantee of product access. |

## Reading the totals

For a workspace, count unique enrolled member and OAuth client pairs, current member keys, and active agents. For a person, count their own pairs and keys only. Exclude disabled OAuth clients, stale keys and the special dock client. A key must be unexpired, unrevoked and on the current membership version. No query reads its credential hash.

Take the first 1,000 eligible selectors per group with one extra as an overflow probe. Each returned group satisfies `total = inherit + custom + off_or_expired`. No saved row means inherit. A deadline at or before the current second means expired. A custom selection may be empty. Requiring individual selections disallows every inheriting connection. Other levels can already have blocked it, or can still prevent a custom selection from operating. Totals do not measure active sessions or traffic.

The [directory](../../apps/accounts/src/mcp-connections.ts) runs a single query for the counts so all groups use the same snapshot. The [index](../../apps/accounts/migrations/0021_mcp_targets.sql) contains the two policy fields needed for the summary. A member or administrator can refresh the preview before saving. The [actual decision](../../apps/accounts/src/mcp-boundaries.ts) always reads the current subject's full settings. Issuing, refreshing or revoking credentials remains independent.

[Accounts tests](../../apps/accounts/test/mcp.test.ts) cover many pages, expired and duplicate rows, authority changes and truncation. The [browser test](../../e2e/test/mcp-permissions-browser.test.ts) verifies the existing form works with scripts disabled on both screen sizes.
