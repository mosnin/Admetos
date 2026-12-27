# 0087 Metadata reuse for hosts using access keys

Branch decision, 27 December 2026. Updates [0079](0079-global-mcp.md) and the transport rules in [0049](0049-gateway-hot-path.md).

A key-only host presents the same access key repeatedly. Accounts validates it, records its use and issues a new gateway JWT each time. A cache keyed by the entire JWT misses on every redemption. A cache keyed by person or role would mix connections with distinct authorization. The enterprise profile can reuse only the already scrubbed descriptions for the same key and same current grant.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D58 | Keep key redemption and the directory live on every discovery request. | The extra issuer calls preserve revocation, role changes, permission limits and audit. |
| D59 | Identify repeated key redemptions by all verified claims except issuance time, expiry and JWT id. Also fingerprint the exact directory projection. | A role, team, membership version, scope, grant or key change partitions the result. Hashing the projection costs work. The gateway uses this only for keys on stateless enterprise routes. |
| D60 | Retain no exchanged access token or downstream session for a stateless product. | There is no initialization handshake to amortize. Every list miss, action and status check uses a fresh grant. |
| D61 | Support exact-token and disabled metadata reuse through deployment configuration. | Operators can trade repeated work for isolation and freshness. Live product authorization stays mandatory in every mode. |

## Partition rule

Let `H` hash the canonical JSON with SHA-256. For a verified key redemption, compute the following partition in the request. No token or access key is part of the retained metadata.

```text
claims  = verified JWT payload with iat, exp and jti removed
subject = H(["admetos.key-metadata/v1", claims])
list    = H(["admetos.list-metadata/v1", subject, app.id, app.mcp,
             app.protocolVersion, app.scopes, app.tools])
```

The current key id, subject, role, organization, teams and other claims remain significant. Order changes in arrays safely cause a miss. The list contains only scrubbed product metadata. A valid current catalog response is required before any lookup. Reapply the allowed declaration and advertised scope match after a hit or a join. The product must enforce dynamic permissions at execution. A successful list call can still become stale over the next 30 seconds.

The runtime uses `MCP_METADATA_CACHE`. With `credential` the partition above applies only to eligible key redemptions. For agents and OAuth use the exact token. With `token` or no variable use the exact token throughout. With `off` requests cannot reuse metadata, join another request's in-flight work or reuse discovery sessions. Concurrency and byte budgets continue to apply. This setting cannot change a product's own schema cache.

[Service tests](../../e2e/test/mcp-products.test.ts) measure fresh redemptions and directory checks, isolate two keys with identical scopes and exercise both opt-outs. [Partition tests](../../apps/mcp/test/catalog.test.ts) vary individual claims and projections. [Evidence](../testing/mcp-evidence.md#authorized-request-path) reports bytes, service requests and timings on a scoped key and an agent.
