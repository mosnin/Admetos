# 0090 Team limits and permission evaluation

Branch decision, 27 December 2026. Extends [0080](0080-mcp-authority.md), [0085](0085-mcp-expiry.md), [0088](0088-mcp-connections.md) and [0089](0089-mcp-identities.md).

A finance reviewer can belong to both Design and Finance. Both owners may need to limit the tools used by AI connections. Admetos already has workspace teams, a maximum of 32 memberships and an issuer that versions role and team changes. Use that same source on every authorization.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D70 | A workspace owner or admin can limit the members of an existing team. Intersect every applicable limit. | Joining another team cannot expand MCP permissions with other inputs fixed. Removing or deleting a restrictive team can widen them after a fresh sign-in. |
| D71 | Apply team limits to member sessions, specialists and keys. Agents have their own workspace and agent rules. | A person summoning a specialist remains the subject. An independent agent has no implicit membership in its operator's teams. |
| D72 | Read at most 35 matching selectors in one statement. Cap team JSON at 64 KiB and the other levels at 512 KiB each. | Bounded working input makes the worst case explicit. Administrators must keep each team selection small. Decoded objects cost more than serialized data. |
| D73 | Compile the common app ids, bindings, scopes and tools using the smallest candidate sets. Decode identical JSON once within a query. | A narrow selection needs little working memory. Validation still visits every distinct document. The compiled result cannot outlive this resolution. |
| D74 | Require a team-aware Accounts release everywhere before saving team limits. Provide team previews and deletion warnings. | An older issuer could ignore an unknown selector. During an incompatible rollback, close admission until the intended policy can be enforced. |

## Which teams apply

Use the [live membership](../../apps/accounts/src/mcp-identity.ts). The gateway cannot pass a team list to Accounts. Exact support for custom apps, graph reads, individual selection and the earliest deadline is the same as at workspace level. Only the actual connection can satisfy a requirement for individual selection.

```text
person ceilings = workspace ∩ team₁ ∩ … ∩ teamₖ ∩ person
person access   = person ceilings ∩ verified connection
agent access    = workspace ∩ verified agent
```

The [editor](../../apps/accounts/src/mcp-permissions.ts) uses the signed-in person's current teams for personal limits and individual connections. A team editor sees the workspace ceiling. Its preview covers member OAuth clients and current keys, with the [same exclusions and cap](0088-mcp-connections.md#reading-the-totals). Editing a team never displays a member's personal grant. Membership changes are independently authorized and audited. The [write](../../apps/accounts/src/mcp-boundaries.ts) checks administrator authority, team ownership and revision in one statement. Deleting a team deletes its saved limit through a foreign key. A new team with the same display name has a different id.

## Why the intersection works

The [compiler](../../packages/contracts/src/mcp-access.ts) accepts only decoded rules. A custom level lists an app at most once. Start with ids from the shortest app list. An id can survive only if every custom level includes it with an identical product binding. A missing id, an empty custom list or a changed binding cannot grant access. With no custom level the normal reviewed installation and subject restrictions still apply.

For a surviving app, take a shortest list of names as the candidate set. Skip lists identical to that base. Give each candidate a counter starting at zero. When reading list `d + 1`, advance a counter only if it equals `d`. By induction a counter equals `d` exactly when its name occurs in every list processed through step `d`. A miss can never catch up. An extra occurrence in the same list cannot advance twice. Reordering the layers or the names cannot change the surviving set. The same argument applies to scopes. Apply the final sets in the product's declared order. Check the actual live binding, supported scopes, product and principal permissions, expiry, policy and business rules independently.

For `L` custom levels and `N` total app, tool and scope entries, grouping and intersection require expected `O(N)` work using ordinary JavaScript hash maps. Sorting the `K` surviving ids costs `O(K log K)` comparisons. The interpreter keeps only the final sets. Transient grouping needs at most `L × min(app count)` references. A per-list index and counter array are bounded by the shortest list of that kind in that app. Input decoding, string lengths, binding calculation and network requests are separate costs. No statement here assumes constant worst-case hash table performance.

[Tests](../../packages/contracts/test/mcp-access.test.ts) compare the optimized evaluator with a per-name oracle through every supported team count, with the parent order reversed and with all parents repeated. [Accounts tests](../../apps/accounts/test/mcp.test.ts) cover two active teams, the 32-team maximum, key and consent changes, deletion, cross-workspace refusal and an independent agent. [Measurements](../testing/mcp-evidence.md#team-permission-cost) include the database and decoded-rule fixtures.
