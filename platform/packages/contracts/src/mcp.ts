import * as z from "zod";
import { PERSON_SCOPES, SCOPES, type Scope } from "./scopes.js";

/**
 * The MCP gateway (ADR 0012): one Streamable HTTP MCP address per org,
 * `https://mcp.admetos.org/<org slug>`, that federates the tools of every app
 * installed in the org. Spec: specs/mcp-gateway.md.
 */

/** The gateway's access-token audience. Never an app's, so a gateway token verifies at no app. */
export const MCP_AUDIENCE = "urn:admetos:mcp";

export * from "./mcp-wire.js";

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
