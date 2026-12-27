# 0116 Resolve a named product and its caller in one snapshot

Branch decision, 27 December 2026. Extends [0111](0111-mcp-authority-snapshot.md) and [0115](0115-mcp-declarations.md).

A caller's limits and an installation can change independently. Reading them in separate statements could combine permission from an older state with an installation from a later one. A named product lookup and a bounded discovery exchange already know every requested product id. They can use one SQLite statement for all of those facts.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D186 | Read the caller, applicable limits and each named product from one primary database statement. Keep active registration and installation grant checks unchanged. | A grant cannot combine caller and product facts from different snapshots. Signing, logging and delivery still take place later. |
| D187 | Allocate one separate result row per target, including explicit misses. Stop at six distinct products. Check that the exact requested set and tenant came back. | No multiplying client metadata by team count or merging multiple JSON documents into one D1 field. Malformed or incomplete results fail the request. |
| D188 | Use the same unique web-client lookup and declaration evaluator for the directory, single exchange and discovery batch. | An ambiguous web registration stays unavailable even when one duplicate is disabled. Every product still requires its own exact permit. |
| D189 | Resolve the specialist's session and latest expiry among matching unrevoked gateway refresh grants within the same identity query. Check the issuer's canonical UTC date representation and cap expiry at both deadlines. | No second session lookup. The refresh grant must name the same client, user, workspace, session and audience. Missing or malformed evidence closes access. |
| D190 | Keep broad discovery paged and re-evaluate each product at exchange. | A multi-page catalog can change while being traversed. A listing never entitles its holder to a grant. A product can still refuse a current permit. |
| D191 | Compare query output to the independently paged directory, verify query plans and model changes between reads. | Tests cover the implementation and bounded interleavings separately. Database atomicity, a consistent primary, correct product ACLs and fresh issuance checks remain necessary. |

## D1 execution limit

A bundled Worker rehearsal rejected the first shape of the common table expression on a product lookup for a person. D1 counted each fixed `VALUES` row as a separate term when followed by `UNION ALL`. A local D1 comparison accepted four and five terms and refused six. The SQLite adapter alone passed all three.

Pass the identity placeholder and exact selector strings as one JSON parameter. Expand them with `json_each` and use at most one additional term each for live teams and requested products. The maximum is now three terms, independent of the number of memberships or product slots. Keep each original selector string intact, including client IDs with quotes or non-ASCII characters. The [bundled check](../../e2e/test/mcp-workers.test.ts) exercises all 32 allowed teams, grouped discovery, a single call, a change to the last team and an independent agent. Keep it in the release gates.

## Scope

The [authority reader](../../apps/accounts/src/mcp-boundaries.ts) takes a named product set for a targeted catalog lookup, a list, call or observation permit, or a batch of discovery permits. [Product rows](../../apps/accounts/src/mcp-product-slots.ts) use indexed joins. Only the issuer chooses these slots after gateway token verification. The separate gateway client authentication, signing-key lifecycle, audit and issuer signature are outside this query. Multi-product discovery returns separate product tokens and retains its per-app refusal behavior.

A revocation committed before the authority read affects the decision. A revocation during signing cannot recall bytes already authorized. Keep time limits, product ACLs and incident containment in place. If a combined read fails, return a controlled error. Never retry authorization from two independently sampled versions of the same state.

See the [query and decision evidence](../testing/mcp-evidence.md#independent-product-authorization), [specialist tests](../../apps/accounts/test/agent-layer-gateway.test.ts), [product set tests](../../apps/accounts/test/mcp-product-slots.test.ts) and [model](../../specs/tla/McpAuthority.tla). No table or protocol change is required.
