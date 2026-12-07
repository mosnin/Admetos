import { PERSON_SCOPES, SCOPES, type Scope } from "./scopes.js";

/**
 * The MCP gateway (ADR 0012): one Streamable HTTP MCP address per org,
 * `https://mcp.admetos.com/<org slug>`, that federates the tools of every app
 * installed in the org. Spec: specs/mcp-gateway.md.
 */

/** The gateway's access-token audience. Never an app's, so a gateway token verifies at no app. */
export const MCP_AUDIENCE = "urn:admetos:mcp";

/** The gateway's public origin. Accounts maps any `resource` on it to `MCP_AUDIENCE`. */
export const MCP_ORIGIN = "https://mcp.admetos.com";

/** The manifest id of the gateway's own client: the only client that may exchange tokens. */
export const MCP_GATEWAY_APP = "mcp";

/** RFC 8693 token exchange, as the gateway uses it to get a per-app token. */
export const TOKEN_EXCHANGE_GRANT = "urn:ietf:params:oauth:grant-type:token-exchange";
export const ACCESS_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:access_token";

/** Exchanged tokens live at most this long (seconds), and never past the token they were exchanged from. */
export const EXCHANGED_TOKEN_TTL_SECONDS = 300;

/** The scopes a gateway token may carry: everything an installation can grant an app. Never a person scope. */
export const MCP_SCOPES = (Object.keys(SCOPES) as Scope[]).filter((s) => !(PERSON_SCOPES as readonly string[]).includes(s));

/** What a person's MCP client registers for and asks consent to: sign-in, a refresh token, and `MCP_SCOPES`. */
export const MCP_CLIENT_SCOPES: Scope[] = ["openid", "offline_access", ...MCP_SCOPES];

/**
 * A tool's `_meta` key naming the scopes it needs (an array of scope names).
 * The gateway lists and calls a tool only when the downstream token carries
 * every one of them.
 */
export const MCP_TOOL_SCOPES_META = "com.admetos/scopes";

/** The address of an org's gateway. */
export function mcpAddress(slug: string, origin: string = MCP_ORIGIN): string {
  return `${origin}/${slug}`;
}

/**
 * A federated tool's name: `<app>_<tool>`. App ids are slugs, which never
 * contain `_`, so the first `_` always splits them. Dots would read better but
 * break the tool-name rules of the Claude and OpenAI APIs.
 */
export function federatedToolName(appId: string, tool: string): string {
  return `${appId}_${tool}`;
}

export function splitFederatedToolName(name: string): { appId: string; tool: string } | undefined {
  const i = name.indexOf("_");
  if (i <= 0 || i === name.length - 1) return undefined;
  return { appId: name.slice(0, i), tool: name.slice(i + 1) };
}
