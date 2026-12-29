# 0243 Bind local Python reads

29 December 2026. Extends the [ASGI profile](0140-mcp-python-products.md) and [ticket verification](0202-mcp-python-tickets.md). The [TypeScript adapter](../../packages/sdk/src/mcp-local.ts) and [Python adapter](../../integrations/mcp/python/src/admetos_mcp/local.py) use the same identity and record boundaries.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1792 | Keep the existing ASGI endpoint and signed product protocol. Add a typed `LocalProduct` for translated identities. | Operators can replace one product at a time without adding public routes, credentials or token exchange rules. |
| D1793 | Bind one issuer, product and service URL at construction. | Host input cannot select the adapter, key provider or database. |
| D1794 | Resolve the exact issuer, app, workspace, principal kind, subject and client id. | The same subject can have different assignments in different products. Reject incomplete or ambiguous matches. Accounts still owns restrictions on individual credentials. |
| D1795 | Ask the product primary once per eligible page and once per eligible call. | No cross-request cache can preserve a revoked link. This costs a fresh lookup even for repeated signed claims. |
| D1796 | Use a nonempty allowlist of declared names and require agreement on the membership version. | An unknown name, inactive link, wrong version or wrong principal kind invalidates the entire grant. A service can require a non-null version. |
| D1797 | Test the signed person role first. Also require the lower of signed and local roles to qualify. | A signed denial stays a denial for arbitrary role subsets. The resolver must still remove tools disallowed by the actual product role. |
| D1798 | Treat an agent as a separate subject with role `agent` and no person membership version. | An agent cannot acquire a human role from a projection. |
| D1799 | Give the record check a copy of validated arguments. Keep a request-local closure with the original typed input. | Concurrent requests with the same token cannot overwrite one another's selected record or revision. Copying has bounded cost under the existing input limits. |
| D1800 | Provide only the local workspace, actor, grant, revision, principal kind, effective role and tool to the handlers. | The handler has no need for the original credential, issuer, client, claims or contact details. The resolver joins the product's own ACL. |
| D1801 | Require an explicit ticket choice for each read. Check the record before redemption. | A denied record cannot consume a product ticket through this path. Accounts may have charged the grant already. |
| D1802 | Compare all returned source fields to the resolved grant and require a literal positive decision. | Withhold mismatched or incomplete results, including after ticket redemption. Never retry the domain query. |
| D1803 | Require the final query to enforce current access and select the source and public value together. | A callback could simply echo its input. The library cannot establish database provenance from the returned object alone. Review the actual statement and its isolation level. |
| D1804 | Demonstrate an authoritative single-host SQLite schema with both indexed identity and object checks. | A reversible ACL edit advances the revision twice. The primary must preserve history and commit order. The sample assumes a trusted administrative writer. |
| D1805 | Verify an installed wheel against the real issuer and gateway plus independent finite role checks. | Cross-runtime agreement and bounded enumerations detect different classes of regression. Neither certifies product deployment, publisher freshness or production latency. |

## Role rule

Let `S` be the signed role, `L` the local cap and `A` the declared person roles. Roles are ordered member, admin, owner. Admission requires `S ∈ A` and `min(S, L) ∈ A` in addition to every audience, grant, scope, membership, ticket and record check. If a product prohibits administrators from a particular read, its primary must also exclude that tool from administrator grants. The cap alone cannot encode that local exclusion.

## Rollout

Follow the [service example](../../integrations/mcp/python/README.md#bind-product-accounts). Test the [local cases](../testing/mcp-evidence.md#python-local-grants) on the approved release. Disable the product route before rolling back a grant resolver. Preserve the primary and the spent-ticket ledger. A rollback to an unrestricted shared account is unsafe.
