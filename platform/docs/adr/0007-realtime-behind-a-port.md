# 0007 Realtime behind a port, Ably by default

Status: accepted (2026-12-07)

- Live sync goes through `RealtimeProvider` (`@admetos/sdk/realtime`): publish, and mint subscribe-only tokens scoped to one org's named channels.
- The default adapter is Ably over its REST API (no SDK in server bundles); an in-memory adapter runs tests and vendor-free installs.
- Realtime carries notifications, not truth. The event store or the product's database is the source of record; a dropped message costs a refetch.
- Channel names are org-prefixed (`org:<orgId>:…`), and a token can never name another org's channel.
