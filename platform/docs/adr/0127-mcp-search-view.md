# 0127 Show one authorized search page in an MCP App

Branch decision, 27 December 2026. Follows [the stable MCP Apps specification](https://github.com/modelcontextprotocol/ext-apps/blob/28501ce9f6db6f3adf170915ebdbb2dac6915da3/specification/2026-01-26/apps.mdx) and the [OpenAI plugin reference](https://developers.openai.com/plugins/reference).

A person choosing among many tools wants to compare effects, identify inputs and inspect the exact name an agent proposes to use. The host already has the search result. Rendering that same page requires no additional product access. Receiving an instruction or selecting a row must never execute it.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D241 | Only `admetos_search` advertises a view. Keep text and structured content identical. Advertise the UI resource through tool metadata and omit it from the general resource list. | A host can offer a directory without asking a model to read HTML. The gateway still works when the host ignores the display or does not support this extension. |
| D242 | Check the host's per-request UI capability and MIME type for `2026-07-28`. Allow an operator to advertise a static hint on initialize-era requests, set a dedicated ChatGPT domain or disable the feature. | Older requests carry no session state. No cookies, remembered client capabilities, user-agent heuristics or authority choices based on display support. |
| D243 | Mark every displayed listing entry `visibility: ["model"]`. Offer no callable iframe tools, links, form submission or persistent state. Reject product-supplied rendering hints. | An interactive directory needs no authority to act. Visibility is a signal for a conforming host. Independent authentication, permissions and policy remain mandatory for every call. |
| D244 | Compile a self-contained, fixed HTML resource with a digest in its URI. Permit only the exact inline script and style through CSP. Use empty network allowlists, an immediate-parent handshake, an origin check and bounded plain text. | An ordinary view loads no remote code. The current artifact is 16,614 bytes within a 24 KiB build limit. Cached hosts must refresh metadata after changes. A correct sandbox remains a host responsibility. |
| D245 | Filter one response locally. Show groups of six apps or four tools. Do not request another cursor or return any selection to the model. | The user can inspect details without generating token exchanges, provider traffic or model context. New server pages and current authority require another explicit search. |

## Trust boundaries

The gateway serves the same reviewed code to any authorized connection when enabled. A view download is a resource read. The HTML contains no tenant data. The sandbox receives the host's tool output after initialization. It projects only app IDs, names, effects, descriptions, input names and selected flags already returned by the gateway. No access token is an input. Product text is display data. The code never parses it as markup, CSS, JavaScript, a destination or instructions.

The initial handshake reaches only the immediate parent. That parent can be an opaque sandbox proxy. Following a valid reply, the view checks both the source window and the responding origin. It sends initialization and size notifications, and replies to host requests, including teardown. It clears state at new input, cancellation, invalid results and teardown. A host can still see the original result, interaction timing and height. Permission changes cannot withdraw data a host already received.

The standard handshake uses `2026-01-26` inside the sandbox, independently of the outer MCP version. A different version falls back to the conversation. A blocked or unavailable view never changes discovery or tool permissions.

## Verification

- [Worker integration](../../apps/mcp/src/search-view.ts), [HTML](../../apps/mcp/view/search.html), [display logic](../../apps/mcp/view/search.js), [artifact builder](../../apps/mcp/view/build.mjs) and [operator settings](../specs/mcp-gateway.md#optional-search-view).
- [Official client and AppBridge checks](../../e2e/test/mcp-app.test.ts) use the real 21-tool Drive listing and a synthetic authority. They cover presentation metadata, text parity, an opaque-origin browser sandbox and a workspace with no visible products. Vendor account testing and submission remain separate rollout steps.
