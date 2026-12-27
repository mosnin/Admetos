# 0132 Sign in from a custom host or a local desktop

Branch decision, 27 December 2026. Extends [connection proofs](0131-mcp-sender-proofs.md), [client packages](0082-mcp-federation.md) and [consent](0130-mcp-consent.md). The native app flow follows [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252.html) using an external browser and an IPv4 loopback return.

A plugin manifest can select a remote MCP endpoint. Responsibility for OAuth usually stays with a host whose protocol support varies by version. Offer a client for integrators and an optional, independently reviewed program for local agents that can run stdio. Both should support the gateway's proof requirement without a plaintext credential file.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D271 | Export `@admetos/sdk/mcp-oauth` as a separate entry point. Use `oauth4webapi` and `jose` for the protocol, proofs and signed token checks. Pin the HTTPS issuer and workspace resource independently. | Product workers do not need to import an interactive authorization flow. The public host must know both trusted addresses before discovery. A generic third-party issuer is outside this contract. |
| D272 | Support one-time public registration plus exact reuse. Bind the code to a private key and PKCE. Request sign-in and an explicit scope subset. Preserve the identity, membership and grant during renewal. | A user can decline optional scopes. A new device or registration can require new approval. Missing refresh consent means shorter sessions. |
| D273 | Keep the key and credentials in memory. Expose an immutable session, bounded high-level calls and a fetch hook for one endpoint. Refuse credential opt-in and caller-supplied authorization. | A program controlling the host can still exercise its access. Restrict capabilities server-side. Restarting requires interactive sign-in unless the host has implemented separate protected account storage. |
| D274 | Renew on demand within 30 seconds of expiry. Allow one in-flight rotation. Close the session after losing a renewal response and never replay an action. | A waiter may leave without cancelling another caller's renewal. A failure costs reauthorization. Recover uncertain operations separately. |
| D275 | Build a separate, address-pinned Node 22+ host. Include a digest list, licenses, a reviewed dependency allowlist, setup instructions and no runtime installation. | A desktop user can inspect the exact executable and public profile. Each target deployment needs its own build. A digest requires an independently trusted source. Desktop execution is optional. |
| D276 | Bind the registered loopback port before opening a browser. Accept one matching callback, close the socket and use the same bounded stdio framing as the key bridge. | The issuer stores an exact URI. A busy port is a visible failure. The desktop and the agent must be trusted. A public registration is separate from workspace admission and user consent. |
| D277 | Answer `server/discover` from the static local protocol declaration. Delay one shared sign-in until a request needs the gateway. | The official v2 stdio client can launch a short-lived discovery process. This avoids duplicate prompts. A successful probe says nothing about a remote server or this user's authority. HTTP discovery remains authenticated. |

## Lifecycle

The process starts with public configuration. During sign-in, concurrent calls share a promise. No credential enters the caller's parameters, MCP output or a registration file. A new request can use a verified credential only while the session is open. A replacement is accepted only after verification and cannot widen the previous scope set. The issuer remains responsible for the continuous grant check and the gateway remains responsible for each live authorization.

Renewal stores the pending promise before another caller can enter the event loop. Every caller either sees that same exchange, obtains an unexpired credential, or stops. A local close prevents a late exchange from reopening a session. Disconnect captures the current credential or pending replacement before closing and shares one revocation attempt. This is a per-session property. Process termination, network loss, clock drift or another host can change the outcome. Revoking consent and reconciling an uncertain action are independent tasks.

See [host checks](../testing/mcp-evidence.md#interactive-host-checks), [the rollout procedure](../runbooks/mcp.md#desktop-oauth-pilot) and the [SDK example](../../packages/sdk/README.md#interactive-oauth).
