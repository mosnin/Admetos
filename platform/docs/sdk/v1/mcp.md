# Choose an MCP revision

[Application protocol](protocol.md) · [Try a local agent](local.md) · [Workspace discovery](discovery.md)

Field Notes and the workspace gateway speak the three handshake revisions by default. Keep this setting for an existing integration. A server can additionally accept the per-request tools profile of [MCP 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning). The SDK client requires an explicit choice. It never changes versions to retry a tool call.

## Choose the boundary

| Caller or host | Default | Per-request trial |
|---|---|---|
| A local MCP client after `npm run build` | Launch `node dev.mjs --stdio` | Append `--modern`. Both accept `--edit` at launch. |
| A custom local host | `serveStdioAgent` from `@admetos/conformance/stdio` | Pass `mcp` and forward the host's `mcp` to the service in `open`. |
| An HTTPS application | `serveApp` or `routeApp` | Pass `mcp` to the public handler. A private owner still authenticates the gateway-to-app or ingress-to-owner call independently. |
| A workspace gateway | `createGateway` or the Worker | Pass `mcp` in code. In an isolated Worker environment the opt-in binding is `MCP_TOOL_REVISION=2026-07-28`. |
| An SDK consumer | `connectGateway`, `openAgentTurn` or `openModelTurn` | Pass `mcp`. Require discovery with this revision, or fail before dispatch. |

For example, this host accepts a credential provider and the exact HTTPS origin of a test gateway. The grant and workspace come from trusted configuration.

```ts
import { connectGateway } from "@admetos/sdk/gateway";
import { mcp20260728 } from "@admetos/sdk/mcp";

export async function checkGateway(baseUrl: string, slug: string,
  token: (signal: AbortSignal) => Promise<string>) {
  const gateway = await connectGateway({
    baseUrl, slug, token, mcp: mcp20260728,
  });
  return { revision: gateway.protocolVersion, catalog: gateway.catalogVersion };
}
```

A new client does not require every product to migrate. The gateway terminates the chosen public revision and still connects to installed products through its established handshake. A private route translates at ingress. The manifests, workspace grants, requested action, tool names, policy checks and receipt keys keep their meanings.

## On the wire

