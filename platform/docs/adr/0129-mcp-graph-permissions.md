# 0129 Let people choose individual graph reads

Branch decision, 27 December 2026. Builds on [request binding](0128-mcp-graph-bindings.md), [current access](0125-mcp-current-access.md) and the shared [permission editor](../specs/mcp-permissions.md).

A person who needs the status of one shared record may have no reason to traverse its links, summarize an area of the workspace or compare agents. Each choice controls a distinct operation. Results can overlap. In particular a brief contains record and link details.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D251 | Keep `graph: false` for none and `graph: true` for the four v1 reads. A proper subset uses `graph: true` plus an explicit `graphTools` array in contract order. Keep inherited and disabled documents unchanged. | Existing documents retain their meaning. An old strict decoder rejects a partial selection. Adding a fifth read requires a deliberate migration. |
| D252 | Authorize the exact operation in the intersection of all applicable levels. Also require the connection, enrollment, deadline, live principal and `events:read` checks. | Ordering, repeated limits and unrelated product choices cannot grant a missing operation. A cached list of host tools conveys no authority. |
| D253 | Show separate names, effects and before/after choices without scripts. Reject stale choices outside the current parent limit, repeated fields and unsupported tool names. Show the resulting names for a live connection. | A user can catch a swap even if the count stays constant. A still-open legacy `graph=on` form works only with all four choices available and no saved partial selection at this level. |
| D254 | Compare graph sets independently of products, including the offline receipt verifier. Return only counts, the direction of change and generic reasons. | A changed operation at the same count can both add and remove access. No operation names from receipts enter the report. |
| D255 | A graph exchange for an agent requires a live installed source of `events:read` in addition to that scope in its signed token. Check this in the same database snapshot as the principal, Govern and limits. Show the same ceiling to administrators. | Removing the last source denies the next exchange. A later installation cannot add a missing scope to an older token. The lookup adds work only for a graph grant or an administrator reviewing an agent. |
| D256 | Preserve the distinction between graph operations and record visibility. Neither product selection nor the standalone card switch is a data filter for other graph operations. | Keeping graph access off is the supported choice for a connection that must stay within selected products. Graph access cannot be safely restricted to records from one app by checking only the root URN. |

## Storage and evaluation

The array has one to three entries selected from `admetos_object`, `admetos_related`, `admetos_brief` and `admetos_fitness`, in that order. Reject a partial array alongside `graph: false`, duplicated names, unknown names, arrays on other modes, and explicit empty or full lists. The editor assembles the canonical subset after checking form fields. There is no database migration. The current permission digest still covers the entire saved document.

For a valid custom rule `r` let `G(r)` denote its allowed set. Inherit is the v1 universe and off is empty. A connection that passes the independent gates receives the intersection of all `G(r)`, otherwise the empty set. The evaluator returns a read-only snapshot and checks the exclusive deadline again on access. The issuer checks `access.graphTools.includes(permit.tool)` before signing and caps expiry by every saved end. The summary boolean means that at least one read is available. It must never authorize a particular tool.

Comparison checks both directions of set inclusion. For example, changing cards plus links to cards plus fitness is mixed. A product-only read list still clears every graph choice. Editing a custom selection drops hidden graph choices, with a warning. An empty product list with a nonempty graph selection is meaningful.

## Live agent scope

The query searches active installations in the requested workspace in app order. It checks a unique enabled web registration, registered and installed scope sets, the app's declared agent scopes and, for an MCP endpoint, the reviewed agent grant and current route. The SQL expressions only select candidates. [The same function as token issuance](../../apps/accounts/src/installations.ts) makes the final decision on the registration and installation. An app can have agent scopes without a product MCP endpoint. Never assume that a null review grants access to an app with an endpoint.

One candidate is enough. No OAuth secret or callback is selected. Missing a qualifying installation may scan the active installation index. A malformed candidate that survived the prefilter prompts a fresh, strictly later candidate query that reads the principal and all limits again. Eight malformed candidates in succession close graph access, even if a later app might qualify. Repair invalid registrations or reviews before retrying. Ordinary product exchanges, directory reads and personal graph reads omit this join.

## Verification and rollout

Deploy [the bound graph path](../runbooks/mcp.md#graph-upgrade) and upgrade every Accounts reader and writer before saving partial choices. Regenerate the offline console and agent guides. Older receipt verifiers can reject a new file. Avoid rolling back to code that silently accepts unsupported fields. Leave a connection disabled until all its limits can be enforced. No setting can withdraw a response already delivered or cancel a GET accepted before expiry.

- [Finite model and change checks](../../packages/contracts/test/mcp-graph-limits.test.ts) compare 4,096 intersections and 3,072 ordered change cases. [Evidence](../testing/mcp-evidence.md#graph-permissions) explains the checks and their scope.
- [Issuer](../../apps/accounts/test/mcp.test.ts) exercises overlapping installations, invalid grants, missing scopes, revocation, fresh enrollment and selections on an existing agent.
- [Key fixture](../../e2e/test/mcp-graph.test.ts) and [script-free browser](../../e2e/test/mcp-permissions-browser.test.ts) cover preview, stale revisions, selected operations, denial before Events and a live permission review.
