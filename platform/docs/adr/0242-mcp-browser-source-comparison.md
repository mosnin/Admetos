# 0242 Review product revisions offline

29 December 2026. Uses the [source comparison contract](0241-mcp-source-review.md) in the [offline toolkit](../../integrations/mcp/README.md#build-an-offline-toolkit).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1785 | Offer source comparison before opening a worksheet. | The reviewer can inspect differences without putting unsaved decisions at risk. |
| D1786 | Ask for the two manifest files and independent worksheet pins. | Comparing the wrong pair is a review failure. The browser never fetches either input. |
| D1787 | Share the CLI parser and comparison implementation. | This keeps duplicate handling, scope changes and private report bytes consistent. The portable parser has no filesystem import. |
| D1788 | Show totals before individual changes. Limit visible rows to 20. | Hundreds of declarations fit without rendering an entire catalog. Search by name, effect or changed field. Saving the private report always includes the full result. |
| D1789 | Invalidate the result at the start of every input change. | A file read or digest may finish after the reviewer edits a pin. A superseded comparison cannot re-enable a download. |
| D1790 | Clear comparison state on close, navigation or opening a worksheet. | This reduces incidental exposure. Files already downloaded and browser history remain the owner's responsibility. |
| D1791 | Open a fresh worksheet only on explicit request, using the checked later bytes. | Decisions present in the later source remain locked. Earlier access decisions and incomplete drafts never enter this transition. |

## Verification

The [offline browser checks](../../integrations/mcp/test/console.test.mjs) compare the CLI and browser downloads byte for byte. A changed scope, changed tool, addition, removal, earlier source mismatch, duplicate key and late file read are separate checks. They exercise pagination, search, state clearing and the fresh worksheet at two widths in light and dark modes with the network blocked. They cannot verify who supplied the independent pins or which release is deployed.
