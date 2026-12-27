# 0134 Declare workspace roles on the person branch

Branch decision, 27 December 2026. Extends [authorization](0080-mcp-authority.md), [product discovery](../specs/mcp-product-guide.md) and [permission review](../specs/mcp-permissions.md).

The issuer previously knew whether a tool served people, agents or both. It could offer workspace totals to a member whose product would always refuse the read. Drive and Candor also advertised operations that the agent path would always reject. Those tools could cost a discovery exchange or create unnecessary requests for approval.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D283 | Add optional `access.personRoles` for tools admitting people. Accept a nonempty subset of `member`, `admin` and `owner`. Match a verified role by exact equality. | An explicit list supports an owner-only operation or a tool for several roles. Assuming that a higher rank includes a lower rank would silently widen lists. Older declarations omit the field and retain their behavior. |
| D284 | Intersect installed and current person roles. Remove the person branch when disjoint. Keep the agent branch only if both declared it. Union all required scopes. | Each input may impose an independent restriction. A people-only restriction cannot confer agent authority. The existing pin and approval system detects widening changes. |
| D285 | Evaluate the live organization claim at Accounts on directory reads, credential exchange and current-access views. Apply a personal ceiling when editing personal, key and OAuth access. Keep team editors on the union for people and workspace editors on the whole union. | Admins need to set upper bounds for other eligible roles. These editors issue no delegation. The caller cannot choose a role in an MCP argument. |
| D286 | On a full gateway directory response, refuse the product if any declared grant disagrees with caller kind, role or available scopes. Repeat role checks in both SDK entry paths for discovery, calls and operation status. | A changed list changes the authority digest. A cached tool description never overrides a new restriction. A browse-only projection contains no grant. |
| D287 | Reflect existing product checks in Billing, Candor, Cards and Drive. Preserve the domain checks. Include roles in search details, description, the published inventory and the offline worksheet. | A caller can plan work without requesting unactionable approval. Caller eligibility says nothing about record ownership, wallet limits, consent or other current controls. |
| D288 | Require a signed listing for every role on every role-limited name. For a disallowed role, exercise all required scopes and require absence. Keep positive coverage for each permitted role. | A successful run with one admin can conceal an incorrect member response. Product owners with dynamic ACLs need isolated fixtures for every positive and negative case. |
| D289 | Include these restrictions in the existing product fingerprint and review the four changed bindings. | The published tool schema digests are unchanged. Reusing an earlier custom approval across a policy change would be ambiguous. Explicit selections remain disabled until reviewed against the new binding. |
| D290 | Exhaust a finite model with all nonempty caller subsets and two independently required scopes. Challenge each decision condition with an omitted-input test. | This finds counterexamples in the model. Dynamic permissions, token issuance, persistence and races require separate integration and deployment checks. |

## Rule

For declaration `d`, let `A(d)` contain each allowed person role and the distinct agent symbol, and `R(d)` contain all required scopes. With a verified caller class `a` and live scopes `H`, the access predicate requires `a ∈ A(d)` and `R(d) ⊆ H`. Omission of the role field expands to the existing person roles only on an admitted person branch. A missing verified role cannot satisfy a named role restriction. Account and product authentication validate the identity first.

For installed `p` and current `c` the effective sets are `A(p) ∩ A(c)` and `R(p) ∪ R(c)`. Membership in the first set requires both caller checks. Holding the second set requires both scope checks. Hence the effective predicate is the conjunction. Combining any number of restrictions is commutative, associative and idempotent at this predicate. For nonempty grants with other policy fields fixed, `c` is at least as restrictive precisely when `A(c) ⊆ A(p)` and `R(p) ⊆ R(c)`. A missing caller or scope inclusion gives a counterexample by choosing an allowed caller and exactly the scopes of `c`.

## Product consequences

| Product | Enforcement in this checkout | Additional authority still required |
| --- | --- | --- |
| Billing | Both totals require the admin or owner role. | The read limiter and current wallet state. |
| Candor | Five external operations require a person. Seven changes restrict the person branch to admin or owner. An agent can still request several reversible changes. | The local policy floor, disclosure and review services and person-only approvals. |
| Cards | Only an agent may request payment. People inspecting or canceling payments must be admin or owner. | A valid grant and payment ownership. A host receiving credentials needs the dedicated secure handling path. |
| Drive | Only people can start or stop folder memory. | Access to the specific folder and the right to share it. |

See the [generated inventory](../specs/mcp-products.md), [intersection tests](../../packages/contracts/test/mcp-roles.test.ts), [signed discovery](../../e2e/test/mcp-discovery.test.ts), [evidence](../testing/mcp-evidence.md#person-roles) and [upgrade procedure](../runbooks/mcp.md#product-role-upgrade).
