# Messaging

Text your agents from Slack, iMessage, WhatsApp, Telegram, SMS or email, and answer approvals by reply (ADR 0037, ADR 0063, ADR 0066, ADR 0070, ADR 0076, `docs/specs/messaging.md`). On Slack each agent posts under its own name and face, `@AgentName` reaches that agent, a reply in a thread goes to whoever started it, and `/admetos`, the Home tab and record unfurls act as the member's linked Admetos person.

- `src/service.ts`: handles and their proof, routing, consent, sending, the inbox, approval prompts, lifecycle and upkeep.
- `src/photon.ts`, `src/slack.ts`, `src/bird.ts`: the provider adapters; `src/webhooks.ts`: their signature checks; `slack-app-manifest.yaml`: the Slack app to create.
- `src/slack-surfaces.ts`: the `/admetos` command, the App Home tab and link unfurls, read through the Graph.
- `src/face.ts`: an agent's still face (PNG and SVG) for Slack's icon, served at `/v1/faces/<agent>.png`.
- `src/installs.ts`, `src/seal.ts`: lines installed for one workspace (a Slack workspace), with their credentials sealed.
- `src/govern.ts`: the pull consumer for Govern's approval events.
- `src/app.ts`, `src/mcp.ts`: REST routes and the MCP endpoint. The agent layer reads and answers a resident's home conversation through `/v1/agents/:agent/*` (ADR 0076). `src/index.ts` is the composition root.

`pnpm test` runs offline: `fakeMessagingProvider` from `@admetos/conformance`, and each real adapter over a fake of its provider (`test/providers.ts`, fixtures in `test/fixtures`). A provider is on only when its secrets are set; with none, nothing links or sends and those calls answer `provider_unavailable`.
