# 0207 Check read tickets before a group

29 December 2026. Accepted for local release. [The protocol](../specs/mcp-gateway.md#check-tickets-before-a-read) preserves discovery and preparation for existing clients.

Two hosts can prepare the same list. If one uses a ticket, submitting the original group from the other can consume the remaining tickets and return a partial result. A host should be able to check before making that decision. There is still a race after the check.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1199 | Add `includeReadBudget` to exact `admetos_search`. | Hosts find the feature through the existing schema. The public tool count stays fixed. |
| D1200 | Version the opt-in result as `readCheck: 3`. | Versions 1 and 2 keep their strict schemas. Reject an older reply to a budget request. |
| D1201 | Take one to six distinct canonical names and no arguments. | Only the owner and the actual execution path need record inputs. This check cannot tell if the arguments match. |
| D1202 | Preserve guards and schema completeness. | A previously issued tool may still be listed. Track whether the group fits separately. |
| D1203 | Obtain current counters in the authority statement. | The observation includes membership, registration, policy and installation at one database snapshot. No second lookup or ledger mutation. |
| D1204 | Use the private delegated directory with a bounded POST. | Exact names stay out of URLs. The public route refuses this operation. Issuer support is required. |
| D1205 | Require canonical UTF-8 with a 4096-byte limit and a fresh nonce. | Reject duplicate fields and stale, misrouted or unsupported replies. The request digest correlates the response on a trusted binding. |
| D1206 | Bind the expected mode to the verified credential. | A mismatched budget can never silently lift a limit. Older issuers fail this check. |
| D1207 | Use the original reviewed or signed input order. | Removing or reordering tools never shifts a surviving name to a different ticket. |
| D1208 | Read the consent history shared by all access and refresh tokens. | A rotated credential cannot restore spent OAuth tickets. |
| D1209 | Validate a per-tool key mask against the issuer count. | An inconsistent counter fails the check. An exhausted key still fails at redemption. |
| D1210 | Bind agent counters to the issuer, signed run and original expiry. | Another approved run remains independent. A missing run row is fresh only after authenticating the run. |
| D1211 | Return spent names only among requested, currently listed reads. | A product or a policy can still remove a declaration. The private projection is narrowed again after discovery. |
| D1212 | Cap shared availability at the listed width. | Hosts can determine fit without learning the unused headroom of a large grant. Never add results across groups. |
| D1213 | Define fit as complete schemas and enough issuer tickets. | Access, field restrictions, billing, policy and delivery remain independent. No reservation is made. |
| D1214 | Keep status outside metadata caches and listing coalescing. | Warm descriptions still need a live decision. A fresh list may require a separate listing exchange. |
| D1215 | Preserve authorization and the atomic debit on every call. | Concurrent observations can both fit. A call can still fail or finish partially. |
| D1216 | Let the SDK expose a prepared group only on fit. | An incomplete, malformed or depleted result cannot become an executable group by default. Hosts make a separate decision to run it. |
| D1217 | Add an offline request builder and agent instructions. | Operators can compare or check tickets without copying arguments or secrets into discovery. Stop if the required capability is absent. |
| D1218 | Verify bounded projections with a separate counting model and compiled replicas. | The model checks the finite ticket space. Concurrency and actual host or regional behavior need their own evidence. |

## Verification and rollout

See [finite and integration evidence](../testing/mcp-evidence.md#read-ticket-availability) and [deployment order](../runbooks/mcp.md#read-budget-rollout).
