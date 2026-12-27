# 0124 Offer the agent guides directly over MCP

Branch decision, 27 December 2026. Extends [0079](0079-global-mcp.md).

A host that connects to a server can lack an installed skills directory. The [MCP resource](https://modelcontextprotocol.io/specification/2026-07-28/server/resources) and [prompt](https://modelcontextprotocol.io/specification/2026-07-28/server/prompts) interfaces let a human or host fetch one guide or deliberately start a bounded workflow without placing the full manual in tool descriptions.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D226 | Serve the five existing agent skills as static Markdown from a checked build artifact. Keep engineering instructions in the operator kit. | One maintained source for all plugin packages and HTTP. 15,205 UTF-8 bytes at introduction, sent one file at a time on demand. The deployable Worker must be regenerated when the source changes. |
| D227 | Only compare complete reviewed `admetos://skills/…/SKILL.md` identifiers. No templates, subscriptions, external requests or workspace records. | A read cannot load a URL, filesystem path, linked application or privileged context. Adding dynamic product data needs separate authorization, policy and taint design. |
| D228 | Provide three user-selected, parameterless text prompts for inventory, planning and reconciliation. Each stops before any business action. | A prompt response contains an instruction for the host to show or use. No untrusted text is interpolated, no approval is implied and no action runs on retrieval. The user and host control subsequent requests. |
| D229 | Apply the same principal, workspace, Origin and list rate limits as metadata. Set private zero-lifetime MCP caching when supported and prevent HTTP storage. | Existing clients can keep using tools alone. Serving these guides needs no directory or product availability. An access key still needs its ordinary live exchange. |
| D230 | Test current routing, three initialize-era clients, the official SDK on HTTP and stdio and the plugin files byte for byte. | A host may still hide resources or prompts. Trusted local installation remains available when the host cannot present these methods. |

## Verification and operation

Run `pnpm mcp:guides` after editing a guide. Inspect the generated diff and the Markdown itself. `pnpm mcp:clients:test` checks freshness without modifying files. Then run the gateway tests, official client integration and `pnpm mcp:check`. Review snapshot changes before accepting them.

[Generator](../../integrations/mcp/guides.mjs), [handler](../../apps/mcp/src/guidance.ts), [protocol tests](../../apps/mcp/test/guidance.test.ts), [official SDK integration](../../e2e/test/mcp-sdk.test.ts) and [wire contract](../specs/mcp-gateway.md#agent-guides-and-prompts).
