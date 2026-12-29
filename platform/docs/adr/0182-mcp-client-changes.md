# 0182 Review private actions in a trusted client

Branch decision, 29 December 2026. A host needs to present the exact change to the user before sharing fields with the gateway. See the [SDK example](../../packages/sdk/README.md#review-one-private-change), [gateway comparison](0181-mcp-changes.md), [operation recovery](../specs/mcp-gateway.md#check-an-uncertain-write) and [finite tests](../testing/mcp-evidence.md#private-change-replies).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D789 | Add `reviewChange`, `discardChange` and `submitChange` to direct and OAuth connections. | A host can use the same confirmation flow across clients. It must supply its own trusted display and user decision. |
| D790 | Take one detached snapshot before awaiting proof, refresh or transport. Accept only enumerable data fields and bounded JSON. | Mutations while a request is in flight cannot change the proposal. Hosts must normalize application objects and unusual numbers explicitly. |
| D791 | Choose a fresh private 32-byte nonce in the client. Send a commitment, name and operation key first. | The gateway can check routing and the schema without seeing argument values in the preview. It still sees the tool, key, caller, timing and subsequent full request. |
| D792 | Match the private intent, name, complete preview, presented text, schema safety, supplied key and lifetime. | No local review on a mixed or ambiguous reply. Field semantics, provider state and domain authority remain product responsibilities. |
| D793 | Freeze the local presentation. Store the request separately in a weak map scoped to the connection. | The visible report contains private business fields. A saved or copied report cannot act as a submission token. A host restart loses outstanding reviews. |
| D794 | Bind direct calls to the same token through a nonce-specific digest. Allow in-place OAuth rotation in the same connection. | A fresh access token can continue a live authorization. The gateway still binds identity, lineage and the proof key. A second connection needs a new review. |
| D795 | Spend a recognized review before waiting, comparing the token or starting a request. Delete entries on discard and clear the map on session closure. | Concurrent attempts cannot race a refresh. Even cancellation or a local token mismatch can spend the review. A malformed outer call rejected before lookup has no effect. |
| D796 | Check time again after generating a proof. Always disable credential delivery on the two reviewed routes. | An interrupted host must check the outcome. A late proof never justifies relaxing the gateway deadline. |
| D797 | Require a complete matching RPC, private response digest, well-formed content and consistent gateway controls. | A partial result, unknown control or mixed response cannot confirm success. A future protocol may require a client update. |
| D798 | Distinguish an acknowledged result and a tool error with matching receipt header, metadata and declared provenance. | Both can have effects. Neither proves downstream completion. Keep returned output as data and preserve labels. |
| D799 | Return a hold only with its own receipt, correct target, obligation hashes, handle, route and valid time order. | Never treat a request for approval as a product result. An oversized hold without a handle remains unconfirmed. Do not open returned URLs. |
| D800 | Expose uncertainty without a response payload. Never retry, silently substitute another method or generate a new key after submission. | The host must recover using the original identity and operation key. Failure to confirm a result cannot rule out a committed effect. |

## What a receipt proves

A receipt identifies a decision made by the gateway's trusted policy service. Correlation relies on authenticated transport and the private request digest. The client cannot independently establish that the host asked the human, that a remote service faithfully reported an effect or that a policy officer approved it. The authorization server, gateway and products still enforce their own controls. The nonce, digest and object identity do not protect against arbitrary code running inside the trusted application.

Each accepted local handle admits at most one dispatch attempt. Two different hosts can hold separate handles for the same operation. The independent gateway reservation and product command store enforce their own unique operation identities. A response can be lost after either store commits. Check both when recovering and keep the original intent record under access control.
