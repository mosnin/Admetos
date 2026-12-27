# 0101 Product permissions for large catalogs

Branch decision, 27 December 2026. Extends [0081](0081-mcp-execution.md) and [0092](0092-mcp-product-discovery.md).

An independently maintained catalog declares 202 tools. An adapter that performs a membership lookup inside each visibility check could repeat the same query hundreds of times. Product ACLs remain mandatory. Billing and Collab can already decide listing eligibility from the verified principal and perform no such repeated lookup.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D118 | Require exactly one product authorization strategy. Keep per-action `authorize` and add `loadAuthorization` returning a decision function or `null`. | Small products can keep their existing policy. A large product can load current grants once without sharing users, receipts or access decisions. Supplying both strategies fails at startup. |
| D119 | Lazily share one promise inside a single authenticated HTTP request. Call the returned function for each candidate that passes the static gate. | Up to eight concurrent decisions can wait on the same read. A rejection fails the request. Empty pages and missing scopes need no product lookup. A page is an independent signed request. |
| D120 | Check cancellation and expiry after asynchronous authorization, before mutation admission and again before execution. Reauthorize calls and status separately. | A listing cannot grant later dispatch. A product must still enforce tenant, destination and object ACLs inside its read or write. Authority may change while a request runs. A reservation made before cancellation can need reconciliation. |
| D121 | Measure each frozen wire entry's UTF-8 size during definition and reuse it in the product's catalog and page budgets. | Immutable static declarations make their serialized sizes stable. The transport independently limits the complete envelope. Dynamic provider lists, customer data and permission sets stay outside this cache. |

## Bounds

For a signed request with eligible candidates, let `k` be the number of individual checks made before the page ends. All `k` still require a positive decision to be included. A product that needs one common indexed query per candidate goes from `k` such queries to one. Additional resource queries inside its function are product-specific. The loader is never invoked if no check runs. At most eight decisions run at a time. Tool discovery serializes at most 100 authorized tools per page, within the byte limit. Retrieving another page requires a fresh read of current product grants. There is no cross-request snapshot or database transaction spanning the pages.

The [signed comparison](../../e2e/test/mcp-access-load.test.ts) uses SQLite with 10,001 membership rows, a production SDK handler, ES256 list permits, a new request per page, and exact JSON comparison. With every tool eligible and small enough to fit, 202 entries require 104 + 102 + 2 decisions and three membership reads. At the catalog limit, 500 entries require 516 decisions and five reads. Both methods return empty results after removing the principal. See the [measurements](../testing/mcp-evidence.md#product-membership-reads).

## Rollout

Follow the [product guide](../specs/mcp-product-guide.md#load-shared-permissions-once-per-request). Test denial, errors, cancellation, expiry and revocation between requests, including two simultaneous calls with identical claims. For rollback, provide the original per-tool callback and repeat the same fixture. No new protocol field, manifest permission, storage migration or product release pin is needed for an equivalent handler.
