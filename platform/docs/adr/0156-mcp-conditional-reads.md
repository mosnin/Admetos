# 0156 Compare a read with the contract a host inspected

Branch decision, 28 December 2026. Extends [selected discovery](0155-mcp-selected-discovery.md). See the [host protocol](../specs/mcp-gateway.md#condition-a-read-on-an-earlier-check), [client example](../../packages/sdk/README.md#condition-a-read-on-a-previous-check) and [tests](../testing/mcp-evidence.md#conditional-read-verification).

A product read is a potentially consequential disclosure even when it leaves stored records unchanged. The host can receive an input schema, deliberate and then use a different connection or observe a changed provider definition. A current permission check alone cannot express the requirement that the observed contract still match.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D446 | Offer `includeReadGuards: true` on an exact read check. Confirm version 2 explicitly. Keep the ordinary version 1 response unchanged. | Older clients validate strict objects. A host requiring this comparison must refuse a missing capability or a downgraded check. |
| D447 | Return one `ifReadMatches` value per listed entry. Disallow it on gaps and refuse duplicate values. | Only a confirmed schema can serve as a basis for comparison. Missing or oversized details require separate review. |
| D448 | Cover the issuer, gateway mount, verified actor, workspace, membership, connection, delegation and public consent grant where available. | An unrelated credential with equivalent scopes can have different authority. Token issuance and refresh noise would cause spurious refusals. A new grant of the same public client is a different comparison. |
| D449 | Include the current product target, protocol, effective declaration and safe tool definition with the actual provider input. | A provider-owned schema can change within a compatible release. Conservative checks include visible descriptions and array order. The value does not cover arbitrary unexposed product state. |
| D450 | Use a domain-separated canonical digest, carried privately as an equality condition. | No new signing key or server-side state is needed. The value is reproducible and potentially linkable. It cannot attest to an approval, previous observation, elapsed time or data freshness. |
| D451 | Accept a condition only on the canonical product name in `admetos_read`. Reject a misplaced condition inside the read’s product arguments or wrapper metadata. | Control fields cannot silently become product inputs. Applications using that top-level argument will need a different name for this wrapper. |
| D452 | Recheck the current directory and selected signed product listing on every conditional call. Skip retained metadata and allow concurrent equivalent confirmations to share one flight. | Even static products can remove records or change current visibility. A warm conditional read pays for the extra exchange and listing. |
| D453 | Compare before the policy request and any business dispatch. Preserve the existing policy, provenance, receipt, signed call and product checks. | A condition only narrows an attempted read. It conveys no stable permission across two calls. A matching check still requires authorization. |
| D454 | Introduce separate SDK preparation and execution methods. Validate the complete ordered request, input values and comparison set before sending any business arguments. | The SDK can catch ordering and partial-result mistakes. The gateway alone can recompute connection-specific values. Trusted code must retain the actual inspected response. |
| D455 | Stop scheduling unstarted conditional reads after any failure. Preserve results for admitted peers. | Concurrency can deliver data before a sibling fails. Use one slot when later reads must wait for each prior response. No comparison is a distributed transaction. |
| D456 | Support proof-bound sessions, access keys and agents under the same checks. Expose the check to matching workflows only after host approval validation. | Credential refresh cannot mutate the queued inputs. Account, use and cost checks still apply to a provider-shaped comparison. |
| D457 | Default the offline workflow builder to request conditions. Explain the older inspection path separately. Render only a status in the static search view. | The console cannot produce valid live conditions. The host receives private values and must limit their disclosure. The offline practice service still has no execution path. |

## Scope of the check

Let `X` be the equality of the connection and observed read tuple between the two discovery assessments, under the usual assumptions about digest equality. Let `A` be all existing requirements to accept a read. Supplying an equality condition can only admit entries in `X ∩ A`. The gateway re-evaluates the same existing authorization path after checking the condition. It sends only the business inputs and normal delegated metadata. The condition never enters the policy request or downstream action.

Two consecutive successful checks may straddle a permission, code or data change. A change that is reversed before the next observation may go undetected. A provider can continue using its schema cache, change the account behind an unchanged schema or change semantics without changing the declared metadata. The product is still responsible for the safety of the specific operation. For an exact record revision use a product-supported version condition. Never infer cross-product atomicity, price, recipient or financial approval from a digest.
