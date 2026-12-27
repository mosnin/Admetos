# 0126 Discover, select and check one agent skill

Branch decision, 27 December 2026. Builds on the [five static guides](0124-mcp-agent-resources.md) and the [Skills extension, Beta revision](https://github.com/modelcontextprotocol/ext-skills/blob/1556add740cef9fb4322ee084f6ecaa4574fdece/specification/beta/skills.mdx) for MCP `2026-07-28`. This is an extension with evolving host support. No host is assumed to install or run a skill.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D236 | Declare `io.modelcontextprotocol/skills` alongside `resources` on both stateless workspace endpoints. Keep the existing resources and prompts on all four protocol versions. | A modern host can find a named workflow and retrieve it only when chosen. A client using `initialize` retains its existing contract and can install local skills. |
| D237 | Use the existing `admetos://skills/<name>/SKILL.md` resource identity. Require an exact match. | The extension permits domain-specific schemes. One file has one URI per server, so approvals, size, digest and the ordinary resource read agree. A scheme alone does not establish skill identity. |
| D238 | Publish a complete one-file manifest with the exact two front matter fields, SHA-256 digest and byte count. Generate it with the Worker copy. | No directory requests, partial manifests, executable files, dynamic text or additional permissions. A new file format requires deliberate review. No hashing occurs on the request path. |
| D239 | Keep authorization and integrity separate. Hosts hold an approved entry for the originating server and verify the selected file before loading it. | A server can change a file and its digest together. The digest detects changes relative to a held entry. The operator must still trust the source, review updates and approve access independently. |
| D240 | Pin the official TypeScript client 2.6.0 for integration tests alongside 1.32.2. Keep both out of the gateway runtime. | Exercise automatic version selection, skill metadata, file verification, prompts, discovery and tool calls through HTTP and a child process. Local checks cannot confirm a particular vendor account or policy. |

## Operation

A host may offer a plugin copy and a remote copy of a skill at the same time. Choose one source. For regulated deployments it can be preferable to disable remote skills in the host and install a reviewed local package. Limit direct plugin installs through the same review process. Do not approve a skill by display name, copy trust across workspace URLs or treat instructions as an access grant.

To change a guide, edit the canonical file in [skills](../../integrations/mcp/skills), run `pnpm mcp:guides` and review the changed file and generated digest. Republish the matching endpoint and packages together. A host that holds an older entry must reject changed content and obtain a new review. Reverting a release restores the earlier files. It does not restore or widen user permissions.

## Evidence

[Guide builder](../../integrations/mcp/guides.mjs), [gateway implementation](../../apps/mcp/src/guidance.ts), [surface and error tests](../../apps/mcp/test/guidance.test.ts), [independent SDK tests](../../e2e/test/mcp-sdk.test.ts) and [wire and host guidance](../specs/mcp-gateway.md#skills-over-mcp).
