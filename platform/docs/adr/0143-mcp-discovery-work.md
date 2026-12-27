# 0143 Bound issuer database work during grouped discovery

Branch decision, 27 December 2026. Extends [grouped discovery](0082-mcp-federation.md), the [private issuer](0138-mcp-public-key.md) and [signed selections](0142-mcp-list-selection.md).

The gateway can need as many as six fresh, distinct list credentials in one wave. On the private binding an already recognized caller still requires a live check. Preparing each JWT separately previously repeated a key lookup and audit insert for every product.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D333 | Compute the independent per-target decisions against the same current principal and installation snapshot. Preserve request order. | One unavailable app drops out. A denied group never needs to resolve a signing key. Unrecognized principals cannot create workspace audit records based on unverified input. |
| D334 | Ask Better Auth to resolve the active signing key once for this request, just before issuance. Supply that result through its supported `resolvedKey` option. Discard it after the group. | The issuer library owns selection, rotation and signing. No new persistent key cache or cross-request object. A rotation during signing follows the same request boundary as one credential. The next exchange consults the issuer again. |
| D335 | Keep each JWT's audience, token id, scopes, authority and selection independent. Recheck expiry before audit and after it completes. | One signature per allowed product remains necessary. The envelope carries distinct tokens. Each product still checks the grant on receipt. No new multi-audience credential or shared grant. |
| D336 | Append separate audit rows with one bound SQL statement. Require storage to return one insertion per decision before release. Keep the event time and trace common, ids and target details distinct. | A six-product group binds 72 parameters under D1's limit of 100. A normal constraint abort rolls back the statement. A missing result or storage uncertainty blocks issuance. Use the audit ledger to investigate partial writes if an out-of-policy trigger or response failure is suspected. |
| D337 | Record explicit per-target failures after a verified issuance fails, and preserve the specific reason for already denied apps. Drop the response on storage errors. | A success row records the issuer decision. It cannot prove the client received an unexpired reply, the product accepted it or a tool ran. Record no endpoints, tokens, request arguments or selection bits. |

For `n` admitted targets in a warm authorized wave, the fixture previously prepared `2 + 2n` SQL statements, including the confidential client check and live authority query. With one or more approvals it now prepares four. With all targets refused it prepares three. These are counts for the measured configuration, excluding key creation, rotation and a separate public verification read. The amount of product data examined, signatures, audit rows, credential bytes and product requests still varies with the group.

See [Accounts](../../apps/accounts/src/mcp.ts), [audit storage](../../apps/accounts/src/audit.ts), [fixture](../../apps/accounts/test/mcp.test.ts) and [evidence](../testing/mcp-evidence.md#grouped-discovery-at-the-issuer).
