# 0164 Select reviewed reads

Branch decision, 28 December 2026. Extends [discovery](0157-mcp-read-plans.md), [read groups](0162-mcp-read-group.md) and [local reads](0163-mcp-local-reads.md).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D544 | Only accept the original complete SDK review for local selection. | A private weak index ties all rows to one successful check sequence. Copied, partial and cross-process reports require another review. This convenience check assumes trusted host code. |
| D545 | Freeze successful reports including schemas, scopes and guards. | The metadata shown to the user stays together with its comparison value. Consumers must copy arrays before sorting or updating them. Traversal is linear in the bounded report size. |
| D546 | Select one to six unique canonical names in caller order, across check groups. | A review partition serves discovery. Users can approve a smaller action. Map lookup costs expected constant time per name plus the selected copy size. |
| D547 | Return a detached version two check with the original guards and no new I/O. | The same SDK dispatch paths validate the exact name order. The copy remains private host state and requires separate approved arguments and provenance. |
| D548 | Keep fresh execution checks for every member. | Review can predate a withdrawal. Selection grants no authority, time bound, synchronization or automatic fallback. The gateway and the local data operation each enforce current access. |
| D549 | Share the local Accounts, gateway and service network between the capacity and adapter tests. | This catches integration mistakes in key issuance, signed product lists and execution across replicas. Test product registration and policy are synthetic. |
| D550 | Exercise withdrawal inside a query and deliberately present the stale group once in the harness. | Verify the healthy neighbor, complete absence of the withdrawn data, refusal before another policy request and revocation at the issuer. Stale replays are confined to tests. |

See the [SDK guide](../../packages/sdk/README.md#select-reviewed-reads), [adapter fixtures](../specs/mcp-local.md#verify-a-group-of-local-adapters) and [measurements](../testing/mcp-evidence.md#adapter-withdrawal).
