# 0049 Gateway hot path: reuse the exchanged token and the session

> [ADR 0080](0080-gateway-approval-continuity.md) proposes updated gateway behavior in SDK architecture 1.25. The decision below records the original design.

Status: accepted (2026-12-08). Changes how the MCP gateway (ADR 0012, 0025) reaches a downstream app; no contract or wire change.

## Context

Every tool call through the gateway did the same five network round trips before the app saw it: the tool catalog, a token exchange at Accounts, `initialize`, `notifications/initialized`, and the call. Measured offline in `apps/mcp/test/gateway.test.ts` with a counting fake network: 5 requests on every warm call, 10 calls in a row, one caller. Four of the five carry no information the previous call did not already have. The exchanged token lives five minutes, and an MCP session is valid until the app forgets it. A loop that runs agents over many small tool calls (ADR 0034) pays this on every step; the self-improvement loop of ADR 0047 and 0048 multiplies the calls further.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **Cache the downstream session with its exchanged token**, keyed by the SHA-256 of the caller's token plus the app id and MCP URL. Never by subject or org alone. | A cache keyed by who the caller is would hand one caller's session to another caller with the same subject and a different scope or membership. The token digest is exactly as specific as the exchange it saved, and the raw token is never a key. |
| 2 | **Lifetime** is the shorter of 30 seconds and the exchanged token's `expires_in` less 30 seconds. At most 1000 sessions; the oldest is dropped first. | Thirty seconds bounds how long a revoked membership or a changed scope can still ride a warm session, and the margin keeps a token from expiring mid call. |
| 3 | **Retry once, only when safe.** A reused session that the app answers with 404 or 401 (it forgot the session or the token) is dropped and the call is sent once more on a fresh exchange and session. Any other failure, and any failure on a fresh session, is not retried; a transport error drops the session. | A 404 or 401 means the app refused before running anything, so sending again cannot run the call twice. A timeout or 5xx might have run it (ADR 0038), so it is never resent. |
| 4 | **Held calls still exchange fresh.** A call re-run after approval (ADR 0026) does not use the cache. | The approval may come minutes later from a different person; the run must carry a token minted for it. |

Measured after: 2 requests per warm call (the catalog and the call), one exchange for ten calls. Five to two.

## Alternatives and failure modes

- **Cache the exchanged token only.** Saves one trip of four.
- **Long-lived sessions per org.** Crosses callers (decision 1) and outlives revocation.
- **Cache the catalog too.** The next trip to remove (the catalog is fetched per call to pin declarations, ADR 0025); left out here because the pinning rules need their own decision.
- Failure modes: a membership revoked inside the 30 second window (the warm session keeps the scope it was exchanged with until it ages out; Accounts' membership version from the parallel work tightens this); an app restart (404 on the next call, one transparent retry); memory (bounded at 1000 entries).

## Invariants, as tests

`apps/mcp/test/gateway.test.ts`, "hot path (ADR 0049)": a warm call is 2 requests over 10 calls with 1 exchange; a person's and an agent's sessions are never shared; a forgotten session is reopened once, in the order `tools/call`, `initialize`, `notifications/initialized`, `tools/call`; a session expires with its token after five minutes. All earlier gateway tests (held calls, indeterminate calls, approvals) pass unchanged.

## Migration path

None. Deploying the gateway is the whole change; apps see fewer `initialize` calls and nothing else.

## Security boundary

Keys are token digests, never tokens. No session crosses callers, apps or MCP URLs. A retry happens only on a refusal that proves nothing ran. The cache is in memory in one gateway instance; nothing is persisted.

## Solo account

Nothing to do; calls are faster.

## Product adoption

Every app behind the gateway (Operate, Podium, Pipes, Scalar, Govern) benefits with no change on its side.

## Owner steps

None. No environment variables, migrations or registrations.
