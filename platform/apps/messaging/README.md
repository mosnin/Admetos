# Messaging

Text your agents from iMessage, WhatsApp, Telegram, SMS or email, and answer approvals by reply (ADR 0037, `docs/specs/messaging.md`).

- `src/service.ts`: handles and their proof, routing, consent, sending, the inbox, approval prompts, lifecycle and upkeep.
- `src/photon.ts`: the Photon 2.0 adapter and Standard Webhooks verification.
- `src/govern.ts`: the pull consumer for Govern's approval events.
- `src/app.ts`, `src/mcp.ts`: REST routes and the MCP endpoint. `src/index.ts` is the composition root.

`pnpm test` runs offline against `fakeMessagingProvider` from `@admetos/conformance`. Without the Photon secrets nothing links or sends and those calls answer `provider_unavailable`.
