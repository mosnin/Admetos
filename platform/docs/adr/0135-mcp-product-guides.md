# 0135 Publish optional operating guides for reviewed products

Branch decision, 27 December 2026. Extends [resources and prompts](0124-mcp-agent-resources.md) and [Skills over MCP](0126-mcp-skill-extension.md). Revises D227 to add a finite resource template. See [resource templates](https://modelcontextprotocol.io/specification/2026-07-28/server/resources) and the [client kit](../../integrations/mcp/README.md#product-guides).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D291 | Retain the five shared skills. Offer one separately selected guide per reviewed product. Keep both engineering skills local to maintainers. | An agent doing a single task can avoid eight unrelated sets of instructions. A host may present both remote and plugin resources. Select a single approved source. |
| D292 | Write the workflows in the release tree. Derive the reference tables from validated product declarations while generating the inventory. Compare tool names in prose with the actual definitions. | A live connection, tool result or provider schema cannot publish agent instructions. Product owners must still review the workflow whenever behavior changes. |
| D293 | Serve `admetos://products/admetos-app-{app}/SKILL.md` as one exact-match resource template on both workspace endpoints. Keep `resources/list` and `skills/list` to the shared set. | One template has fixed overhead and reveals no workspace installation state. The last directory matches the approved skill name, which the official client verifies. Extra guides are individually readable resources. |
| D294 | Materialize only selected product directories for all seven plugin profiles. Include a workspace-bound verification index in the complete kit. Use a canonical product order and repeatable `--product` selection. | Checking a download against a separately chosen release and settings must detect a changed guide selection even when the server URL is unchanged. |
| D295 | Check one host-approved server, URI, skill name, description, size and SHA-256 digest against the exact UTF-8 Markdown. Cap a guide at 16 KiB and the first-party JSON reply at 128 KiB. | A live digest alone cannot bootstrap trust. Host approval must be independent. A changed server, another directory or mixed content fails closed. |
| D296 | Verify native host manifest formats, the first-party reader, two official TypeScript clients, the skill verification routine, both transports and package comparison in a browser. | A successful read is insufficient evidence of a valid skill. Neither test proves marketplace acceptance or live product authorization. |

## Trust and cost

The approved list is source-controlled. Each reference contains reviewed tool names, scopes, caller types, effects and limited policy facts. No workspace, grant, record, token or live provider description enters the file. All eight are public product documentation, so every authenticated gateway client may read the same bytes. Their presence cannot establish that an app is installed. Use authorized live search to discover capabilities. A user can remove a guide from their kit without losing product rights. Removing product rights leaves documentation visible.

One additional template travels only on a template-list request. A read performs a bounded map lookup after normal gateway authentication and rate checks. It makes no directory lookup or downstream product call. Text is resident in the Worker. Add a new product explicitly and measure the resulting bundle and listing before publishing. A new app can use the shared workflows immediately without publishing a skill.

Use only a trusted checkout or reviewed signed distribution as the source of pinned approvals. A downloaded ZIP and a digest inside that same ZIP cannot authenticate each other. Do not activate text automatically, refresh a stale approval from the response, or fetch another URI mentioned by a guide. Recheck access on every operation.

## Evidence

- [Generated references](../../packages/conformance/test/mcp-inventory.test.ts) and [guide compilation](../../integrations/mcp/guides.mjs)
- [Gateway tests](../../apps/mcp/test/guidance.test.ts), [independent transports](../../e2e/test/mcp-sdk.test.ts) and [host reader](../../packages/sdk/test/mcp-client.test.ts)
- [Archive and browser checks](../../integrations/mcp/test/console.test.mjs) and [byte comparisons](../../integrations/mcp/test/kit.test.mjs)
