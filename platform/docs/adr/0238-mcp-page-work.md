# 0238 Catalog page processing

29 December 2026. Follows [the private page limit](0237-mcp-signed-capacity.md).

When five products determine a full page and its continuation, processing all 25 SQL rows can waste most of the issuer's time. It can also evict a large fraction of a small compilation cache. The issuer has to open more products if access removes tools or whole applications.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1725 | Retain the indexed ordered SQL block and unique live registration join. | Avoid round trips for each product. The raw database transfer can still include unused rows. |
| D1726 | Decode a prefix of that block through the first possible tool overflow. | A whole product remains the unit of authentication and policy. A dense page can stop after a small prefix. |
| D1727 | Estimate work from the tool count after reconciling the registration and pin. | The count is available in memory without a second JSON parser or schema change. |
| D1728 | Keep tentative counts out of the authority and page calculations. | Filtering, role checks, permission boundaries and smaller editor views can reduce a tentative batch. |
| D1729 | Preserve all visible-page, byte and continuation tests after projection. | Opening a row, or a failed check on it, conveys no right to see its identifier. |
| D1730 | Resume within the same SQL block whenever the confirmed results leave room. | Prevents gaps in sparse directories. More calls to the projection function are sometimes necessary. |
| D1731 | Keep per-product async work concurrent inside each batch. | Many small products still take one batch. A narrow grant may take several. |
| D1732 | Apply the same rule to permission editors and effective access views. | Those projections also act independently per product and already bound tool counts. |
| D1733 | Keep named lookups and unbounded compatibility readers eager. | No savings from stopping early when every candidate is required. |
| D1734 | Compare all 128 visibility masks, SQL candidate paths and three internal schedules. | Isolate the effect of scheduling on ordered results and cursors with narrowed per-product tool counts. |
| D1735 | Compare the two main schedules on paired SQL reads, rotating their order. | Identical results are mandatory. The measurements include SQL costs and distinguish sparse cases and small cached products. |
| D1736 | Use the staged policy to bound excess work on large pages. | The dense costs fell substantially. Some individual trials regressed and cached small pages saw no repeatable gain. |

See [the scheduling rule](../specs/mcp-gateway.md#processing-a-directory-block) and [reproduction and results](../testing/mcp-evidence.md#catalog-page-processing).
