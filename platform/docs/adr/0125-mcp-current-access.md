# 0125 Explain the saved limits for one live connection

Branch decision, 27 December 2026. Extends the permission editor, live identity snapshot, installation review and client registration policy.

A selected checkbox only describes one level. A team, mandatory enrollment or a change to the OAuth client can remove access immediately. A person needs a way to inspect what can pass all saved levels together without making a test call or increasing access.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D231 | Limit the read-only report to one live connection, chosen through the same session-based selector as the editor. | People can see their own keys, OAuth connections and specialist setting. Only workspace administrators can select an active workspace agent. The agent snapshot itself rechecks their live role. A workspace, team or personal limit alone cannot stand for a specific connection. |
| D232 | Read the current identity and its rule documents together. Decode them and run the ordinary intersection with the real client type, registration pin and enrollment rule. | A report cannot accidentally omit team or workspace limits. No minted token, redemption, assumed caller identity or copied authorization decision. Human review spends an extra read for current state. |
| D233 | Reuse the installation, scope and tool projection. Show only compatible products after the full intersection. Recompute every page. | A hidden app's name cannot appear as an explanation or cursor. Paging remains bounded. A report is a series of point-in-time reads. |
| D234 | Explain broad gates, individual selection, deadlines, graph access and sensitive operations. Report parent modes and revisions without exposing any parent allowlist. | A person can locate a blocking level. The report cannot enumerate tools that another person might be allowed to use. |
| D235 | Present the result as a maximum under current Accounts settings. Keep the page script independent and private. | OAuth tokens can be narrower than consent. Specialists still need a valid session and refresh grant. Agents need a valid actor token. The product and operator may still refuse. Access to any record or linked account needs its own live decision. |

## Scope

The review performs no live product calls or exchanges. It cannot act as a signed-in client, establish reachability or check product ACLs. Limits may change immediately. The earliest key or permission deadline excludes any earlier token, refresh, session, installation or consent expiry. The page uses the same verified account required by the editor. Changing a target repeats the ownership check. Scope information appears only on tools eligible for the selected connection.

## Evidence

[Connection projection](../../apps/accounts/src/mcp-effective.ts), [review page](../../apps/accounts/src/mcp-effective-page.ts), [signed directory comparison](../../apps/accounts/test/mcp.test.ts), [pagination and deadline test](../../apps/accounts/test/mcp-effective.test.ts), [specialist tests](../../apps/accounts/test/agent-layer-gateway.test.ts) and [browser checks](../../e2e/test/mcp-permissions-browser.test.ts).
