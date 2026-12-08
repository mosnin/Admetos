import { CONNECTIONS_APP, CONNECTIONS_EVENT_TYPES, connectionsToolDeclarations } from "@admetos/contracts";

/**
 * The connections service's admetos.app.json, built from the contracts so the
 * gateway's declarations and the catalog cannot drift. Served at
 * /.well-known/admetos-app.json; an operator registers it at /operator/apps.
 *
 * Installing it in a workspace is the admin's consent to put the connected
 * tools in the workspace's MCP gateway (for people and for agents Govern
 * verified) and to let Instant calls charge the workspace wallet.
 */
export function connectionsManifest(publicUrl: string): Record<string, unknown> {
  const base = publicUrl.replace(/\/$/, "");
  return {
    manifestVersion: 1,
    id: CONNECTIONS_APP,
    name: "Connections",
    description: "Apps the workspace connected once in Admetos, for every product and agent its grants allow.",
    homepage: base,
    publisher: { name: "Admetos", url: "https://admetos.org", firstParty: true },
    auth: {
      redirectUris: [`${base}/callback`],
      scopes: ["openid", "connections:read", "connections:use", "events:publish", "wallet:charge"],
      agents: { scopes: ["connections:read", "connections:use"] },
    },
    events: {
      publishes: [
        { type: CONNECTIONS_EVENT_TYPES.connected, description: "A connection finished connecting." },
        { type: CONNECTIONS_EVENT_TYPES.disconnected, description: "A connection was disconnected or revoked." },
        { type: CONNECTIONS_EVENT_TYPES.called, description: "A connected or Instant tool was called. Ids only." },
      ],
    },
    mcp: { url: `${base}/mcp`, tools: connectionsToolDeclarations() },
    categories: ["integrations"],
  };
}
