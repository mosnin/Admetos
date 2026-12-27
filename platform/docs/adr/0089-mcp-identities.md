# 0089 Current identity on each request

Branch decision, 27 December 2026. Extends [0080](0080-mcp-authority.md) and [0087](0087-mcp-key-metadata.md).

A search with a key first redeems the key, then loads the live directory and may need a list grant. A read also exchanges for its own product authorization. Each of those stages needs live data. Several database calls were reconstructing the same member, teams and connection one field at a time.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D66 | Read each ordinary OAuth, access key or agent identity from one current Accounts statement per resolution. | Indexed joins reduce database trips. The implementation depends on the Accounts schema. Re-run migration and adapter tests when this changes. |
| D67 | Carry role, team ids and membership version from the same read into the product grant. Keep every live check at redemption, lookup and exchange. | This prevents combining different versions in a single credential. In-flight work still has a revocation interval. Specialist sessions need extra checks. |
| D68 | Intersect with the current key scopes and clip its deadline again at exchange. Collapse identical consent records and refuse conflicting ones. | Changes can narrow an already redeemed token. A disputed consent needs review and fresh consent. Never combine permissions from several records. |
| D69 | Measure scheduled arrivals including wait time in two tenant layouts. Check each response, the number of audited key uses and product state. | A client that waits before issuing the next request can obscure backlog. A small local sample cannot predict capacity in other regions. |

## Snapshot boundary

[Membership reads](../../apps/accounts/src/mcp-identity.ts) join the current member, verified address, workspace, membership version and team ids. OAuth resolution also requires the current enabled client, MCP audience and applicable consent. The registered specialists client must pass its additional live session and refresh token check. Agent resolution includes registry status and Govern's active installation with the required scope.

[Key redemption](../../apps/accounts/src/access-keys.ts) starts with a digest lookup. Revalidation looks up only the signed key id and exact member and workspace. Neither query selects the stored digest. The resolved live membership must match the expected role, workspace, slug and membership version. The key's version at mint must still match that membership. Signing uses the same snapshot's sorted team ids, including the empty set. No team can be added by reusing claims from a request.

The complete request spans several independent systems. An identity read now includes workspace, team, personal and connection limits in [one database snapshot](0111-mcp-authority-snapshot.md). Installations, policy, and the product's own record checks have their own observation times. When a membership changes after the read, the issued credential still carries the earlier version. Product version checks, short deadlines and the next fresh resolution limit the effect. A system requiring immediate cut-off during a provider call also needs product or provider cancellation.

[Regression tests](../../apps/accounts/test/mcp.test.ts) count database statement preparations without recording parameter values. The [compiled workload](../../e2e/test/mcp-load.test.ts) has no external target, supplied secret, arbitrary RPC or configurable request rate. See [evidence](../testing/mcp-evidence.md#identity-and-issuer-work) for the counts and the limits of the comparison.
