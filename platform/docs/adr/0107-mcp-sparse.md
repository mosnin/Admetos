# 0107 Narrow directory reads on large workspaces

Branch decision, 27 December 2026. Updates [0099](0099-mcp-registration-read.md). Applies to the paged gateway directory and the Accounts selection form.

An installed product can be active, registered and reviewed, while the person or agent holds none of its scopes. In a workspace with 1,000 reviewed installations and few visible products, filling one page previously required up to 41 directory queries and conversion of almost every registration. A key that can only read files should not have to load the other products' policies to establish that their scopes are disjoint.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D146 | For paged discovery and the permission editor, test necessary conditions on the indexed installation query. Skip missing or disabled web clients and impossible scope matches. | Reduces storage round trips and policy decoding for selective grants. The database can still inspect a long run of index entries. Dense pages pay for a predicate. |
| D147 | For agents also check the saved agent ceiling. Use bound scalar or JSON array parameters for scopes, with separate tests against each stored field. | Avoids a cross product of scope lists and stays within D1 parameter limits. An overlap in two different scopes can pass these tests but cannot pass live authorization. |
| D148 | Leave malformed storage to the ordinary decoders. Reuse the normal evaluator and project only the authorized rows in the same order. Leave exact-id product exchanges and the historical unpaged path unchanged. | No positive decision depends on the hint. Product, membership, credential, registration, boundary and exchange checks all still run. |
| D149 | Return only the final visible id as a continuation. Keep the same keyset, byte and tool limits. | No denied id in an empty page or cursor. Later policy checks can require a second or further block. |

## Equivalence for a fixed database

Write `H` for the subject's held MCP scopes, `I` for installed scopes and `R` for registered scopes. Agent scopes also require the saved and current agent sets `P` and `A`. The normal evaluator requires a nonempty subset of `H ∩ I ∩ R`, or `H ∩ I ∩ R ∩ P ∩ A` for agents. It may narrow the sets further.

Every accepted row therefore has `H ∩ I ≠ ∅` and every accepted agent row has `H ∩ P ≠ ∅`. Testing the two necessary conditions independently can retain extra rows. It cannot exclude any admissible row. The SQL also requires a unique enabled web client, already a necessary condition of pairing. With no MCP scopes there is no directory query. For a full set of MCP scopes the installed-scope test can be skipped.

Removing rows that the evaluator would discard preserves the visible sequence. A page still emits the longest prefix within its limits and the same final id if another entry exists. The argument applies to fixed state. A registration change during paging can change a later result, as it could before. No app outside the current grant is returned to compensate.

## Evidence and limits

[Database tests](../../apps/accounts/test/mcp-scale.test.ts) enumerate the four subsets of two scopes in each of four stored fields, four subject masks and two actor types. They compare each visible page and its cursor against a separate bit-set oracle for 2,048 cases. Larger fixtures introduce late agent and registration changes, malformed rows, escaped JSON, disabled clients and scope lists with non-string entries. [Paired measurements](../testing/mcp-evidence.md#sparse-authorization) compare the same reader with and without SQL filtering.

Measure database rows read, D1 time, client latency and number of statements separately on a staged dataset. An index on organization and app id bounds the search to that workspace. Scope membership in a JSON array still takes work proportional to the inspected entries. The optimization does not imply a constant-time page or snapshot isolation across calls. If an engine lacks the required JSON behavior, revert the hint at both call sites. No schema, cursor, token or cache format changes are necessary.
