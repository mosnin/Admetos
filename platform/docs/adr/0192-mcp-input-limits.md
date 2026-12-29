# 0192 Limit the inputs to reviewed changes

29 December 2026. See [user controls](../specs/mcp-permissions.md#limit-change-inputs), [wire contract](../specs/mcp-gateway.md#restricted-change-inputs), [implementation](../../packages/contracts/src/mcp-input-limits.ts) and [evidence](../testing/mcp-evidence.md#change-input-limits).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D950 | Apply optional limits through the existing permission hierarchy. | Every applicable workspace, team, person and connection remains an independent ceiling. An agent has its own workspace and agent path. |
| D951 | Support amount, count, domain and enum facts on explicitly permissioned changes. | These declarations provide an argument, type and meaning. A text field, record reference or untyped provider parameter would require a different contract. |
| D952 | Require one unambiguous top-level field and an explicit own scalar. | Defaults, inherited values, getters, arrays and coercion could change the meaning of a preview. Reject ambiguous mappings and reserved operation fields. |
| D953 | Use inclusive nonnegative safe integers for numeric ceilings. | Comparisons stay exact in JSON clients with JavaScript number semantics. The product still checks its units, legal range and real cost. |
| D954 | Intersect sorted exact choices, including lowercase domains. | A domain applies solely to that destination. No wildcard, email parsing, implicit child domain or case conversion grants additional access. |
| D955 | Remove a tool if any choice intersection is empty. | Other tools can remain usable. No agent can select a value from an empty set. |
| D956 | Pin each affected app to its full installation binding. | Drift in a declaration, URL, supported protocol or scopes can change what a field does. Even a read in the affected app can stop until review. |
| D957 | Check every original rule against the current complete app. | A hidden tool or an empty intersection cannot conceal an invalid rule. Only effective limits on visible tools enter the private directory. |
| D958 | Require the reviewed change path across the affected app. | This closes direct changes, credential tools and automatic undo for that app. Another tool cannot inherit the selected field’s restriction by analogy. |
| D959 | Compose preview, independent votes, product policy and input checks by conjunction. | A stricter floor, a denial or a missing check still wins. A preview alone can be requested by an agent. |
| D960 | Return only restricted argument names and types in discovery and change checks. | Clients can ask for missing fields without receiving a private customer list or budget. A call still reveals success or refusal to its caller. |
| D961 | Preserve the opaque SDK preview. | The host checks presence and shape locally. The gateway can check an opaque proposal’s actual values only at submission. A preview offers no guarantee of execution. |
| D962 | Recompute restrictions before a policy request and when resuming a hold. | A change outside the permitted range cannot consume an approval or create a new provider call. A new review is necessary after material drift. |
| D963 | Bind the visible effective rules to change previews, metadata keys and issuer authority. | A new ceiling changes authorization even when the caller’s proposed value remains below it. Equivalent effective projections may safely coincide. |
| D964 | Keep private rule values behind the named Accounts service binding. | Ordinary bearer directory responses omit affected entries that would disclose choices. A public header cannot create the binding context. |
| D965 | Transmit exact integers and choice indices privately to Accounts. | The issuer reconstructs values from its own live, canonically ordered projection. The request does not transmit the full business payload or alternative destinations. |
| D966 | Bind field order and projected values to the request digest in the product ticket. | The product checks the actual body against both the request and the signed projection. Neither the list of alternatives nor the vote witness belongs in the product claim. |
| D967 | Retain the fixed issuer wire limits and strict claim types. | The largest eight-field projection fits with five approvals in 3,072 ASCII bytes. An unsupported ticket or a host-supplied private field must fail closed. |
| D968 | Preserve read guards on unrelated input edits. | A prepared read binds the read’s definition and principal. Every execution still obtains current grants. Any new block, scope loss or binding mismatch stops access. |
| D969 | Build field hints once per product projection with a small-set path. | A request-local map bounds repeated comparisons in a large catalog. Up to eight rows need no index. Nothing attaches a subject’s permissions to a shared tool. |
| D970 | Separate this control from cumulative spending, output filters and data authorization. | Splitting work can stay below a per-call cap. Use the product’s authoritative budget and object checks. A saved input rule cannot establish the honesty of an external service. |

## Composition

Fix one valid installed binding and tool. For each applicable level and field, take the allowed subset of explicit scalar values. Absence of a rule leaves the field unrestricted at that level. A numeric rule allows the integers from zero through its ceiling. A choice rule allows exactly its listed strings. A present rule excludes absence of the field.

A call must be in every level’s set. Intersections of the integer intervals give the interval through the smallest maximum. Intersections of the finite choice sets give exactly the shared choices. Both operations are associative, commutative and idempotent. Intersecting another level can only retain or shrink the permitted calls on this fixed binding. An empty field intersection excludes every call of the affected tool. The UI treats a new binding as requiring fresh approval, outside this comparison.

Let `R` count visible rules, `T` count tools and `F` be the eight-fact bound. Per-tool filtering across a listing examines `T × R` candidate rows. A map grouped by tool takes expected `O(R + T + RF)` time including fact resolution and `O(R)` extra space. The small path examines at most `8T` rows. These bounds exclude parsing, signing, hashing the installation, remote policy decisions and product work. The [benchmarks](../testing/mcp-evidence.md#change-input-limits) separate projection and authority construction.
