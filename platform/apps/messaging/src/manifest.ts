import { MESSAGING_APP, MESSAGING_EVENT_TYPES, messagingToolDeclarations } from "@admetos/contracts";

/** The Govern events the service reads: a held call asked for, decided, ran. */
export const GOVERN_APPROVAL_FILTER = "com.admetos.govern.call_approval.*";

/**
 * The messaging service's admetos.app.json, built from the contracts so the
 * gateway's declarations cannot drift from the tools. Served at
 * /.well-known/admetos-app.json; an operator registers it at /operator/apps.
 *
 * Installing it in a workspace is the admin's consent that the workspace's
 * agents and products may text the members who choose them, and that members
 * who ask for it get approval prompts by message.
 */
export function messagingManifest(publicUrl: string): Record<string, unknown> {
  const base = publicUrl.replace(/\/$/, "");
  return {
    manifestVersion: 1,
    id: MESSAGING_APP,
    name: "Messaging",
    description: "Text your agents from Slack, iMessage, WhatsApp, Telegram, SMS or email, and answer approvals by reply.",
    homepage: base,
    publisher: { name: "Admetos", url: "https://admetos.org", firstParty: true },
    auth: {
      redirectUris: [`${base}/callback`],
      scopes: ["openid", "messaging:read", "messaging:send", "events:publish", "events:subscribe", "events:read"],
      agents: { scopes: ["messaging:read", "messaging:send"] },
    },
    events: {
      publishes: [
        { type: MESSAGING_EVENT_TYPES.received, description: "A person's message reached the agent or product they chose. Ids only." },
        { type: MESSAGING_EVENT_TYPES.sent, description: "A message to a person went out, waited for quiet hours to end, or was refused. Ids only." },
        { type: MESSAGING_EVENT_TYPES.approvalAnswered, description: "A person approved or refused a held call by reply." },
        { type: MESSAGING_EVENT_TYPES.questionAnswered, description: "A question an agent asked was answered, or could not be sent (outcome unsent). Ids only; the asker reads the question from the service." },
        { type: MESSAGING_EVENT_TYPES.delivered, description: "A message that went out reached the person, was read, or failed after it was sent. Ids only." },
      ],
      // What the install grants. The service reads them through a pull consumer, so the endpoint never receives a push.
      subscribes: [{ filter: GOVERN_APPROVAL_FILTER, endpoint: `${base}/v1/events` }],
    },
    mcp: { protocolVersion: "2026-07-28", url: `${base}/mcp`, tools: messagingToolDeclarations() },
    categories: ["communication"],
  };
}