A legacy client sends `initialize`, receives the selected `2025-11-25`, `2025-06-18` or `2025-03-26` capability set, then sends `notifications/initialized`. MCP 2026-07-28 carries the version and client capabilities on **each request**. A client can discover this endpoint, list tools or call a previously reviewed tool first. No session, prior handshake, display name, discovery response or header is a credential.

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/list",
  "params": {
    "_meta": {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": {}
    }
  }
}
```

1. On [Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http), include `MCP-Protocol-Version: 2026-07-28` and `Mcp-Method: tools/list`. For `tools/call` mirror the exact body name in `Mcp-Name`. Use the existing bearer, JSON content type and MCP accept headers. Mirrors must agree. The body determines the call. [Stdio](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio) uses one UTF-8 JSON message per line without HTTP headers.
2. An optional `io.modelcontextprotocol/clientInfo` names the caller for display. The profile supports `server/discover`, `tools/list` and `tools/call`. Each successful wire result has `resultType: "complete"` and `_meta["io.modelcontextprotocol/serverInfo"]`. Discovery includes supported versions. Lists and discovery carry `ttlMs: 0` and `cacheScope: "private"`. A gateway can still have a short-lived downstream catalog cache.
3. For a [catalog comparison](discovery.md), the workspace gateway advertises `com.admetos/catalog` version 1 in `capabilities.extensions`. The caller includes it in its per-request `clientCapabilities.extensions`. The selection and digest use the same contract as in the handshake mode. The handshake capability still lives under `experimental`.
4. Preserve execution failures with `isError` and [tool error metadata](versions.md). The complete result only means the RPC exchange finished. Check policy, pending approval, taint, conflict and any uncertain outcome before using a tool result.

This tools profile excludes multi-round requests, tasks, subscriptions, server requests, prompts, resources, streaming responses, HTTP sessions and mirrored tool argument headers. A service opting in refuses schemas with `x-mcp-header` anywhere in the input. The gateway omits those direct tools from this revision's inventory. Use the handshake integration for a product that needs a different profile. This preview does not certify full protocol or vendor support.

## Safeguard a change

| Observation | Meaning and action |
|---|---|
| `-32020`, `-32021`, `-32022` | In this profile the endpoint rejected mirrors, a required client capability or an unsupported revision before tool dispatch. Correct configuration on a **probe**. An intermediary or a different server can use the same HTTP status. |
| `-32602` or `-32601` | Check parameters and method. With the new metadata even `initialize` and `ping` are outside the tools profile. |
| `32029` | Throttled. HTTP 429 includes a retry interval. Use it when scheduling eligible later work. |
| `32030` or `32031` | The gateway denied the action or could not make the decision. Preserve existing human and system review paths. The handshake path keeps `-32029`, `-32030` and `-32031`. |
| `32032` | A forwarded application returned an RPC error. Its original code under `error.data._meta["com.admetos/application-code"]` is untrusted diagnostic data. The application could have committed. |
| `32033` | A local test server reached its session request bound. A new process starts with an empty store. |
| Cancellation, expired deadline or lost reply | Stop. Check the durable intention and the same principal's [receipt](protocol.md). Absence alone cannot exclude a change. |

A canceled request may already have crossed the record owner's commit point. The optional local adapter executes one handler at a time and looks ahead up to eight frames for `notifications/cancelled`. It can skip a queued request or signal the active request. A cancellation past the lookahead, after output starts or after an effect may be too late. Backpressure still covers output. Use a new RPC id for each outstanding call. Keep the business operation key stable.

An application could save a change and then return the code for an unsupported version. Wrapping its RPC error prevents a client from confusing that report with a fresh negotiation. A separate finite study compared six retry rules across 704 two-message cases per rule, four mappings and two principals. Repeating a command on loss or cancellation could repeat an external change in every mapping. Retrying only a rejected discovery probe never repeated a command. A local receipt protects an exact intention and principal, and cannot deduplicate arbitrary external work. These are synthetic counterexamples, without claims about error rates or a client's actual retry policy.

## Evidence from clients

Two controls pinned to the older server stopped at different points. TypeScript 2.3.1 failed revision negotiation. Python 2.4.1 started with a list and received the initialization requirement. On the opted-in server, [TypeScript](evidence/stdio-typescript-modern.json), [Python 1](evidence/stdio-python-1.30.0-modern.json) and [Python 2](evidence/stdio-python-2.4.1-modern.json) produced the following observations.

| Client | Configuration | Revision observed |
|---|---|---|
| TypeScript 1.32.2 | Default | Handshake, value unavailable through this client API |
| TypeScript 2.3.1 | Default | 2025-11-25 |
| TypeScript 2.3.1 | Auto or pinned | 2026-07-28 |
| Python 1.30.0 | Default | 2025-11-25 |
| Python 2.4.1 | Explicit legacy | 2025-11-25 |
| Python 2.4.1 | Default or pinned | 2026-07-28 |

These eight configurations exercised 24 subprocess sessions and 96 calls. Add the [default server trials](verification.md) for 42 sessions and 168 calls. TypeScript 2 removes `resultType` after checking a complete result. Python 2 can start without server discovery when explicitly pinned. Verify the actual wire alongside high-level return values. The gateway integration also ran both TypeScript generations through HTTP request serialization, local Accounts and actual policy and product handlers.

### Test your endpoint

The `clients.modern` rule in `@admetos/conformance` sends discovery with the same per-request fields and checks the resulting list and one test call. Use a private test fixture with a read-only tool. The rule checks the authenticated exchange independently of your model. For a rate limit use `mcpRateLimitProblems(response)` on this revision and `rateLimitedResponseProblems(response)` on the previous ones.

The [earlier rule](evidence/negotiation-control.json) omitted required fields. Every probe fell back to the handshake. It passed even when the per-request path was broken. The [corrected check](evidence/negotiation.json) passes a handshake-only and a dual server. Three reserved errors, a wrong id, an incomplete result, missing revision support and missing list hints all stop before the tool runs. To reproduce, run `node checks/sdk-negotiation.mjs field-notes --check architecture/evidence/negotiation.json` in the installed kit.

### Message cost

[Six transcripts from this build](mcp-wire.json) each read the empty note 64 times. The numbers count UTF-8 request and response bytes including LF over each prefix. All six used the installed project, fixed tool arguments and no network. Transport headers, process time, model tokens and latency are outside these counts.

| First exchange | 1 read | 8 reads | 64 reads |
|---|---:|---:|---:|
| Handshake and list, default server | 4,321 | 6,628 | 25,164 |
| Handshake and list, opted-in server | 4,321 | 6,628 | 25,164 |
| Failed discovery probe then handshake and list | 4,663 | 6,972 | 25,508 |
| Discovery and list | 5,098 | 9,440 | 44,272 |
| Handshake with a known tool | 864 | 3,169 | 21,705 |
| Direct per-request call to a known tool | 620 | 4,960 | 39,790 |

The [0.9.0 transcripts](evidence/mcp-wire.json) used a shorter package version and a less restrictive record schema. The current list carries 15 more bytes across three patterns. A handshake carries the version once. The per-request protocol carries it on each successful reply.

The direct path removed initial messages for one known read. Per-message metadata cost more across repeated reads. Keep discovery when the host requires a catalog comparison. To reproduce the transcript after installing an unmodified kit, run `node checks/sdk-mcp-wire.mjs field-notes --check architecture/mcp-wire.json` at its root.

## Roll out or roll back

First test on an isolated origin with the actual client versions, authorization flow, CORS, request limits, cache, proxy and policy configuration. Keep the whole origin consistent because clients can remember a server's protocol. Verify legacy and per-request callers, including a lost response and receipt lookup. Leave the production binding unset until the operator approves the trial. Before removing support, move pinned callers back to handshake mode between operations, drain pending work and refresh remembered server capabilities. Keep the original intent and evidence through a rollback.
