# 0255 Cover the complete service set in a release inventory

31 December 2026. Completes [expanded service review](0251-mcp-service-review-limits.md) and records the [private policy authority](0254-mcp-private-policy.md) in a target build.

The review accepted more than twelve independent services while the CycloneDX generator still rejected the thirteenth. This stopped a larger release at the build step. A second distinction matters when the authority is private. The gateway depends on the Govern service even though the operator builds no Govern code here.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1934 | Mirror the deployment bound in the inventory generator. | The sum of managed record additions and owner services is at most 64. The record subset stays bounded at twelve. |
| D1935 | Keep owner entries for suspended products. | The inventory remains useful for incident review. Only enabled owners get a direct gateway edge. |
| D1936 | Add one external service entry for a private policy authority. | Govern consumes no product, list or tool slot. Its release and conformance digests are present without a Worker name, address or credential. |
| D1937 | Keep separate counts for compiled Workers and external dependencies. | Counting a dependency as a local binary would misrepresent the build's coverage. The operator must obtain the external software inventory separately. |
| D1938 | Recompute active references and check both membership and cardinality in the offline build. | A set alone could hide a duplicate. A count alone could miss a substitution. |
| D1939 | Check the activity flags and evidence digests separately from graph edges. | Readers relying on an entry and readers following a dependency must agree about its use. |
| D1940 | Test both service boundaries, mixed additions and a separate policy authority. | A target with 64 owners can legitimately produce 65 service entries. A sixty-fifth product addition fails. |

## Invariant

For owner app IDs `O`, suspended apps `S` and optionally `P = {policy}`, the inventory service keys are `O ∪ P` and the gateway's service references are exactly `(O ∖ S) ∪ P` with multiplicity one. The policy identity is reserved, so these sets have sizes `|O| + |P|` and `|O| − |O ∩ S| + |P|`. Managed record Workers are compiled components. The generator checks `|O| + managed ≤ 64`. It sorts owner IDs once and processes each descriptor once. Service graph validation takes linear expected time and space in the number of entries, independent of the number of available tickets.

See the [inventory workflow](../runbooks/mcp-owner-targets.md#size-a-private-release) and the [boundary checks](../testing/mcp-evidence.md#complete-service-inventory).
