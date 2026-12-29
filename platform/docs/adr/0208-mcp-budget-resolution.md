# 0208 Combine ticket checks with private discovery

29 December 2026. Accepted as an opt-in extension of [private resolution](0166-mcp-private-resolution.md) and [read budget checks](0207-mcp-read-budget.md).

A cold check originally made two trips to Accounts. The gateway retrieved the live directory and current ticket usage, then asked for listing tokens. When no matching listing can be reused, Accounts can perform both operations using the same live authority statement. A warm check can often skip the entire second operation.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1219 | Use the existing private resolution exchange for a cold budget check. | A new token type, public route and policy switch are unnecessary. The issuer and gateway must understand the same extension. |
| D1220 | Bind `checkBudget: true` to the canonical exchange. | Both peers require explicit intent and the matching response. Refuse a missing or unexpected budget. |
| D1221 | Derive canonical names from the exact listing targets. | A second selection could disagree with the first. Validate canonical order privately and restore user order in the gateway. |
| D1222 | Resolve the actor, product permissions, ledger and current restrictions together. | Each request gets its own fresh decision. Discovery consumes no action ticket. |
| D1223 | Restrict observations to eligible products with issued listing credentials. | Destination mismatch or refusal can remove a product after the first projection. Only actually listed names survive the final projection. |
| D1224 | Require the gateway binding, confidential client authentication and reviewed private routes. | The ordinary path stays available for other configurations. Make the choice before sending the exchange. |
| D1225 | Refuse any inconsistent envelope or failed exchange without fallback. | Avoid repeat issuance, stale state and ambiguity about the request that succeeded. A failure can stop a whole discovery wave. |
| D1226 | Keep a bounded presence index by verified credential digest and app. | One entry can summarise multiple current listings. No raw credential, balance, listing token or product data enters the index. |
| D1227 | Count active cacheable loads and retained entries. Remove references on rejection, eviction, release and expiry cleanup. | A failed load or a cold account cannot leave a permanent scheduling hint. Expired hints have no effect. |
| D1228 | Prefer the ordinary path when any static product might have reusable metadata. | A conservative hit can cost a trip. It avoids signing an entire wave on a warm path. |
| D1229 | Always recheck the owner for a provider-defined selection. | The provider's fields can change during a connection. A warm full catalog cannot substitute for a new provider schema. |
| D1230 | Keep the metadata key and live authority check independent of the hint. | A hint can affect cost, never permission. Concurrent discoveries can still finish between scheduling and use. |
| D1231 | Compare protocol and work before latency. | Require equal reports and one credential per permitted listing. Count issuer statements, transfers and product listings separately. |
| D1232 | Counterbalance dispatch order and product count in each workspace. | A sequence effect can otherwise resemble a gain from combination. Retain paired data with all trial positions. |
| D1233 | Check audit totals, read balances, policy calls and error counts in the same trial. | A faster response with skipped discovery, degraded checks or accidental debits fails the measurement. |
| D1234 | Retain the default separate budget lookup and stage the extension behind `MCP_BATCH_DISCOVERY=private-reads`. | Fewer issuer round trips can cost extra bytes. Local tail latency provides no regional guarantee. |

[Host contract](../specs/mcp-gateway.md#combine-a-cold-budget-check) · [Local measurements](../testing/mcp-evidence.md#budget-discovery-cost) · [Rollout](../runbooks/mcp.md#read-budget-rollout)
