import { z } from "zod";
import { PERSON_SCOPES, SCOPES, type Scope } from "./scopes.js";

/**
 * The MCP gateway (ADR 0012): one Streamable HTTP MCP address per org,
 * `https://mcp.admetos.org/<org slug>`, that federates the tools of every app
 * installed in the org. Spec: specs/mcp-gateway.md.
 */

/** The gateway's access-token audience. Never an app's, so a gateway token verifies at no app. */
export const MCP_AUDIENCE = "urn:admetos:mcp";

/** The gateway's public origin. Accounts maps any `resource` on it to `MCP_AUDIENCE`. */
export const MCP_ORIGIN = "https://mcp.admetos.org";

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
 * MCP access keys (ADR 0059): for a client that takes only a pasted token
 * (Grok's remote MCP tool sends `authorization` as the header). A person mints
 * one for one workspace, with the scopes and expiry they pick; the gateway
 * trades it at Accounts for an ordinary short-lived gateway token on every
 * request, so no app ever sees the key.
 */
export const MCP_ACCESS_KEY_PREFIX = "amk_";
/** Random characters after the prefix (base62, about 238 bits). */
export const MCP_ACCESS_KEY_LENGTH = 40;
/** The longest a key may live, in days. */
export const MCP_ACCESS_KEY_MAX_DAYS = 90;
/** The grant the gateway's client trades a key with at `/oauth2/token`, with `access_key=<key>`. */
export const MCP_ACCESS_KEY_GRANT = "urn:admetos:params:oauth:grant-type:mcp-access-key";
/** The `client_id` of a gateway token traded for a key. No OAuth client has it. */
export const MCP_ACCESS_KEY_CLIENT = "admetos-access-key";
/** A gateway token traded for a key lives this long (seconds), and never past the key. */
export const MCP_ACCESS_KEY_TOKEN_TTL_SECONDS = 300;
/** The scopes a key may hold: the gateway's, without sign-in or refresh. */
export const MCP_ACCESS_KEY_SCOPES: Scope[] = [...MCP_SCOPES];

/** Whether a bearer is shaped like an MCP access key (it says nothing about whether it is live). */
export function isMcpAccessKey(bearer: string): boolean {
  return bearer.length === MCP_ACCESS_KEY_PREFIX.length + MCP_ACCESS_KEY_LENGTH && bearer.startsWith(MCP_ACCESS_KEY_PREFIX) && /^[A-Za-z0-9]+$/.test(bearer.slice(MCP_ACCESS_KEY_PREFIX.length));
}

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

// ---- the action journal (ADR 0032) ----------------------------------------

/** A journal entry's id: what a call's result names under `com.admetos/journal` and `admetos_undo` takes. */
export const JOURNAL_ID_PATTERN = /^jrn_[0-9a-z]{26}$/;
export const JournalId = z.string().regex(JOURNAL_ID_PATTERN);

/** A journaled call's URN, the subject of its `call.compensated` event. */
export function journalUrn(id: string): string {
  return `urn:admetos:${MCP_GATEWAY_APP}:call:${id}`;
}

/**
 * What the gateway publishes on the bus (`com.admetos.mcp.*`, source
 * `adm://mcp`), as a platform publisher.
 */
export const MCP_EVENT_TYPES = {
  /** An inverse ran for a journaled call (ADR 0032 decision 7): it was taken back, or the attempt failed. */
  callCompensated: "com.admetos.mcp.call.compensated",
} as const;

const Principal = z.object({ kind: z.enum(["person", "agent"]), id: z.string().min(1).max(200) }).strict();
const ToolId = z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/);

/**
 * The payload of `call.compensated`: ids only. Never arguments, results or
 * the record's fields. `of` made the call; `by` took it back (the same
 * principal, or an owner, admin or the agent's owner). `receipt` is the
 * policy receipt of the inverse, `reason` a failure's code.
 */
export const CallCompensatedData = z
  .object({
    org: z.string().min(1).max(200),
    call: JournalId,
    app: z.string().regex(/^[a-z][a-z0-9-]{0,62}$/),
    tool: ToolId,
    inverse: ToolId,
    outcome: z.enum(["compensated", "failed"]),
    reason: z.string().regex(/^[a-z_:0-9-]{1,64}$/).optional(),
    of: Principal,
    by: Principal,
    receipt: z.string().regex(/^[A-Za-z0-9._~:-]{1,100}$/).optional(),
  })
  .strict();
export type CallCompensatedData = z.infer<typeof CallCompensatedData>;
