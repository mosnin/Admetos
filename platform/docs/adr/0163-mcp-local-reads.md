# 0163 Product account and record checks

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D530 | Add an optional `@admetos/sdk/mcp-local` adapter for current product accounts. | Existing services can bind a local query to a reviewed read. Product owners still supply the actual account mapping and authorization logic. |
| D531 | Use the same closed schemas, pilot rules, signed verifier and current endpoint as the product SDK. | Listed schemas and invocation agree. Writes, mixed-use scopes, trusted output and unreviewed aliases remain outside the adapter. |
| D532 | Require one active link matching issuer, app, organization, principal kind, subject and client. | Identifiers from a different authority cannot select a record. The store must detect duplicates and independently verify every mapping. |
| D533 | Keep person and machine namespaces disjoint. Use the lesser person role and require an exact membership stamp. | A role reduction or delayed lifecycle update can stop reads until both sides agree. Two unstamped legacy records can still match. |
| D534 | Intersect the explicit tool list with reviewed authorization. Refuse unknown names or malformed rows as a unit. | Added product functions need review. Stale grants can temporarily hide even eligible reads. |
| D535 | Resolve one link per signed page or invocation. Share no live decision between requests. | One page can reuse the link across tools. Pagination incurs another lookup to observe changes. |
| D536 | Only an opted-in loader receives the verified service identity and parsed read arguments. | Other loaders retain their previous input surface. Instrumentation must forward the optional preparation callback. |
| D537 | Require a separate product record check on the exact frozen typed arguments before domain execution. | Denied records never enter the read. Authorizers must handle schema defaults in exactly the same way as queries. |
| D538 | Pass only local identifiers, effective kind and role, grant revision, tool and cancellation signal into the product. Consume the handoff once. | Parallel users or repeated requests cannot select one another's context. A replay still incurs a fresh lookup and could perform another read. |
| D539 | Demand a current authorization check and source projection in the same snapshot as the returned data. | The SDK compares tenant, actor, tool, grant and revision before exposing a value. An incorrect product join can still misstate ownership and needs independent review. |
| D540 | Keep links stable and advance the local revision on authority changes. | Removing and restoring an ACL still invalidates a pending read. The writer needs transactional updates and durable tombstones. |
| D541 | Ship a private CLI example using an empty SQLite schema with explicit tenant, actor and record links. | Owners can examine real queries and adapt their own storage. The disposable tests need Node 22.13 or later. |
| D542 | Check the generated project in the workspace and from packed artifacts. Verify indexed permission paths. | Distribution mistakes and accidental scans become test failures. Production query planning still needs representative data. |
| D543 | Exercise a finite permission model separately from signed, overlapping multi-workspace calls. | The first explores all configured combinations. The second exercises actual authentication and routing. Neither proves arbitrary product code correct. |

[Implementation guide](../specs/mcp-local.md) · [Local evidence](../testing/mcp-evidence.md#local-record-access) · [Two-workspace verification](0158-mcp-pilot-isolation.md)
