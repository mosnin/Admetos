# 0180 Bind a product action to its reviewed definition

Branch decision, 29 December 2026. A release pin for a dynamic provider can intentionally allow new input fields. A person reviewing a particular action needs a narrower guarantee. Apply both comparisons. See the [product contract](../specs/mcp-product-guide.md#conditional-actions) and [tests](../testing/mcp-evidence.md#product-definition-checks).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D757 | Compare the entire native tool object, including provider input, output, descriptions, annotations, scope metadata and extensions. | A static provider projection alone could accept changed fields. A cosmetic edit may require another review. |
| D758 | Restrict the condition to declared, scoped, current-protocol writes, destructive and external effects. Exclude credential issuance. | Credentials have a distinct acceptance and withholding path. Read grants and recovery queries keep their own protocols. |
| D759 | Use a strict optional signed permit field and a matching private metadata field inside the signed request. | A missing or changed copy makes verification fail. A strict earlier permit reader refuses the claim. An independent port must demonstrate the same behavior before enablement. |
| D760 | Recompute permitted authority in Accounts. Recompute the live definition at the product. | The issuer knows grants and destinations. A provider can change after the issuer signs. The issuer alone cannot establish the current schema. |
| D761 | Require the precise private stateless request, one operation key, matching method and name headers, and a receipt reference. | There is one gateway serializer. Rejecting ambiguous or extended private representations also rejects intermediaries that reformat the body. |
| D762 | Inspect the compiled, immutable wire tool on typed products. | The handler and listing share one definition. The comparison needs no additional domain call. |
| D763 | Supply an independent local listing callback on existing adapters. Deny when missing or inconclusive. | A call handler may close over the write message. Reusing it for discovery could run the action before reservation. Legacy applications pay for a fresh local inspection. |
| D764 | Ask for one name. Accept one occurrence among any other entries in one complete successful listing. | Some existing services cannot filter by name. Ambiguous or paginated replies require a proper local lookup implementation. |
| D765 | Verify the delivered parameters around the legacy inspection and check cancellation and expiry before reservation and dispatch. | A verified request and an adapter message must still agree after asynchronous work. The product owns handler immutability and authorization throughout. |
| D766 | Preserve the existing command identity across guarded and ordinary actions. | Re-reviewing a definition cannot reset idempotency. A prior partial delivery can leave a key unavailable. |
| D767 | Stop on a changed or unavailable definition before product reservation. Keep the gateway submission if the action already left it. | Losing certainty does not justify another attempt. Reconcile the original key and business state. |

## Guarantee and limits

Assume the issuer and confidential gateway are trusted, products enforce the SDK checks, the command store has one authoritative primary and the product uses the checked implementation. For a conditional grant, the product can start a command only if the verified request digest agrees with the delivered parameters and receipt, both definition references agree, the current whole wire definition matches that reference, and the ordinary authorization and command checks succeed. This concerns the observed definition. A change in database contents, provider behavior or implementation with the same definition is outside this comparison. Enforce record versions, provider limits, transactional ACLs and outbox deduplication at the point of effect. This condition alone proves neither human approval nor exactly-once delivery.
