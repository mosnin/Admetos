# 0234 Application calls by role

29 December 2026. Extends [signed discovery](0092-mcp-product-discovery.md) and [the product inventory](../specs/mcp-products.md).

A successful listing proves that the gateway could find a definition for a principal. It leaves two practical questions open. Will a real request reach the intended policy decision, and can an allowed read return an authorized result? Product fixtures can answer both with bounded local state. A test that runs arbitrary installed actions would need separate controls for provider side effects, approvals and credentials.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1650 | Run one isolated Accounts workspace per owner, administrator, member and agent. | Identical actor classes can diverge later. Sign each role through the same services as ordinary client traffic. |
| D1651 | Give all three people identical product scopes. Mint the agent through the local Govern registration. | A permission withheld by role must stay withheld with the scope present. Delegation remains a different identity path. |
| D1652 | Start with the independently generated inventory and require exact set equality with the product listing fixtures. | A deleted operation must fail the gate, even if it would otherwise be skipped. |
| D1653 | Reuse the synthetic provider catalog across listing and invocation checks. Keep the discovery-only adapters inert. | This includes direct links, shared provider links and instant services. The connected state says nothing about a real installation. |
| D1654 | Use local domain services or seeded D1 rows to prepare actual records before gateway traffic. | An allowed call returning a missing record would give weak evidence. The fixture contains no live user data. |
| D1655 | Select only the required top-level fields of each example, letting the gateway supply native operation keys. | Adding a required field without example data can break the test. Validation of business meaning remains with the product. |
| D1656 | Inspect every read through the guarded search protocol in bounded groups. | Verify role exclusions, scoped details, complete names and distinct guards before delivery. This adds discovery work. |
| D1657 | Refuse a different operation's guard on every eligible read. | A successful second attempt must depend on the matching operation. A stale check cannot reach policy. |
| D1658 | Refuse every non-read through the read wrapper. Probe hidden names through the compatibility wrapper as well. | An invisible operation must remain inaccessible even to a client that knows its name. |
| D1659 | Preview each eligible change, reject a changed operation key, then submit the matching request to a denying policy. | Verify live review and action binding without exercising a mutation. |
| D1660 | Cover the credential operation separately. Check the default host refusal before testing the explicit capability under denial. | Cards can issue a credential. That operation cannot use the guarded change path. Neither test requests product execution. |
| D1661 | Keep one policy counter across denials and allows, verify identity, workspace, scope inclusion, effect and argument digest. | A transient failure or malformed request cannot count as a policy refusal. |
| D1662 | Keep a second barrier at the local service boundary. Permit only metadata and the next exact authorized read. | An unexpected dispatch is both stopped and counted. The final delivery count catches swallowed exceptions. |
| D1663 | Check the signed call permit and exact product scope. Match its receipt header to the allowing decision. | A valid response alone cannot show which authorization the gateway forwarded. |
| D1664 | Require a fresh decision and trace for every policy attempt within a workspace. | Policy decisions are never replayed from a discovery cache. The test uses the local policy implementation. |
| D1665 | Require result assertions per product and compare the ordered provider executions as a separate check. | The tests distinguish a seeded record, a valid empty result and a call that never reached the provider adapter. |
| D1666 | Verify the presence and source of the untrusted-output label, and its absence on trusted definitions. | A caller needs accurate provenance even when the returned document is empty. |
| D1667 | Set the workload allowance only in the exhaustive fixture and advance the test provider's clock between small batches. | Release checks cover functionality. Use isolated benchmarks and rate tests for capacity and throttling. |
| D1668 | Emit only public operation names, provider slugs, actor classes and counts in the coverage record. | No arguments, results, bearer values, operation keys, receipt references or workspace identifiers are necessary to compare coverage. |
| D1669 | Include the test in the release command and retain a standalone command for individual checks. | New products must add examples and assertions. A live activation still needs reviewed installations, policy and independent product evidence. |

See [observed application calls](../testing/mcp-evidence.md#application-calls-by-role).
