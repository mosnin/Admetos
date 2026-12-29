# 0211 Rehearse a mixed workspace and refresh ticketed listings

29 December 2026. Accepted for the [workspace gate](../testing/mcp-workspace.md) and ticketed metadata in the gateway. This decision leaves the deployed service registry and user grants unchanged.

In a rehearsal a product withdrew a local link inside an authorized query. The product withheld the result. A later strict group with a separate valid key stopped before policy. On a gateway instance with metadata reuse enabled, a subsequent budget check still suggested the withdrawn read could fit. The issuer had checked the key and ticket balance correctly. It could not see that the product's local grant had changed.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1269 | Reuse the eight-product test world with optional local factories. | This keeps existing manifests, handler behavior and registration checks on the path. More setup than a synthetic listing. |
| D1270 | Accept one to twelve additions in this gate. | This covers the independent product set and bounded test credentials. This fixture limit imposes no directory size limit. |
| D1271 | Require a single untrusted, scoped person read with exact arguments and a one-use ticket. | Minimize the first review. Other capabilities need separate evidence. |
| D1272 | Stage each service against the accumulated registry. Reject duplicate products and destinations. | Keep authority additive and ensure a product cannot redirect a peer. Test alternate releases separately. |
| D1273 | Retain the existing Govern issuer registration and separate policy service. | A person-facing service must have no control over gateway policy or agent minting. Policy decisions remain local simulations. |
| D1274 | Use local private dispatch and reject public resolution for the mixed run. | Test service selection without issuing outbound requests. Imported factory code itself must be trusted and isolated. |
| D1275 | Use the scoped owner, agent and member independently. | No identity needs every capability. Verify negative selections on each credential type. |
| D1276 | Check the native page, aliases and canonical reads separately. | A working canonical route cannot prove client visibility. Compare signed listing commitments with complete declarations. |
| D1277 | Associate each additional product with a separate SQLite ticket ledger. | Cross-check the number of product redemptions independently from grants. Cross-replica durability has its own test. |
| D1278 | Alternate gateway instances with different cache settings. | Separate issuer decisions from instance-local reuse. Network latency remains simulated. |
| D1279 | Cover each added service once with a built-in peer, then stage a withdrawal. | Mixed decisions exercise caller, policy, grant and result association. The last service is queried twice. |
| D1280 | Minimize initial member groups, built-in repetitions, credentials and preparation requests in order. | Capacity bounds are exact for these samples. Reordering independent fixture reads is safe. |
| D1281 | Require all tickets in each member group at the issuer. | A concurrent denial can halt the whole reservation. Successful reservation leaves delivery independent. |
| D1282 | Match unique receipts to the product header and tool, and compare audit multiplicities. | Detect lost or reassigned results even when counts agree. The fixture omits private receipts from its reports. |
| D1283 | Withhold a revoked query's data and retain its spent ticket. | Cancellation after admission cannot restore that operation's authority. Preserve the peer's outcome. |
| D1284 | Present a prior review from a second unspent credential after loss of a local grant. | A spent credential alone would conceal stale metadata. Require refusal, zero debit and a still-eligible sibling. |
| D1285 | Require an independent product listing for any grant that contains a ticket requirement. | An issuer lookup can validate the credential yet miss a product-local withdrawal. Broad and selected listings may both disclose availability. |
| D1286 | Isolate in-flight ticketed listings, preserve byte limits and share no completed entry. | Older work can finish for its original request. Independent callers pay another bounded trip. Ordinary static discovery retains reuse. |
| D1287 | Keep authorization checks at record delivery and the expiration boundary. | Even a new listing is an observation. Local ACL or membership changes can follow it. |
| D1288 | Publish only aggregate test outcomes. Keep owner fixtures private and disabled. | A passing local read does not attest to production storage, deployment, or authorization to release. |

## Revisit

Before expanding this gate to additional reads per app, account for repeated app IDs, per-input identity and the effect of overlapping retries. To reintroduce listing reuse for ticketed grants, first provide a product-authenticated, revocable indication of local visibility that covers membership and product ACL changes. Compare it against this live reference under delayed replies. Disabling metadata reuse is the conservative fallback. See the [test record](../testing/mcp-evidence.md#mixed-workspace).
