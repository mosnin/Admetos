import { z } from "zod";
import { MCP_ACCESS_KEY_PREFIX, MCP_ACCESS_KEY_LENGTH } from "./tokens.js";
import { Slug } from "./ids.js";
import { RECEIPT_ID_HEADER, SensitiveArea, ToolAccess, ToolName, ToolOutput } from "./policy.js";
import { PERSON_SCOPES, SCOPES, type Scope } from "./scopes.js";

/**
 * The MCP gateway (ADR 0012): one Streamable HTTP MCP address per org,
 * `https://mcp.admetos.org/<org slug>`, that federates the tools of every app
 * installed in the org. Spec: specs/mcp-gateway.md.
 */

/** The gateway's access-token audience. Never an app's, so a gateway token verifies at no app. */
export const MCP_AUDIENCE = "urn:admetos:mcp";

/** These fields belong exclusively to a delegated product credential.
 * Neither a gateway subject nor an inbound credential for re-exchange
 * may carry them, including explicit false or null values. */
export function hasMcpProductClaims(token: object) {
  return "admetos_mcp" in token || "admetos_mcp_selection" in token ||
    "admetos_agent_input" in token || "admetos_oauth_ticket" in token;
}

/** Opaque issuer lineage. Old readers reject a prefix they cannot
 * enforce. The prefix alone confers nothing, including on a refresh. */
export function mcpGrantKind(id: string) {
  if (id.length === 32 && /^[0-9a-f]{32}$/.test(id)) return "ordinary";
  if (id.length === 35 && /^r1_[0-9a-f]{32}$/.test(id)) return "firstReads";
  if (mcpGrantTicketNonce(id)) return "tickets";
  return undefined;
}

/** Each code has its own random identifier. The UUID is the public
 * per-consent input salt. Only Accounts sees the committed hashes. */
export function mcpGrantTicketNonce(id: string) {
  if (id.length === 72 && /^r2_[0-9a-f]{32}_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) {
    return id.slice(36);
  }
  return undefined;
}

/** Public OAuth proof profile, shared by Accounts and the resource server. */
export const MCP_DPOP_ALGORITHMS = ["ES256"] as const;
export const MCP_DPOP_AGE_SECONDS = 60;

/** Accounts adds only its own OIDC UserInfo endpoint for openid grants.
 * No other product or resource may share the gateway audience. */
export function mcpGatewayAudience(aud: unknown, issuer: string): boolean {
  if (aud === MCP_AUDIENCE) return true;
  return Array.isArray(aud) && aud.includes(MCP_AUDIENCE) && (aud.length === 1 ||
    (aud.length === 2 && aud.includes(issuer.replace(/\/+$/, "") + "/oauth2/userinfo")));
}

/** Default gateway base. Accounts maps a valid workspace resource to `MCP_AUDIENCE`. */
export const MCP_ORIGIN = "https://mcp.admetos.org";

/** The manifest id of the gateway's own client: the only client that may exchange tokens. */
export const MCP_GATEWAY_APP = "mcp";

/** The v1 graph set, in permission-document order. A new operation
 * requires its own explicit grant and a versioned migration. */
export const MCP_GRAPH_TOOLS = Object.freeze([
  "admetos_object", "admetos_related", "admetos_brief", "admetos_fitness",
] as const);
export const McpGraphTool = z.enum(MCP_GRAPH_TOOLS);
export type McpGraphTool = z.infer<typeof McpGraphTool>;

/** Exact core names in Gateway order. Used to validate instructions,
 * never to select a route, permission or level of access. */
export const MCP_CORE_TOOL_NAMES = Object.freeze([
  "admetos_search", "admetos_describe", "admetos_read", "admetos_read_group", "admetos_change", "admetos_call",
  ...MCP_GRAPH_TOOLS, "admetos_approval", "admetos_undo",
] as const);

/** RFC 8693 token exchange, as the gateway uses it to get a per-app token. */
export const TOKEN_EXCHANGE_GRANT = "urn:ietf:params:oauth:grant-type:token-exchange";
export const ACCESS_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:access_token";

/** Exchanged tokens live at most this long (seconds), and never past the token they were exchanged from. */
export const EXCHANGED_TOKEN_TTL_SECONDS = 300;
/** Lifetime ceiling for an individual, fully bound tools/call. */
export const MCP_CALL_TTL_SECONDS = 60;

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
export { MCP_ACCESS_KEY_PREFIX, MCP_ACCESS_KEY_LENGTH };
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
/** Opt in with 1 on admetos_search for scores and the next distinct
 * directory window. This is metadata for a host, never a product grant. */
export const MCP_SEARCH_WINDOWS_META = "com.admetos/search-windows";
/** At most 72 directory positions in one ranked request. A position can
 * require ten product pages and one discovery exchange. */
export const MCP_SEARCH_RANK_WINDOWS = 3;

/** The inputs are ordered by decreasing score and cover successive
 * windows. Earlier windows win ties. Preserve the local order without
 * depending on the host's collation implementation. */
export function mergeMcpLeaders<T extends { score: number }>(left: readonly T[], right: readonly T[], k: number): T[] {
  const result: T[] = [];
  let i = 0, j = 0;
  while (result.length < k && (i < left.length || j < right.length)) {
    if (j === right.length || (i < left.length && left[i]!.score >= right[j]!.score)) result.push(left[i++]!);
    else result.push(right[j++]!);
  }
  return result;
}

/** Optional schema projection on an authorized search. A small per-hit
 * bound also holds after merging the best hits from several windows. */
