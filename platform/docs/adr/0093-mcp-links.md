# 0093 Bounded Connections discovery and selection

Branch decision, 27 December 2026. Extends [0079](0079-global-mcp.md). A large workspace can have more linked accounts than D1 permits parameters in one statement. A discovery request needs an eligible toolkit and route preference. Loading every linked account, sealed credential and grantee into the Worker would make that request grow with the entire workspace.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D84 | Query own personal links and exact grants at the database. Intersect both workspace ids and require active status. | Avoid transferring other people's accounts. Keep the SQL predicate and the independently tested permission function aligned. |
| D85 | Aggregate by reviewed toolkit, prefer a direct account where supported and include the instant-tool setting in the same statement. | At most one row per known connected toolkit plus one setting. Actual schema and provider availability can narrow the list. |
| D86 | Resolve the default execution link in one ordered query. Return only its applicable grant and recheck the result with the domain rule. | Stable selection with one row and no competing accounts in Worker memory. A grant may change after that read and before a provider finishes. |
| D87 | Keep management reads separate. Load grants for batches of at most 1,000 ids using a single JSON parameter. | The management page needs complete grant sets. Its total cost still grows with the number of connections. |

## Equivalence

The reference [mayUse](../../packages/contracts/src/connections.ts) first requires an active connection. A person may use their own link or a workspace link with a members or exact person grant. An agent needs an exact agent grant on either kind. An application needs its product grant and for personal links the matching delegated person. Each database branch has exactly that predicate. A granted link and a matching account must belong to the requested workspace. The [implementation](../../apps/connections/src/store.ts) binds all identity inputs and keeps a matching grant only for the selected execution row. The result cannot be used as a full grant list.

For [discovery](../../apps/connections/src/mcp.ts), grouping by toolkit and taking the maximum of a boolean is set existence plus logical OR. Multiple grants on the same link cannot change it. Only known direct toolkits may use a matching provider name as a direct route. The product still requires a configured adapter and usable tool schema. Instant tools require their workspace switch and a wallet.

For an implicit [call](../../apps/connections/src/service.ts), order eligible links by direct first where supported, then by self, workspace and other grants, then by creation time and id. This gives the same first link as stable sorting by owner preference and date on a list ordered by date and id, then stably partitioning direct links first. A direct-only tool refuses the best link when it is indirect. An explicit connection id still uses the full record lookup and owner check.

The existing owner and grantee indexes support these lookups. These are bounds on transferred rows, columns and bind parameters. Work inside D1 depends on the matching records and query plan. The [matrix and benchmark](../../apps/connections/test/mcp-visibility.test.ts) compare the projections with the TypeScript rules across all four statuses, three owner cases, two routes, sixteen grant sets and eight principal cases. A multiple-link test checks ordering and revocation. Run `pnpm mcp:bench:links` to inspect the local plans and compare complete record loading with projected reads.
