# 0082 Scaling a reviewed product directory

Branch decision, 2026-12-26. Extends [0079](0079-global-mcp.md), [0080](0080-mcp-authority.md) and [0081](0081-mcp-execution.md). The [wire contract](../specs/mcp-gateway.md) specifies the private discovery exchange. The [measurement log](../testing/mcp-evidence.md) describes what was timed.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D30 | Batch only discovery misses within one request and wave. | Repeated subject resolution was a measurable cost. Sharing that work across different callers would introduce a new authorization cache. The gateway uses a microtask and no extra collection timer. |
| D31 | Keep separate, signed list grants inside a bounded, non-bearer response. | Every product still verifies its own audience. One revoked app can drop out independently. Invalid response structure or unavailable infrastructure blocks that wave. Accounts still pays for each signature and each audit event. |
| D32 | Use each app's reviewed tools as an upper bound. Dynamic schema lookup may narrow the list. | The agent sees usable parameter names without arbitrary forwarding. A provider outage can hide tools. A second check before execution covers changes to live permissions. |
| D33 | Keep one portable server and render host-specific manifests and skills. | A client with no plugin system can use Streamable HTTP. Installation, OAuth fields, secret storage and review remain host-specific. Generated archives pin a single deployment and workspace. |
| D34 | Give Billing a separate, opt-in aggregate read scope. | Financial totals require an explicit grant and a current admin or owner. No ledger mutations, payment instruments or item-level records travel through these tools. Billing approval for a paid tool remains a separate check. |
| D35 | Admit future products by contract and a reviewed route. | Typed declarations, schema review, product checks and an explicit endpoint prevent automatic discovery from granting privileges. New services can ship without bespoke gateway handlers. Installation and configuration still require an owner. |
| D36 | Register the reserved Collab id only through the operator's first-party path. | The platform can expose existing discussions while keeping its REST audience, room RPC, file checks and custom notifications separate. No new room is created by a read. |

## Cost model

Let `V` be the visible products in a window, `B = 6` the concurrency ceiling, and `mᵢ` the independent cold misses in wave `i`. Per-request scheduling, cache state and application latency vary. With all misses reaching the same collection turn, the number of product exchanges is

```text
individual = Σ mᵢ
grouped    = Σ 1[mᵢ > 0]
saved      = Σ max(0, mᵢ - 1)
```

For an all-cold first-party list, this means `ceil(V / B)` exchanges, `V` list requests for single-page stateless products and one directory lookup. For a fully warm list, only the directory lookup remains. A split collection turn, fresh-session recovery, a legacy handshake or pagination adds work. A partial outage can remove results. There is no guarantee that parallel round trips cost the sum of their durations. End-to-end measurements include serialization, verification and application work.

The gateway can reuse the listing and its short discovery session, including the list-only token. Batching adds no role cache, policy cache, cross-request credential store or business-result cache. Grouping does not help direct calls, which intentionally pay for a new live grant. Test rollback with `MCP_BATCH_DISCOVERY=off` before enabling grouping. An older issuer must already enforce `access=1` and individual request binding. Never switch to the development profile as a compatibility measure.

## Alternatives and evidence

The following public engineering notes informed the design as reviewed on 2026-12-26. They describe separate products. They do not establish how every large company operates internally.

| Source | Design choice here |
| --- | --- |
| [Anthropic advanced tool use](https://www.anthropic.com/engineering/advanced-tool-use) and [MCP code execution](https://www.anthropic.com/engineering/code-execution-with-mcp) | Keep the initial context small. Search by intent and describe a single tool before running it. The workspace gateway accepts structured operations only. |
| [Cloudflare Code Mode](https://blog.cloudflare.com/code-mode/) | Reduce model round trips and tool catalogs. Use bounded server-side discovery. Running user programs would require a separate sandbox, metering and egress model. |
| [GitHub MCP server toolsets](https://github.com/github/github-mcp-server#tool-configuration) | Provide curated permission presets and explicit per-tool choices. Enforce them at Accounts even if a client ignores its local allowlist. |
| [MCP transport](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http), [authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization) and [security](https://modelcontextprotocol.io/docs/tutorials/security/security_best_practices) | Discover a protected resource, bind tokens to one resource, validate browser origins, use OAuth and avoid token passthrough. A private exchange between first-party services stays outside the MCP client contract. |
| [OpenAI Apps SDK](https://developers.openai.com/apps-sdk/plan/tools/) and [other host references](../../integrations/mcp/README.md) | Distinguish reads, destructive actions and effects reaching the outside world. Host annotations help the user decide. Only server controls authorize the action. |

A central materialized catalog could reduce directory latency. It would require a new invalidation contract for membership, consent, installation and product state. Start with targeted reads, keyset windows and per-request batches. Reconsider a replicated index only with measured pressure, a tested revocation bound and a live check before every grant.

## Required observations

Verify successful batch rows against single exchanges for a person and an agent. Record audit outcomes after uninstalling one app and after switching workspace access off. Reject mixed purposes, duplicate rows, mismatched subjects, audiences, scopes, expiry and reply types. Compare warm and cold list counts with grouping enabled and disabled. Confirm real policy and product validation on direct calls. See [Accounts tests](../../apps/accounts/test/mcp.test.ts) and [integrated product tests](../../e2e/test/mcp-products.test.ts).
