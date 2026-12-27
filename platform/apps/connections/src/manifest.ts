import { CONNECTIONS_APP, CONNECTIONS_EVENT_TYPES, DEVELOPER_EVENT_TYPES, connectionsToolDeclarations } from "@admetos/contracts";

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
        { type: CONNECTIONS_EVENT_TYPES.channelsChanged, description: "A person's Slack link changed which channels become knowledge, which of them they can read, which products it is granted to, or its status. Its whole state at a new revision, ids only." },
        // Provider webhooks of org connections, normalized (ADR 0046). Ids, refs and hosts only.
        { type: DEVELOPER_EVENT_TYPES.githubPush, description: "A branch or tag was pushed in a connected GitHub repository." },
        { type: DEVELOPER_EVENT_TYPES.githubPullRequest, description: "A pull request was opened, updated, closed or merged." },
        { type: DEVELOPER_EVENT_TYPES.githubWorkflowRun, description: "A GitHub Actions workflow run finished." },
        { type: DEVELOPER_EVENT_TYPES.vercelDeploymentCreated, description: "A Vercel deployment started." },
        { type: DEVELOPER_EVENT_TYPES.vercelDeploymentReady, description: "A Vercel deployment is ready." },
        { type: DEVELOPER_EVENT_TYPES.vercelDeploymentError, description: "A Vercel deployment failed." },
        { type: DEVELOPER_EVENT_TYPES.vercelDeploymentCanceled, description: "A Vercel deployment was canceled." },
        { type: DEVELOPER_EVENT_TYPES.vercelDeploymentPromoted, description: "A Vercel deployment now serves production." },
        { type: DEVELOPER_EVENT_TYPES.cloudflareAlertFired, description: "A Cloudflare notification fired." },
        { type: DEVELOPER_EVENT_TYPES.cloudflareAlertResolved, description: "A Cloudflare notification resolved." },
      ],
    },
    mcp: { protocolVersion: "2026-07-28", url: `${base}/mcp`, tools: connectionsToolDeclarations() },
    categories: ["integrations"],
  };
}
