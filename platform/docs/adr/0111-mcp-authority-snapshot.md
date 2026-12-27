# 0111 Resolve the caller and permission limits in one database read

Branch decision, 27 December 2026. Extends [0089](0089-mcp-identities.md), [0090](0090-mcp-teams.md) and [0100](0100-mcp-client-admission.md).

A caller's permissions depend on both live identity and saved settings. Fetching identity at time `t` and reading the rules at `t + δ` can combine two different database states. It also requires an extra round trip to the primary on every directory read and exchange. The gateway must still recheck current authority whenever it requests a grant.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D163 | Read the unique caller row and its current workspace, team, person and connection limits within one SQLite statement. Use the same resolver for catalog, product, discovery and graph requests. | The identity and rule reads share a snapshot. Each new request still goes to the primary. Verifying the signed bearer, the specialist session, app installation and downstream permissions remain independent checks. |
| D164 | Derive the team selectors from the live membership inside the statement. Use server-computed tuple selectors for fixed targets. Keys and OAuth clients include the member id. Agents receive exactly the workspace and agent limits. | Changes to team membership apply on the next read. A bearer cannot supply its own list of applicable rules. The selector lookup uses the existing composite index. |
| D165 | Return the single principal once, plus one slot per expected target with its own rule or explicit absence. Keep registration revision and rule revision in separate columns. | Up to 32 team limits plus three other limits can total 3.5 MiB. Aggregating them into one SQL value would exceed a D1 row limit. This shape also avoids repeating client metadata across rule rows. |
| D166 | Rebuild the expected set independently from the verified subject. Require exact set equality, workspace match, valid revisions, unique keys and strictly decoded documents. Accept inherit for a missing stored rule only when the corresponding result slot explicitly indicates absence. | A partial result, mismatched tuple or damaged document stops authorization. Ordering does not matter. Duplicate document text can still share a parser result inside this request. |
| D167 | Keep key redemption and the single-statement key audit independent. Pass only the resolved subject and the evaluator to grant construction. Never persist this snapshot on a subject, attach it to a JWT or reuse it across requests. | A later token exchange must observe any revocation, registration change or narrower ceiling. The short-lived grant still needs product-side checks. |

## Why the result is complete

Let `E` be the set of required selectors reconstructed from the current verified caller. Its cardinality is `2` for an agent and `3 + n` for a person in `n` distinct teams, with `0 ≤ n ≤ 32`. A SQL left join on the indexed pair of workspace and selector yields a matching document or a null record for each requested selector. The validator checks that the result length equals the size of `E`. For each slot it removes exactly one member of `E`, rejecting any unknown or repeated target. A successful traversal exhausts the set. An explicit null match maps to the compatibility default. Any other match must carry that exact selector, a positive safe integer revision and a valid document.

The existing intersection evaluator consumes the ordered documents after these checks. There is no union of privileges across teams. The proof covers completeness of the rows returned by the trusted primary and the mapping to a verified subject. It cannot prove correctness of arbitrary database contents or eliminate races across independent services. A change ordered after this read becomes visible to the next authorization read. Previously issued grants remain subject to their own deadlines and product enforcement.

## Implementation and rollout

- [Identity query](../../apps/accounts/src/mcp-identity.ts), [snapshot construction](../../apps/accounts/src/mcp-boundaries.ts) and [subject verification](../../apps/accounts/src/mcp.ts).
- [Permission tests](../../apps/accounts/test/mcp.test.ts) count statement preparations for OAuth, keys and agents, check the generated SQLite query plan, and exercise a member of 32 teams. [Team tests](../../apps/accounts/test/mcp-team-scale.test.ts) compare repeated and distinct rule sets against the separate permission reader, including a changed team limit. The standalone permission reader remains available to the editor and tests.
- Run `pnpm mcp:bench:authority` and `pnpm mcp:bench:teams`. Check both [local SQL counts](../testing/mcp-evidence.md#identity-and-issuer-work) and deployed D1 duration, returned bytes and rows read. Fewer round trips do not by themselves establish lower tail latency.
- The code uses SQLite JSON functions and materialized common table expressions. Rehearse against the actual staging D1 build before promotion. No additional migration, external scope, token format or permission-setting format is introduced. A rollback to the prior reader restores the separate reads.
