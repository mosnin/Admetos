# 0244 Share PostgreSQL tickets across runtimes

29 December 2026. Applies the [single-use rule](0175-mcp-redemptions.md) to a product using both TypeScript and Python, including the [local grant adapter](0243-mcp-python-local-reads.md).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1806 | Keep one PostgreSQL migration and one claim statement identical in both SDKs. | A rolling upgrade needs no transfer or reconciliation of spent tickets. Compare the installed Python wheel byte for byte with the current TypeScript statements in CI. |
| D1807 | Accept a product-owned pool with the asyncpg connection interface. | The product controls certificates, connection limits, cancellation and region. Installing the wheel adds no database driver or automatic connection. |
| D1808 | Acquire a dedicated connection and verify it is idle before and after the statement. | A claim inside an outer transaction could roll back after disclosure. A custom driver must guarantee autocommit and surface commit failure. |
| D1809 | Check the fingerprint and time before acquiring, recheck time after acquiring, let the database enforce its own window and check time again after release. | Queueing and release can outlast a grant. A late failure can forfeit a ticket. No handler runs on a negative decision. |
| D1810 | Require exactly one returned row with the one matching ticket field. | A count or a generic success flag cannot bind the acknowledgement to the request. |
| D1811 | Preserve row security, ten-minute retention beyond expiry and bounded cleanup. | Non-owner product roles cannot erase live claims. Trusted migration authority and operator discipline remain necessary. |
| D1812 | Propagate cancellation and uncertain database failures without retry. | A lost acknowledgement can follow a successful commit. The product returns no protected data in that case. |
| D1813 | Queue both runtimes on the same disposable table before releasing a test lock. | Check actual overlap through PostgreSQL lock observations. No such lock or inspection runs on an ordinary product request. |
| D1814 | Add a driver lock for the optional verification path. | CI can refuse changed dependency bytes. Offline release builders need a matching binary wheel for their interpreter. |
| D1815 | Retain the SQLite verifier and run the same store contract on PostgreSQL. | A mixed fleet must use one primary. Separate databases cannot jointly guarantee one admission. |

## Boundary of the guarantee

For a fixed ticket fingerprint and a primary that preserves acknowledged writes, the unique index admits at most one committed insertion before the retention window passes. The service can start a handler only after observing that insertion. This permits zero successful responses. Correct expiration and eventual reclamation depend on clock discipline. A replica with independent storage, a restored earlier state or an operator removing rows invalidates the argument.

Use the [installation sequence](../../integrations/mcp/python/README.md#use-postgresql), [cross-runtime fixture](../../packages/conformance/test/mcp-postgres-python.ts) and [failure and restoration procedure](../runbooks/mcp.md#single-use-read-rollout).
