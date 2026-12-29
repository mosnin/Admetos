# 0171 Carry exact schema definitions inside a bounded metadata query

Branch decision, 28 December 2026. This changes the transfer encoding of [D208](0120-mcp-database-checks.md) for [schema verification](../runbooks/mcp.md#database-comparison). Accounts with migration 0030 produced a 101,746 byte statement under version 1. The 96 KiB limit blocked that plan.

[ADR 0224](0224-mcp-schema-packing.md) adds bounded dictionary expansion for queries that outgrow the direct encoding. Regenerate all plans for version 3.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D649 | Version the [schema plan](../../integrations/mcp/schema_check.py) as `admetos.mcp.schema/v2`. Recompile every statement from the trusted candidate. | Old contracts and results cannot be combined with a new plan. Operators must collect a fresh set. |
| D650 | Keep a single read-only snapshot of the ordered ledger and actual explicit objects for each database. | Separate requests could observe two different releases. Each database is still independent. |
| D651 | Transfer the text of each expected definition once in a compact ASCII JSON value. Escape the SQL quote delimiter, semicolons and comment introducers inside the JSON. | The metadata statement has just one terminator. Schema content stays within data literals even if a transport scans for separators. |
| D652 | Reconstruct the UTF-8 text using SQLite JSON extraction and compare uppercase hexadecimal bytes with the actual catalog in both directions. | This avoids whitespace normalization and shortened hashes. Text outside the supported encoding, including embedded NUL, stops plan creation. |
| D653 | Keep the 96 KiB bound on every generated statement, plan index and result file. Keep source verification under SQLite query-only mode. | Compact encoding provides room for more tables and triggers. Another format change may be required for substantially larger deployments. |
| D654 | Exercise control characters, supplementary Unicode, combining sequences, literal escapes and separators on the actual JSON and SQLite paths. Verify reads with an authorizer. | These tests cover encoding and statement shape. The deployment still needs a trusted query channel and independent target confirmation. |
| D655 | Include the format version, binding, migration digests, service and ordered schema rows in the contract. Compare local Wrangler results across all services. | No customer records or provider tokens are needed. The ledger alone cannot prove a historical data migration or the authenticity of a submitted result. |

## Equivalence and size

For a valid UTF-8 definition `d` in the source catalog, JSON decoding restores the exact sequence of code points. SQLite `hex` returns the bytes of that text in the UTF-8 target. The generator executes every candidate on the source database under `pragma query_only=on` and checks both set differences are empty. All tuple fields, including object type, name, owner and full definition, participate. Every applied migration must occupy its expected position. The same release refuses a missing, renamed, extra or altered object, even with an unchanged ledger. The [test suite](../../integrations/mcp/test/schema_test.py) also checks changed plans, substituted targets and malformed results.

The expected definition used to cost two ASCII bytes per source byte before framing. JSON length now depends on quoting and the script used. For this Accounts schema the complete statement fell from 101,746 to 62,367 bytes, leaving 35,937 bytes before the guard. There is no guarantee every future definition will be smaller. See [local measurements](../testing/mcp-evidence.md#schema-query-version-2).
