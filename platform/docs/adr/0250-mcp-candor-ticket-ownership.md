# 0250 Preserve Candor organization ownership for spent tickets

31 December 2026. Extends [0175](0175-mcp-redemptions.md) and the [Candor invariants](0078-candor.md). The standard read ledger holds a ticket digest and expiry. Candor requires a non-null `org_id` on every table. The digest cannot identify the organization that originally presented a historical ticket.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1864 | Add a forward-only organization migration after Candor 0009. | Keep every existing spent ticket and the primary uniqueness index intact. Applying a constraint can require a table scan. |
| D1865 | Represent a historical missing organization with `@legacy`. | The marker is outside the organization ID language. It makes unknown ownership explicit without inventing an association. |
| D1866 | Refuse the marker on insert. Prevent updates to the owner. | An older writer must stop before dispatch. Schedule a pause for the change. |
| D1867 | Select the organization ledger at adapter construction. | Applications with no ownership requirement retain the smaller two-column record. Unrecognized options fail startup. |
| D1868 | Bind the verified organization at the last authorization step. | The SDK already has the authenticated request and current permit. Request arguments cannot select the organization. |
| D1869 | Keep `ticket` as the sole unique identifier. | Moving to a composite key could give a second organization an independent use of the same ticket. |
| D1870 | Require an exact returned ticket and organization before dispatch. | A partial, malformed or mismatched response can consume a grant without releasing data. Never retry an ambiguous claim. |
| D1871 | Leave the insertion trigger and expiry index in place. | The same bounded cleanup and replay grace apply to old and new claims. Expired rows can belong to any organization. |
| D1872 | Use Candor's existing maintenance cycle to prune up to 256 eligible rows on the primary. | A quiet product can retain an organization reference after its last request. A missed cycle delays removal. Monitor age and backlog. |
| D1873 | Keep schema inventories exact and replay the same histories against both D1 drivers. | The extra column must preserve observable claim behavior. Test tenant binding separately against the SDK, database and local Workers. |

## Safety and rollout

For one signed read let `t` be the ticket digest, `e` the expiry and `o` the verified organization. A new inserted row is `(t,e,o)`. Projection onto `(t,e)` preserves the previous primary key and expiry predicate. A new owner cannot make a duplicate key admissible. A row with unknown historical ownership blocks the same digest. A refusal can withhold a result after commit. The insertion trigger and idle cleanup cannot remove the row before the database clock reaches `e + 600`. These claims assume the same clock, durability and restricted database access as [0175](0175-mcp-redemptions.md).

The organization column labels replay state. It is never an ACL, membership check or instruction to look up a workspace. Admission still requires authenticated delegation, product rules and current scope. Run idle maintenance only through the internal cleanup task. No host tool exposes the ledger.

Use the [migration procedure](../runbooks/mcp.md#candor-ticket-ownership) and [regressions](../testing/mcp-evidence.md#organization-scoped-claims). An older product against the new ledger cannot provide the owner and will refuse a limited read. An upgraded product against the old ledger cannot store the owner. Pause marked reads throughout mixed versions and preserve all rows on rollback.
