# 0138 Confirm the issuer's public verification key with the principal

Branch decision, 27 December 2026. Extends [the issuer snapshot](0116-mcp-exchange-snapshot.md) and [the private issuer binding](0131-mcp-sender-proofs.md). See [the rollout procedure](../runbooks/mcp.md#issuer-verification-rollout).

Accounts verifies every gateway subject. Repeated private directory lookups and exchanges previously required a separate call to the issuer's own JWKS endpoint before reading the principal. The public key that verified a recent signature can be a comparison input for that primary read. An older key may have rotated or been retired.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D305 | Opt in on the private `McpIssuer` binding only. Keep one public verification hint per Accounts instance for up to 60 seconds of eligibility. Only retain a unique, recognized ES256 public projection after normal verification. | Bound memory independently of connections and workspaces. A public bearer, unknown format or operator opt-out continues through the ordinary JWKS path. |
| D306 | Verify every signature and the complete existing claim policy with JOSE. A provisional match must identify the same key and pass a second, live database comparison before the result can leave the resolver. | No token, authorization or revocation result is memoized. A different signing key may require two verification attempts. |
| D307 | Read the exact stored public projection by primary key in the same statement as identity, limits and requested product slots. Require an active signing row and the expected algorithm, curve, key type, coordinates and field set. Repeat on every new snapshot. | One extra indexed lookup inside the existing statement can replace one round trip. Unequal or unknown projections cannot confirm a warm result. |
| D308 | For rotation, retirement, a missing principal or a verification miss, use the current issuer publication and repeat any necessary authority resolution. Let infrastructure errors propagate. | Rotation continues to honor the issuer's grace period. Immediate retirement stops acceptance on the next check. A changed row can cost an extra read. |
| D309 | Use the same resolver for catalog, single exchange, grouped discovery and bound graph requests. Allow the exchange audit to see a workspace only after current verification. | A retired key cannot choose a tenant for an audit entry. A currently signed but refused membership still produces the refusal record. |
| D310 | Pair actual Worker isolates against the same disposable D1, inspect indexed query plans, test live rotation and retirement and exercise every combination of ten structural checks. | The SQL count and bounded observations are reproducible locally. Regional latency and concurrent key management require operator testing. |

## Safety argument

Let `J` be the unique public key used by JOSE to verify the submitted token. Let `K` be the issuer’s current public projection for the exact authenticated `kid` at the principal snapshot. The fast path accepts a result only when the signature and all claim checks pass, `K` is active, `J = K` on the supported strict projection and the current principal and permission checks allow the request. On those inputs the ordinary issuer publishes the same verification material. No result from a failed comparison can reach the request handler. Reuse of an algorithm or key id alone cannot establish equality. The comparison reads no private key.

The publication is authoritative for older keys, including the distinction between a normal [rotation](../../apps/accounts/src/keys.ts) and immediate retirement. This does not retract previously minted product grants or change other services' JWKS cache lifetimes. Follow the issuer incident procedure for a signing-key event.

See [hint and checks](../../apps/accounts/src/mcp-public-key.ts), [resolver](../../apps/accounts/src/mcp.ts), [primary projection](../../apps/accounts/src/mcp-boundaries.ts), [rotation and SQL tests](../../apps/accounts/test/mcp.test.ts) and [measurements](../testing/mcp-evidence.md#public-issuer-key-comparison).
