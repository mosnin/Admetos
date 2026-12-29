# 0214 Compose private services against a shared registry

29 December 2026. Accepted for offline review. See the [operator workflow](../specs/mcp-service-composition.md) and [finite checks](../testing/mcp-evidence.md#private-service-composition).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1323 | Bind all proposals to one exact v2 registry. | Teams can review concurrently. Any base change requires everyone to review that base again. |
| D1324 | Verify a strict, independently retained set of operator pins. | An owner cannot supply their own membership, exemption or deployment path. A separate controller must protect the pins. |
| D1325 | Pin app ID, publisher class and the whole service proposal for each addition. | Detect a changed trust claim even when a manifest field has no effect on routing. The operator still verifies ownership. |
| D1326 | Use the same static review, release record and proposal construction as individual staging. | A stronger or weaker check in just one workflow could create incompatible IDs. Individual stage remains the reference. |
| D1327 | Start with private transport and fixed single-use person reads. | This path can propose a single bounded read list. Changes, agents, live reads, provider exceptions, public routes and upgrades require their own reviews. |
| D1328 | Cap at twelve products and 64 total reads per set. | Match the existing read list. Larger rollouts need fresh, independently reviewed stages against each resulting base. |
| D1329 | Require distinct hostnames including across disabled rows. | Keep a service from borrowing another's destination via port or path changes. This conservative check excludes shared hosting and cannot prove separate ownership. |
| D1330 | Reject reserved names, duplicate IDs, missing, additional and repeated reviews. | No implicit selection by order, last write or partial success. Operators must curate a closed input directory. |
| D1331 | Use fixed filenames and bounded, unique-member JSON for CLI inputs. | Control what is read without running owner code. Protect the input tree against concurrent writes separately. |
| D1332 | Preserve every existing row and its relative order. | Sorting an entire registry could change unrelated rows in an existing review. The new records alone have a stable order. |
| D1333 | Merge in ascending app order before the first greater existing ID. | This is the lexicographically first allowed result and limits reorder noise. The base need not already be sorted. |
| D1334 | Validate the complete merged registry, then recover each singleton by projection. | Removing other additions preserves all member checks, unique keys and the size bounds. This rule must be revisited for any future cross-row dependency. |
| D1335 | Encode each canonical row once, then hash complete ordered projections sequentially. | Preserve all original IDs without repeated schema parsing or simultaneous large digest requests. Hashing still reads one full input per reviewed projection. |
| D1336 | Bind the combined read list, release identities, authority bindings and registry digests together. | The same registry can arise from different owner evidence. Each distinct set gets a separate review. |
| D1337 | Require an independent combined ID and the complete resulting registry to reproduce the decision. | An accepted singleton cannot authorize an arbitrary subset. Check-to-use protection still belongs to the deployment controller. |
| D1338 | Open a new private candidate exclusively, outside the reviews. | Avoid overwriting the baseline or silently changing the evidence. Consumers must check exit status, the result and retained IDs. |
| D1339 | Keep runtime behavior, grants, registration and deployment separate from composition. | A release proposal cannot create permission, activate a route, select a policy service or certify an ACL. |
| D1340 | Exercise the individual command, packed CLI, subset matrix, mixed workspace and scale cases. | Cover distinct failure modes. Local work, synthetic tenants and finite observations leave live behavior for target-specific review. |

## Order and reproducibility

Let the original sequence be B and let A contain the distinct new IDs. Any stable output has two choices for its first element when both sets are nonempty. It can use the head of B, or any available new ID. The smallest feasible ID is the smaller of that head and the minimum of A. No later choice can compensate for a larger first ID in lexicographic order. Induct on the remaining length. The same argument covers the empty tails. With additions sorted, one pass through B and A constructs the result.

For any new ID x, the existing IDs preceding x are exactly the initial segment of B before its first ID greater than x. Deleting any other additions preserves that segment. Therefore projecting the combined result onto B and x gives the individual staging order even if B is unsorted. Distinct hostnames imply distinct destinations for each addition. Count, unique-row and serialized-size limits remain satisfied after deleting rows. The logic is specific to this schema and add-only operation.

For b existing and k new products, placement costs O(k log k + b + k) comparisons. With S bytes of canonical registry text, generating all historical digests requires O((k + 2) S) bytes of hashing. A previous stage ID commits to the full registry. A different commitment would require a versioned migration. During recomputation there are O(S) registry bytes plus the input, per-product evidence and review records in memory. Account separately for JSON object overhead, schema validation, UTF-8 conversion and the host runtime.
