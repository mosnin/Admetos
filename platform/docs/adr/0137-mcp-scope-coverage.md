# 0137 Show what else a read grant could cover

Branch decision, 27 December 2026. Extends [portable read lists](0109-mcp-read-list.md) and [product audience](0134-mcp-product-audience.md).

A host requesting one read may need the same OAuth scope as a provider command. Users need to see this difference before deciding whether a scope is acceptable. The earlier read picker also treated a human-readable label as an exact principal, excluding role-specific Billing reads for eligible people.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D301 | Compile the [source inventory](../../integrations/mcp/inventory.json) directly from reviewed manifests using `admitsTool` and `mcpReadRow`. Use explicit arrays of scopes and audiences throughout the offline toolkit. | Editorial changes to the public table cannot change who is offered a read. A release must regenerate the projection alongside the public table. |
| D302 | Keep distinct in-memory choices for member, admin, owner and agent. Export the original person or agent format. | Users can prepare a list for someone else. A selected role is a local planning assumption. Accounts alone resolves the current role. |
| D303 | Show all other matching product tools for the same caller under the combined scope set, across all applications. Show actions first. Append none to the selection. | A user sees exactly why one scope cannot implement a particular tool boundary. The comparison cannot see live installations, independently integrated products or record permissions. |
| D304 | Compare the result to the tracked signed discovery observations. Check every attainable scope union on this release. | This catches drift between static and signed surfaces. It cannot guarantee the same response with another identity, product version or provider. |

## Rule

For caller `a`, let `A(t)` be the allowed callers for the tool, `S(t)` its full required scopes, and `R` the chosen read set. For the authorization request the minimum scope set is `U = ⋃ S(r)` for `r ∈ R`. Each required scope belongs to at least one chosen tool, so deleting it makes that tool unreachable under the declaration. A combined grant could match these **additional** built-in tools

```text
{ t ∈ catalog | a ∈ A(t) and S(t) ⊆ U } ∖ R
```

Use the combined scope union for this comparison, even when the chosen reads belong to one app. The actual checked tool selection still binds individual tools and scopes per product. An installation ceiling or policy can reduce the set. A future app can add other matches. Graph controls are separate and a saved read list turns graph access off.

The [calculation](../../integrations/mcp/console/coverage.mjs) makes one pass over all declared scope references and uses temporary sets for the selection and its scopes. The production path does no additional work. The [bounded verification](../testing/mcp-evidence.md#other-tools-covered-by-the-same-scopes) enumerates unions only in tests.
