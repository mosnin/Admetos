# Realtime spec

Port: `RealtimeProvider` in `@admetos/sdk/realtime` (`publish`, `issueSubscribeToken`). Adapters: Ably (REST, default), memory (tests, vendor-free).

Channels, all org-scoped:
- `org:<orgId>:events`: summaries of every event in the org
- `org:<orgId>:app:<app>`: one app's events
- `org:<orgId>:<app>:<resource>`: app-defined live surfaces (a doc, an agent run)

Messages carry `{id, type, subject, time, source}`, never the full payload; clients refetch through the product API, which re-applies authorization. Tokens are subscribe-only, at most one hour, and only name channels of the token's org.

Tokens come from the bus, `POST /v1/realtime/token` (scope `realtime:subscribe`), which refuses any channel outside the token's org with 403 and answers 503 when realtime is not configured (`ABLY_API_KEY` unset).

## Browsers
A browser listens without a vendor SDK. `RealtimeBrowserFeed` (`origin`, `url(token, channels)`) turns a subscribe token into one Server-Sent Events URL the page opens with `EventSource`; the Ably adapter (`ablyBrowserFeed`) builds `https://realtime.ably.io/sse?v=1.2&channels=…&accessToken=…`. The token rides in the URL because EventSource sends no headers, which is why it must stay subscribe-only, single-org and short. The page's CSP allows `connect-src` to `origin` and nothing else. Swapping the provider swaps the adapter; the page's script does not change.

First user: the console's activity page (`specs/console.md`, "Activity"). Its server gets the token from the bus and hands the page the URL only; on each message the page refetches from Accounts, and when the stream closes or realtime is off it polls every 15 seconds.

## Collaboration channels
`org:<orgId>:collab:<room>` carries room operations (Yjs updates, presence, broadcast) for `@admetos/collab`, the one exception to "notifications only" (ADR 0063). The store stays the truth: updates carry a sequence and a gap triggers a resync. Tokens for it are minted by the room after its own access check.
