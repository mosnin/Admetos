# 0253 Reproduce versioned memberships in signed product checks

31 December 2026. Extends [PostgreSQL record services](0248-mcp-postgres-starter.md) and the [guide catalog](0252-mcp-deployment-guides.md).

A current person link can require both an exact membership revision and a particular client. A test token with a missing revision then hides the very service the owner needs to check. Accepting an unversioned principal in the product would invalidate the isolation test.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1906 | Put two optional choices on the local person case. | The product can require the same membership and client checks during discovery as during a real call. |
| D1907 | Use the Accounts membership version schema. | Reject zero, fractions, unsafe numbers and strings before starting a case. Omission exercises the previous unversioned path. |
| D1908 | Allow only `oauth` and `access-key` as connection choices. | The issuer chooses the two synthetic IDs. No raw client ID, caller-supplied token or network issuer is needed. |
| D1909 | Preserve the existing behavior for omitted choices. | Discovery and ordinary person reads use the local test client. A ticketed person read defaults to an access key. Existing fixtures and guide records can be reproduced. |
| D1910 | Keep agent fixtures disjoint. | An agent has its own subject and role. A person membership version cannot be attached to a delegated agent. |
| D1911 | Permit a different membership version for the other workspace only on person isolation cases. | The same person may have joined the two workspaces at different times. Inherit the primary revision if omitted. |
| D1912 | For an OAuth ticket always seal the exact input and mark it single use with the issuer's OAuth ticket claim. | These are the conditions the real product verifies, even when the product minimum is lower. |
| D1913 | Keep the weak-grant probes for ticketed tools. | A key can carry a metered-only or fixed-only approval. Those probes check the product minimum before the product's authorization code runs. |
| D1914 | Include the explicit choices in the local observations. | Changing a signed discovery case must change its evidence digest. The tests record neither subject IDs nor tokens. |
| D1915 | Supply each discovery factory with a copy of the disposable public verification keys. | An ASGI harness can verify the original tokens. It never receives the private signing key or an export operation. |
| D1916 | Compare the complete Node and Python client-guide files for the generated record product. | A comparison of tool names alone could miss differences in registration, definitions, instructions, eligibility or proof. |
| D1917 | Check the positive listing, a revision mismatch, an omitted revision and a different client against the same primary. | All four present sufficient scopes. Only a current account link on the intended client may disclose the tool. |
| D1918 | Preserve the isolated database and fixture limits. | The conformance issuer, test role, files, approvals and synthetic records confer no production identity or entitlement. |

See the [product owner recipe](../specs/mcp-product-guide.md#test-a-versioned-membership) and [verification](../testing/mcp-evidence.md#versioned-discovery-and-pilot-reads).
