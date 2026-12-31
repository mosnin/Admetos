# 0256 Authenticate and reconcile requests at the policy service

31 December 2026. Extends [private routing](0254-mcp-private-policy.md) and the [independent policy check](../specs/mcp-gateway.md#independent-policy-check).

Govern can use the same receiver for HTTPS and a private Worker entrypoint. Both need to recognize the exact grant Accounts issues to the gateway. Approval creation can persist work, enforcement can spend a mandate, and reporting can update an existing record. The consequences of accepting the wrong message survive the network request.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1941 | Publish the receiver as `@admetos/sdk/mcp-policy`. | Product handlers remain independent. The policy owner supplies its own engine and authoritative ledger. |
| D1942 | Take a fixed HTTPS base, issuer, confidential client identifier and pinned key resolver from deployment configuration. | No request can choose the validation keys, mount or authority. A change requires deployment review. |
| D1943 | Accept only the four methods, exact paths and canonical parameters used by the gateway. | Encoded identifiers have one spelling. The organization and approval handle select one record. |
| D1944 | Require a signed ES256 `at+jwt` with a key identifier and the exact Accounts machine claim set. | The authenticated caller is the gateway. The subject, authorized party and client identifier must agree. A token profile change requires coordinated release. |
| D1945 | Require the exact policy scope, a single policy audience, the gateway app and a positive lifetime of at most 300 seconds. | A user token or a broader grant would confer unreviewed authority. Allow at most five seconds of future issue time. |
| D1946 | Authenticate before parsing the request body. Limit the wire input to 256 KiB. | This bounds parser work and keeps credentials out of the operation arguments. Edge admission must also bound unauthenticated traffic. |
| D1947 | Require the exact compact JSON representation sent by the gateway and lossless contract parsing. | Duplicate members, ambiguous numbers, extra nested keys and encodings can change the meaning of a decision. Independent writers must use the same representation. |
| D1948 | Reconcile each submitted trace, agent role and membership representation before dispatch. | A person cannot have the agent role. An agent must present its Govern ID and cannot assert a person's teams. |
| D1949 | Compare the answer with the original input, independently of the object passed into the implementation. Reject duplicate fields, lossy counters and undeclared decision fields at the gateway. | Mutation in a policy module must never change what the receiver considers a matching decision or approval. |
| D1950 | Require the organization, handle and argument commitments to match. On creation also compare the expiry and exact obligations. | Receiving a successful HTTP status cannot justify a different hold. A lookup still requires checking the original record before delivery. |
| D1951 | Enforce the maximum lower bound of all reason codes and the existing policy floor. | A denial reason rules out an allow or an approval. An approval reason rules out a plain allow. A service cannot return the gateway's own outage marker as evidence. |
| D1952 | Keep the existing mandate, approval coverage and trace checks independently mandatory. | A more restrictive label alone cannot justify spending authority or lifting a platform requirement. |
| D1953 | Apply deadlines of 1.5 seconds for decisions and 3 seconds for approvals. Propagate cancellation to the owner. | The caller can stop waiting even if an operation ignores its signal. A timeout cannot tell us whether a transaction committed. |
| D1954 | Return empty, non-cacheable errors and bound success bodies. Test the receiver with real test grants through both routes. | This limits accidental disclosure and keeps the fixture and published implementation aligned. External service certification remains separate. |

## Decision rule

Order `allow < require_approval < deny`. Associate each valid reason with its minimum level. The maximum over a set is associative, commutative and idempotent. Reordering reasons has no effect and adding a reason cannot decrease the bound. The code also rejects an unavailable marker, duplicate mandate applications and incompatible mandate evidence. The policy owner must still verify live membership, taint, votes and atomic spending. A consistent response can still be wrong about those facts.

See [service checks](../testing/mcp-policy-service.md#receive-policy-requests) and [coverage](../testing/mcp-evidence.md#policy-receiver-and-credential-lifecycle).
