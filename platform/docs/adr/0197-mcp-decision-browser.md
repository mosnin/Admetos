# 0197 Keep the offline decision map usable as it grows

29 December 2026. See [the operator guide](../../integrations/mcp/README.md#build-an-offline-toolkit), [page code](../../integrations/mcp/console/page.mjs), [coverage tests](../../integrations/mcp/test/console.test.mjs) and [rendering measurements](../testing/mcp-evidence.md#offline-decision-browser).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1037 | Create the product inventory and decision results only on the first visit to each section. | Operators who only need a client ZIP avoid both hidden result lists. Returning to a section keeps its filters and expanded rows for that tab. |
| D1038 | Keep the complete catalog in the signed-off offline artifact and show up to 24 decisions per page. | Each result occupies one half-open position range. Search always considers the full index. Browser find only sees rendered text, so use the search field for the full history. |
| D1039 | Resolve exact decision numbers by the contiguous sequence verified at build time. | D1, D01 and d001 are equivalent. The normal text search includes question, area number, choice and reason. Area filtering applies to both paths. |
| D1040 | Keep search text, filters and pagination out of links, storage and network requests. | The offline artifact only needs the current document. Reload starts a fresh review. |
| D1041 | Check pagination and local rendering costs separately from client workflows. | Every viewport checks complete ordered coverage and has its own end-to-end deadline. Local profile times measure synchronous search and layout. They cannot predict service latency. |
