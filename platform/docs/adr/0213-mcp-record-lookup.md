# 0213 Join the account lookup to the record permission check

29 December 2026. Accepted for the SDK's [optional local read target](../specs/mcp-local.md#join-a-record-check-to-a-lookup) and [generated D1 service](../specs/mcp-worker-starter.md). No existing product needs to enable this option.

For a single admitted record, the original D1 example made separate primary calls for the link and for record access. Both were available in the same database before redemption. A later access check has different semantics. It must observe any committed change at the time the record value is read.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1307 | Require `includeReadTarget: true` in product code. | Existing lookups may be generic identity services. They should never receive record arguments by accident. |
| D1308 | Preserve the two-argument lookup on ordinary adapters and listings. | A discovery request has no record target. Old callback arity and request data stay stable. |
| D1309 | Bind the local name to the parsed, frozen read object. | Product code receives one consistent set of defaults, distinct from raw JSON or caller-supplied service names. |
| D1310 | Keep using the same verified account key for lists and reads. | The record input cannot select identity. Joining a query adds a filter to the product's normal lookup. |
| D1311 | Check the tool again during authorization and retain the existing execution handoff. | A wrapper that drops or switches a target must stop before the domain query. |
| D1312 | Use an indexed inner join on the tenant, grant and record ACL. | Missing data or access stops the read at lookup. The query selects permission fields only. |
| D1313 | Store the initial result only against the specific immutable input object. | Avoid a shared result cache and avoid a string key containing potentially sensitive arguments. |
| D1314 | Consume the check once and match the request signal, kind, tool, actor, grant, revision, workspace and reduced role. | Protect concurrent requests from influencing each other. Missing, mismatched or already consumed checks fail. |
| D1315 | Keep both the SDK role and membership checks and the product role ceiling. | A local role cannot promote the signed caller. One admin-only record requires both authorities. |
| D1316 | Leave ticket admission and the final record query separate. | Product access can disappear while a ticket is consumed. A final primary query checks current access and selects the title in the same snapshot. |
| D1317 | Use the separate query as an independently executable reference path. | Compare accepted records and exact projections across every represented choice, including missing grants. |
| D1318 | Verify statement counts separately from latency. | Fewer primary calls save work, but logging, compilation and connection costs can change elapsed time. |
| D1319 | Compile both test services, use isolated D1 ledgers and replay the same signed fixture on each. | One service cannot spend the other's ticket. The reference entry exists only inside the benchmark's disposable directory. |
| D1320 | Rotate order and cohorts across repeated processes and include allowed and refused reads. | A hot second request or cheap refusal can skew a pooled result. Keep every observation and every cohort. |
| D1321 | Require matching product responses and final ticket counts. | Incorrect authorization or a stale database invalidates measurements regardless of speed. |
| D1322 | Use the join in the D1 example and leave other services opt-in. | The local comparison measures one schema. Independently hosted or distributed ACLs may need different consistency guarantees. |

Use [the evidence](../testing/mcp-evidence.md#record-lookup) to assess local cost. To revert an adapted service use the complete separate store, with both lookup and record authorization restored. Removing only the opt-in flag leaves the example unable to authorize any record. Neither variant caches live authorization decisions for later calls.
