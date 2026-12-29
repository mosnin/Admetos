# 0190 Exercise the policy service on disposable data

29 December 2026. See the [owner procedure](../testing/mcp-policy-service.md), [gateway minimum](0188-mcp-policy-floor.md) and [spending rules](0189-mcp-mandate-evidence.md).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D920 | Export an executable service contract from `@admetos/conformance`. | Independent owners can run the same checks with their own test runner, storage and identity provider. |
| D921 | Accept a disposable fixture adapter. Ship no hosted vote endpoint or credentials. | Provisioning, impersonation, clock control and cleanup stay inside the service owner's isolated environment. |
| D922 | Generate new workspace, team, agent, person, grant, trace and approval IDs on each run. | An old state cannot satisfy a later run. The profile requires a fixture capable of seeding those identifiers. |
| D923 | Use only the reference rules, one extra team rule and a fixed clock. | Exact expected outcomes can detect both excessive access and a service that always denies. Real tenants may require more. |
| D924 | Validate every decision against the request, the gateway minimum, expected semantic obligations and unique receipts. | Approval order can vary. Counts, vetoes, exclusions and argument bindings must survive. |
| D925 | Read usage directly after successful and refused operations. | A receipt can claim a debit without a committed update. Tests need access to a disposable primary. |
| D926 | Compete for a single call with twelve simultaneous questions and check the next question. | At most one winner establishes safety in this run. Exactly one with coherent replies and records also checks availability. Transport errors leave the result incomplete. |
| D927 | Check independent record and recipient limits, missing cardinalities, exact exhaustion and revocation with a call left. | A call counter alone cannot determine coverage. No live business action is needed. |
| D928 | Read state after each ballot, on a foreign workspace and across the exact expiry boundary. | A vote acknowledgment cannot establish a durable approval. The adapter must wait for the sandbox's processing to settle. |
| D929 | Allow ineligible attempts to be refused, ignored or recorded with their true identity. Require all eligible votes. | Services can prevent self-approval at different layers. The independent counter still excludes requester and delegate. |
| D930 | Verify both named teams and distinct agent roles. Preserve recorded votes through terminal transitions. | Same-role agents cannot provide diversity. An independent refusal remains decisive. |
| D931 | Include extra Accounts requirements on an initial remote allow. Recheck and simulate executed, failed and refused reports. | The approval service must preserve the combined requirements. Product behavior has its own test track. |
| D932 | Bound the run, abort late callbacks and give teardown a separate deadline. | An adapter must honor cancellation and remove partial fixtures. A cleanup error fails the run. |
| D933 | Return counts or a fixed stage name with `approved: false`. | Routine evidence should exclude raw replies, credentials, voters, handles and exception text. Passing never grants access. |
| D934 | Exercise the HTTP clients using a local Accounts issuer, signature verification, approval fixture and conditional SQLite debit. Inject faulty responses separately. | The release can test the checker reproducibly. The actual Govern and Operate builds, delivery chain, storage and failover still require owner evidence. |
