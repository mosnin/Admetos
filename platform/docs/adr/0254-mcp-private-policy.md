# 0254 Reach Govern through a private Worker binding

31 December 2026. Extends [policy enforcement](0025-policy-before-every-call.md) and [approval waitpoints](0026-pinned-tools-and-approval-waitpoint.md).

An operator running both the gateway and Govern in one Cloudflare account may want to keep sensitive decision inputs and approval handles off public routes. Selecting a private service must preserve the same decision point and outstanding approvals. An outage during a change of transport must leave the calling agent with no additional authority.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1919 | Keep the existing HTTPS transport by default. | Govern is independently operated. Existing deployments can continue to use their current endpoint. |
| D1920 | Require both `MCP_POLICY_TRANSPORT=service` and a dedicated `MCP_POLICY` binding. | Each ambiguous state, including an orphaned binding, fails configuration checks. Removing both is an explicit change back to HTTPS. |
| D1921 | Restrict the private mode to enterprise deployments. | A fixed development bearer must never reach a private production authority. |
| D1922 | Retain `POLICY_URL` as the exact HTTPS base on both routes. | The private Worker sees the expected request URI. The service port checks origin and user information and uses manual redirects. |
| D1923 | Reuse the Accounts credential, request trace, time budget and response validation. | The binding restricts where a message goes. Govern still has to authenticate the gateway, evaluate policy and protect the ledger. |
| D1924 | Route enforcement, approval creation, lookup, outcome reporting and the console lookup through the same selector. | A private deployment must have no second approval route, including when an operator opens a decision from Accounts. |
| D1925 | Never fail over to a different transport on error. | A retry elsewhere could reach a stale decision service or repeat a mandate debit. Lost responses require reconciliation. |
| D1926 | Include both configuration values and the binding identity in isolate cache comparisons. | A removed or replaced service invalidates future use of the previous runtime. In-flight calls retain their original transport. |
| D1927 | Derive the service name from the target namespace. Require the `McpPolicy` entrypoint. | The compiler offers no app, manifest or agent a way to nominate a Worker for a policy credential. |
| D1928 | Have standalone preflight take the expected Worker name separately. | A changed binding cannot supply its own expectation. The check covers the rendered inventory, including nested environments and suspended apps. |
| D1929 | Commit to two distinct digests for the Govern release and the conformance record. | A change to either requires review. A digest by itself establishes neither the publisher's identity nor a passing result. |
| D1930 | Block a routine rollout comparison on a transport or evidence change. | The operator must check outstanding approvals, mandates, consumer isolation and rollback before a separate migration. |
| D1931 | Use a named, route-free Worker in local tests and reject outbound traffic from both gateway replicas. | Any fallback fails the trial. A test-only control binding lets the existing suite exercise votes, outages and recovery. |
| D1932 | Remove the driver callback in the private load fixture. | The fixture verifies the service token and evaluates the reference floor directly. Timing excludes a production policy engine, its rules and remote ledger writes. |
| D1933 | Keep arrival schedules, concurrency bounds and assertions common to both fixtures. | Count drops and failed admissions separately. Emit aggregate causes after a failing phase without printing requests or service responses. |

## Safety condition

Let `H` be HTTPS mode, `S` be service mode, `B` be a valid dedicated binding and `E` be a valid enterprise deployment. For an otherwise valid configuration, the accepted cases are `H ∧ binding absent` and `S ∧ B ∧ E`. They are disjoint. A broken binding is present and invalid, so it satisfies neither case. The selected transport is fixed at composition. Any reachable policy operation has one selected route, even if the attempt yields no reply.

This condition concerns transport selection. A binding does not prove the remote version, enforce revocation there or make an approval durable. See the [external service contract](../specs/mcp-gateway.md#private-govern-transport), [target pins](../runbooks/mcp-targets.md#private-govern-review), [operator drills](../runbooks/mcp.md#private-govern-rollout) and [local checks](../testing/mcp-evidence.md#private-govern-transport).
