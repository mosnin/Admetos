// Shared protocol names and value helpers without runtime schemas.
/** The gateway's public origin. Accounts maps any `resource` on it to `MCP_AUDIENCE`. */
export const MCP_ORIGIN = "https://mcp.admetos.org";

/** Experimental MCP capability and per-request metadata. Never a grant or a policy pin. */
export const MCP_CATALOG_META = "com.admetos/catalog";

/**
 * A tool's `_meta` key naming the scopes it needs (an array of scope names).
 * The gateway lists and calls a tool only when the downstream token carries
 * every one of them.
 */
export const MCP_TOOL_SCOPES_META = "com.admetos/scopes";

/**
 * A tool descriptor opts in with `1` when outputSchema describes success only.
 * On an execution error the same key in result._meta holds the failure data.
 * This leaves structuredContent absent for readers that always validate it.
 */
export const MCP_TOOL_ERROR_META = "com.admetos/tool-error";

/**
 * Error data is untrusted. Check the expected schema before interpreting it.
 * Earlier products use structuredContent. Never choose between two payloads.
 */
export function toolErrorDetails(result: unknown): Record<string, unknown> | undefined {
  if (!result || typeof result !== "object" || Array.isArray(result)) return;
  const { isError, _meta, structuredContent } = result as Record<string, unknown>;
  if (isError !== true) return;
  const detail = _meta && typeof _meta === "object" && !Array.isArray(_meta)
    ? (_meta as Record<string, unknown>)[MCP_TOOL_ERROR_META] : undefined;
  if (detail !== undefined && structuredContent !== undefined) return;
  const value = detail === undefined ? structuredContent : detail;
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
}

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

/**
 * A tool name every major MCP client takes (ADR 0058): the Claude and OpenAI
 * APIs both hold tool names to letters, digits, `_` and `-`, at most 64. The
 * gateway lists a federated tool at `/<slug>/all` only when its federated
 * name fits; any other stays reachable through `admetos_call`.
 */
export const CLIENT_TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** The MCP protocol versions the gateway speaks, newest first: the `initialize` (legacy) era (ADR 0058). */
export const MCP_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;

/** Request headers a browser MCP client sends, which a CORS preflight must allow (ADR 0058). */
export const MCP_CORS_REQUEST_HEADERS = ["authorization", "content-type", "accept", "mcp-protocol-version", "mcp-session-id", "last-event-id"] as const;
/** Response headers a browser MCP client must be able to read: the challenge that starts OAuth, and the session and version headers. */
export const MCP_CORS_EXPOSED_HEADERS = ["www-authenticate", "mcp-session-id", "mcp-protocol-version"] as const;

/**
 * Whether an `Origin` header may reach an MCP endpoint (ADR 0058, Streamable
 * HTTP's DNS-rebinding rule): an http or https origin, nothing else. Every
 * call is authorized by its bearer token alone and no cookie is ever read, so
 * a web page gains nothing by calling from its own origin; what is refused is
 * an opaque origin (`null`) and anything that is not a web origin.
 */
export function acceptableOrigin(origin: string): boolean {
  if (origin === "null") return false;
  try {
    const u = new URL(origin);
    return (u.protocol === "https:" || u.protocol === "http:") && u.origin === origin;
  } catch {
    return false;
  }
}

export function splitFederatedToolName(name: string): { appId: string; tool: string } | undefined {
  const i = name.indexOf("_");
  if (i <= 0 || i === name.length - 1) return undefined;
  return { appId: name.slice(0, i), tool: name.slice(i + 1) };
}
