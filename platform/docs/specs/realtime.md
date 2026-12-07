# Realtime spec

Port: `RealtimeProvider` in `@admetos/sdk/realtime` (`publish`, `issueSubscribeToken`). Adapters: Ably (REST, default), memory (tests, vendor-free).

Channels, all org-scoped:
- `org:<orgId>:events`: summaries of every event in the org
- `org:<orgId>:app:<app>`: one app's events
- `org:<orgId>:<app>:<resource>`: app-defined live surfaces (a doc, an agent run)

Messages carry `{id, type, subject, time, source}`, never the full payload; clients refetch through the product API, which re-applies authorization. Tokens are subscribe-only, at most one hour, and only name channels of the token's org.
