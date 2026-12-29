# 0217 Run independent services through the compiled gateway

29 December 2026. Accepted for local verification. See the [operator commands](../runbooks/mcp-owner-targets.md#local-runtime-check) and [observed results](../testing/mcp-evidence.md#independent-worker-runtime).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1385 | Build the trusted repository fixtures before constructing the synthetic submissions. | The test never loads an owner-supplied module, even after a successful intake. |
| D1386 | Compare each running fixture's JavaScript digest to its reviewed descriptor. | Bound the trial to those measured bytes. This gives no authority over a live provider binding. |
| D1387 | Exercise both a first-party installation and an organization administrator's reviewed installation. | The private transport alone grants neither kind of enrollment. |
| D1388 | Use two nested mounts, a different record schema and multiple tools in one product. | Catch hard-coded assumptions about path, scope, name, schema and one-to-one service mapping. |
| D1389 | Use independent local D1 stores and the SDK redemption SQL. | Inspect actual per-product usage. The product remains responsible for its own data migrations. |
| D1390 | Cover multiple tenants with identical grant names and record references. | Require exact workspace and subject matching before returning any field. |
| D1391 | Check visible operations on listing and the exact authorized record on execution. | Listings have no parsed record input. Recheck the grant during the final query. |
| D1392 | Include a request with one unselected argument before every valid group. | Verify refusal without consuming a sibling ticket or relying on client-side input validation. |
| D1393 | Demand distinct receipts and exact product ledger counts after success. | A list of tool names would miss duplicate and missing redemptions. |
| D1394 | Repeat the group through another gateway instance. | The remaining authority belongs to the key in Accounts. An exhausted key fails authentication. |
| D1395 | Suspend one independent service and one built-in service in a second target. | Exercise a still-valid key with an unused ticket that cannot reach the suspended product. |
| D1396 | Pin the complete independent inventory while requiring signed support for the active set. | Test the effect of withdrawing an independent product owner's decision and changing the reviewed target. |
| D1397 | Check the exact request totals, visibility, masks and denial cases independently. | The finite replay specifies the covered observations. Other calls, roles and network conditions still need verification. |
| D1398 | Keep product code, ingress and deployment checks separate from the local fixture. | Synthetic trials supply reproducible examples for teams without granting a production entitlement or loading a submitted service. |