export const MCP_SEARCH_DETAIL_LIMIT = 3;
export const MCP_SEARCH_DETAIL_BYTES = 8 * 1024;
const descriptionSchema = z.record(z.string(), z.unknown());
export const McpSearchDetails = z.strictObject({
  inputSchema: descriptionSchema.refine(s => s.type === "object"),
  outputSchema: descriptionSchema.optional(),
  areas: z.array(SensitiveArea).max(SensitiveArea.options.length),
  output: ToolOutput,
  returnsCredential: z.boolean(),
  requiredScopes: ToolAccess.shape.scopes.optional(),
  principals: ToolAccess.shape.principals.optional(),
  personRoles: ToolAccess.shape.personRoles,
  requiresIdempotencyKey: z.literal(true).optional(),
}).refine(d => (d.requiredScopes === undefined) === (d.principals === undefined) &&
    (d.personRoles === undefined || d.principals?.includes("person") === true));
export type McpSearchDetails = z.infer<typeof McpSearchDetails>;

/** Enterprise requires host opt-in for a credential response. This flag
 * cannot grant scopes, skip approvals or substitute for authorization. */
export const ACCEPT_CREDENTIAL_META = "com.admetos/accept-credential";
export const RETURNS_CREDENTIAL_META = "com.admetos/returns-credential";
export const MCP_NATIVE_OPERATION_KEY = "admetosOperationKey";
/** A reference to the authorizing policy decision. Never a credential. */
export const MCP_RECEIPT_META = "com.admetos/receipt-id";

/** A gateway can have its own host, or its own path on the Accounts host.
 * The configured base is the single source for resource and approval URLs.
 * Keep the metadata at the RFC 9728 well-known path for that resource.
 */
export function mcpMount(base: string = MCP_ORIGIN) {
  const url = new URL(base);
  const path = url.pathname.replace(/\/+$/, "");
  if (url.username || url.password || url.search || url.hash ||
      !["https:", "http:"].includes(url.protocol) ||
      !/^(?:\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)*$/.test(path)) {
    throw new TypeError("Invalid MCP base URL");
  }
  return {
    origin: url.origin,
    base: url.origin + path,
    path,
    metadata: "/.well-known/oauth-protected-resource" + path,
  };
}

/** The address of an org's gateway. */
export function mcpAddress(slug: string, origin: string = MCP_ORIGIN): string {
  return `${mcpMount(origin).base}/${slug}`;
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
 * gateway lists canonical names and reversible dotted aliases that fit.
 * Others stay reachable through `admetos_call`.
 */
export const CLIENT_TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Stable, stateless transport spelling (ADR 0083). D_ is disjoint from
 * every real application id. The canonical form remains the sole identity
 * for search, approval, policy, operation keys, receipts and dispatch.
 */
export function nativeMcpName(appId: string, tool: string): string | undefined {
  const name = federatedToolName(appId, tool);
  if (CLIENT_TOOL_NAME.test(name)) return name;
  if (name.length > 62 || !tool.includes(".") || !Slug.safeParse(appId).success || !ToolName.safeParse(tool).success) return;
  const escaped = tool.replace(/[-_.]/g, c => c === "." ? "_" : c === "_" ? "-u" : "--");
  const alias = "D_" + appId + "_" + escaped;
  return CLIENT_TOOL_NAME.test(alias) ? alias : undefined;
}

/** Decode only a canonical encoding of a dotted name. No permissive
 * alternative spellings or unscoped lookups of shortened names. */
export function resolveMcpName(name: string): { appId: string; tool: string } | undefined {
  if (!name.startsWith("D_")) return splitFederatedToolName(name);
  if (!CLIENT_TOOL_NAME.test(name)) return;
  const parts = splitFederatedToolName(name.slice(2));
  if (!parts || !Slug.safeParse(parts.appId).success) return;
  const tool = parts.tool.replace(/--|-u|_/g, c => c === "_" ? "." : c === "-u" ? "_" : "-");
  if (tool.includes(".") && nativeMcpName(parts.appId, tool) === name) return { appId: parts.appId, tool };
}

/** Stateless MCP with per-request metadata and server/discover. Never negotiated in initialize. */
export const MCP_STATELESS_VERSION = "2026-07-28";

/** The MCP protocol versions the gateway speaks, newest first: the `initialize` (legacy) era (ADR 0058). */
export const MCP_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;

/** Request headers a browser MCP client sends, which a CORS preflight must allow (ADR 0058). */
export const MCP_CORS_REQUEST_HEADERS = ["authorization", "dpop", "content-type", "accept", "mcp-protocol-version", "mcp-method", "mcp-name", "mcp-session-id", "last-event-id"] as const;
/** Response headers a browser MCP client must be able to read: the challenge that starts OAuth, and the session and version headers. */
export const MCP_CORS_EXPOSED_HEADERS = ["www-authenticate", "mcp-session-id", "mcp-protocol-version", RECEIPT_ID_HEADER] as const;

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

/** A directory destination is a stable public HTTPS URL. Credentials,
 * fragments and user-supplied query parameters have no place in it.
 * Network resolution and address policy are a separate check at dispatch. */
export const McpDestination = z.string().max(2048).url().refine((s) => {
  if (!URL.canParse(s) || !s.startsWith("https://") || /[?#\\\s]/.test(s)) return false;
  const u = new URL(s);
  return u.protocol === "https:" && !u.username && !u.password && !s.slice(8).split("/")[0]!.includes("@");
}, "use a plain HTTPS endpoint without a query, credentials or fragment");
