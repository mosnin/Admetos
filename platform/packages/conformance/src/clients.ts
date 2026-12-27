import { CLIENT_TOOL_NAME, nativeMcpName, MCP_PROTOCOL_VERSIONS, MCP_STATELESS_VERSION, type AppManifest } from "@admetos/contracts";
import type { Check } from "./check.js";
import type { AppUnderTest } from "./index.js";

/**
 * "Any AI connects once" (ADR 0058): what each major MCP client does when a
 * person adds an MCP endpoint as a remote connector, replayed against the
 * endpoint in process. One profile per client; `checkMcpClient` runs a
 * profile and says what that client would trip on.
 *
 * Each profile records how much of it was confirmed from the client's
 * public documentation (`source`): where a requirement could not be read,
 * the profile follows the MCP specification and says so.
 */
export interface McpClientProfile {
  id: string;
  name: string;
  /** `oauth`: the client finds the authorization server from the endpoint's 401 and signs the person in. `bearer`: the caller pastes a token. */
  auth: "oauth" | "bearer";
  /** Where the client asks the authorization server to send the person back. */
  redirectUri?: string;
  /** Set for a client that runs in a browser page: every request carries this Origin and is preflighted. */
  origin?: string;
  /** The version the client asks for in initialize. */
  protocolVersion: string;
  /** A client of the handshake-free revision: it tries that first and falls back to initialize on a 400. */
  modern?: boolean;
  /** How an `oauth` client names itself: it registers (RFC 7591), or its client_id is the URL of a client ID metadata document. Default `dynamic`. */
  registration?: "dynamic" | "metadata-document";
  /**
   * The client uses `redirectUri` only when the authorization server advertises
   * `authorization_response_iss_parameter_supported`, and then refuses an
   * authorization response whose `iss` is missing or another issuer's (RFC 9207).
   */
  issuerIdentification?: boolean;
  /** For a `bearer` client: what the person pastes is sent as the whole Authorization header value. */
  pastedHeader?: "authorization";
  /** Where the profile's requirements come from. */
  source: string;
}

/** The handshake-free revision of the MCP specification; a client on it falls back to initialize (ADR 0058). */
export const MODERN_PROTOCOL_VERSION = MCP_STATELESS_VERSION;
/** The modern revision's "unsupported version" error: a server that answers it is telling a modern client it speaks modern, so it must not. */
export const MODERN_UNSUPPORTED_VERSION_CODE = -32022;

export const CLIENT_PROFILES = {
  claude: {
    id: "claude",
    name: "Claude (claude.ai, Desktop and mobile connectors)",
    auth: "oauth",
    redirectUri: "https://claude.ai/api/mcp/auth_callback",
    protocolVersion: "2025-06-18",
    source: "Anthropic, Building connectors: authentication (claude.com/docs/connectors/building/authentication): the hosted callback",
  },
  "claude-code": {
    id: "claude-code",
    name: "Claude Code",
    auth: "oauth",
    redirectUri: "http://localhost:33418/callback",
    protocolVersion: "2025-06-18",
    source: "Anthropic, Building connectors: authentication (Claude Code signs in on a loopback redirect, any port)",
  },
  chatgpt: {
    id: "chatgpt",
    name: "ChatGPT (connectors and apps, workspaces included)",
    auth: "oauth",
    redirectUri: "https://chatgpt.com/connector_platform_oauth_redirect",
    issuerIdentification: true,
    protocolVersion: "2025-06-18",
    source:
      "OpenAI, Build plugins: authentication (developers.openai.com/plugins/build/auth): the stable callback only with authorization_response_iss_parameter_supported and a matching iss, else refused",
  },
  "chatgpt-callback": {
    id: "chatgpt-callback",
    name: "ChatGPT, against a server without issuer identification",
    auth: "oauth",
    redirectUri: "https://chatgpt.com/connector/oauth/cb_conformance01",
    protocolVersion: "2025-06-18",
    source: "OpenAI, Build plugins: authentication: the per-connector callback https://chatgpt.com/connector/oauth/{callback_id}",
  },
  "chatgpt-cimd": {
    id: "chatgpt-cimd",
    name: "ChatGPT, naming itself by a client ID metadata document",
    auth: "oauth",
    registration: "metadata-document",
    redirectUri: "https://chatgpt.com/connector_platform_oauth_redirect",
    issuerIdentification: true,
    protocolVersion: "2025-06-18",
    source: "OpenAI, Build plugins: authentication, and community reports of submissions using client ID metadata documents",
  },
  grok: {
    id: "grok",
    name: "Grok (xAI API remote MCP tools)",
    auth: "bearer",
    pastedHeader: "authorization",
    protocolVersion: "2025-03-26",
    source:
      "xAI, Remote MCP tools (docs.x.ai/developers/tools/remote-mcp): server_url, an optional authorization sent as the Authorization header, extra headers, allowed_tools; Streamable HTTP or SSE",
  },
  cursor: {
    id: "cursor",
    name: "Cursor desktop / Grok Build",
    auth: "oauth",
    redirectUri: "http://localhost:8787/callback",
    protocolVersion: "2025-11-25",
    source: "cursor.com/docs/context/mcp (desktop callback). Protocol revision is the matrix fixture.",
  },
  "grok-build": {
    id: "grok-build",
    name: "Grok Build Agents / Cursor web",
    auth: "oauth",
    redirectUri: "https://www.cursor.com/agents/mcp/oauth/callback",
    protocolVersion: "2025-11-25",
    source: "docs.grok.com/build/agents-window/mcp (web callback). Protocol revision is the matrix fixture.",
  },
  gemini: {
    id: "gemini",
    name: "Gemini CLI",
    auth: "oauth",
    redirectUri: "http://localhost:49821/oauth/callback",
    issuerIdentification: true,
    protocolVersion: "2025-11-25",
    source: "geminicli.com/docs/tools/mcp-server (loopback on a random port with iss). Protocol revision is the matrix fixture.",
  },
  browser: {
    id: "browser",
    name: "A browser client (MCP Inspector and web apps)",
    auth: "oauth",
    origin: "http://localhost:6274",
    redirectUri: "http://localhost:6274/oauth/callback",
    protocolVersion: "2025-11-25",
    source: "MCP transport specification (Origin) and Fetch (CORS)",
  },
  modern: {
    id: "modern",
    name: "A client of the handshake-free revision",
    auth: "oauth",
    redirectUri: "http://127.0.0.1:8976/callback",
    protocolVersion: "2025-11-25",
    modern: true,
    source: "MCP specification 2026-07-28, backward compatibility",
  },
} as const satisfies Record<string, McpClientProfile>;
export type ClientProfileId = keyof typeof CLIENT_PROFILES;

/**
 * What a client makes of the authorization response it is sent back with
 * (RFC 9207), as the profile says it checks it: an empty list when it goes
 * on to redeem the code. `metadata` is the authorization server's.
 */
export function authorizationResponseProblems(profile: McpClientProfile, metadata: Record<string, unknown>, callback: string, issuer: string): string[] {
  const url = new URL(callback);
  const problems: string[] = [];
  if (profile.redirectUri && `${url.origin}${url.pathname}` !== profile.redirectUri) problems.push(`sent back to ${url.origin}${url.pathname}, not ${profile.redirectUri}`);
  if (url.searchParams.has("error")) problems.push(`the authorization server answered ${url.searchParams.get("error")}`);
  if (!url.searchParams.get("code")) problems.push("no code in the authorization response");
  if (profile.issuerIdentification) {
    if (metadata.authorization_response_iss_parameter_supported !== true) problems.push("the authorization server does not advertise issuer identification");
    const iss = url.searchParams.get("iss");
    if (iss === null) problems.push("the authorization response carries no iss although the server advertises it");
    else if (iss !== issuer) problems.push(`the authorization response names issuer ${iss}, not ${issuer}`);
  }
  return problems;
}

/** An MCP endpoint in process, for the client rules (`AppUnderTest.mcpEndpoint`). */
export interface McpEndpoint {
  /** The address a person pastes into the client. */
  url: string;
  /** Answers every request the client makes: the endpoint, its protected resource metadata and, with `authorizationServer`, the issuer's discovery. */
  fetch(req: Request): Promise<Response>;
  /** A token this client would hold for the endpoint: signed in through OAuth for an `oauth` profile, pasted for `bearer`. */
  token(profile: McpClientProfile): Promise<string>;
  /** The tool call to make once listed; default the first read-only tool that needs no arguments. */
  call?: { name: string; arguments?: Record<string, unknown> };
  /** Also read the authorization server's metadata through `fetch` (both discovery documents). */
  authorizationServer?: boolean;
}

interface RpcAnswer {
  status: number;
  headers: Headers;
  body?: { result?: Record<string, unknown>; error?: { code?: number; message?: string } };
}

/** A JSON-RPC answer from a JSON body or an event stream (the last `data:` frame that parses). */
async function readAnswer(res: Response): Promise<RpcAnswer> {
  const text = await res.text();
  let body: RpcAnswer["body"];
  if ((res.headers.get("content-type") ?? "").includes("text/event-stream")) {
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      try {
        body = JSON.parse(line.slice(5).trim()) as RpcAnswer["body"];
      } catch {
        /* a frame that is not JSON is not the answer */
      }
    }
  } else if (text) {
    try {
      body = JSON.parse(text) as RpcAnswer["body"];
    } catch {
      body = undefined;
    }
  }
  return { status: res.status, headers: res.headers, body };
}

const listed = (value: string | null) => (value ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);

/**
 * Run one client profile against an endpoint: discovery from the 401, the
 * browser preflight, the modern client's fallback, initialize, tools/list
 * and one tool call, each as that client sends it. Resolves the problems a
 * person would hit in that client, empty when it connects.
 */
export async function checkMcpClient(profile: McpClientProfile, endpoint: McpEndpoint): Promise<string[]> {
  const problems: string[] = [];
  const base = { "content-type": "application/json", accept: "application/json, text/event-stream", ...(profile.origin ? { origin: profile.origin } : {}) };
  const cors = (res: Response, what: string) => {
    if (!profile.origin) return;
    const allowed = res.headers.get("access-control-allow-origin");
    if (allowed !== profile.origin && allowed !== "*") problems.push(`${what}: a browser at ${profile.origin} cannot read the answer (Access-Control-Allow-Origin is ${allowed ?? "absent"})`);
    if (res.headers.get("access-control-allow-credentials") === "true") problems.push(`${what}: allows credentials; a bearer-only endpoint never should`);
  };
  let id = 0;
  const post = async (body: unknown, headers: Record<string, string> = {}) => endpoint.fetch(new Request(endpoint.url, { method: "POST", headers: { ...base, ...headers }, body: JSON.stringify(body) }));
  const rpc = (method: string, params: Record<string, unknown>, headers: Record<string, string>) => post({ jsonrpc: "2.0", id: ++id, method, params }, headers);

  // 1. Discovery: the challenge names the protected resource metadata, which names the authorization server.
  if (profile.auth === "oauth") {
    const challenge = await rpc("initialize", { protocolVersion: profile.protocolVersion, capabilities: {}, clientInfo: { name: profile.id, version: "1" } }, {});
    if (challenge.status !== 401) problems.push(`without a token: expected 401, got ${challenge.status}`);
    cors(challenge, "the 401");
    if (profile.origin && !listed(challenge.headers.get("access-control-expose-headers")).includes("www-authenticate")) problems.push("the 401: WWW-Authenticate is not exposed to a browser, so it cannot start OAuth");
    const prmUrl = /resource_metadata="([^"]+)"/.exec(challenge.headers.get("www-authenticate") ?? "")?.[1];
    if (!prmUrl) {
      problems.push("the 401 names no resource_metadata in WWW-Authenticate");
    } else {
      const res = await endpoint.fetch(new Request(prmUrl, { headers: profile.origin ? { origin: profile.origin } : {} }));
      cors(res, "protected resource metadata");
      const prm = res.ok ? ((await res.json().catch(() => null)) as { resource?: unknown; authorization_servers?: unknown } | null) : null;
      if (!prm) problems.push(`protected resource metadata at ${prmUrl}: ${res.status}`);
      else {
        if (prm.resource !== endpoint.url) problems.push(`protected resource metadata names resource ${String(prm.resource)}, not ${endpoint.url}`);
        const servers = Array.isArray(prm.authorization_servers) ? prm.authorization_servers.filter((s): s is string => typeof s === "string") : [];
        if (!servers.length) problems.push("protected resource metadata names no authorization_servers");
        else if (endpoint.authorizationServer) {
          for (const path of ["/.well-known/oauth-authorization-server", "/.well-known/openid-configuration"]) {
            const r = await endpoint.fetch(new Request(`${servers[0]}${path}`, { headers: profile.origin ? { origin: profile.origin } : {} }));
            cors(r, path);
            const meta = r.ok ? ((await r.json().catch(() => null)) as Record<string, unknown> | null) : null;
            if (!meta) {
              problems.push(`${servers[0]}${path}: ${r.status}`);
              continue;
            }
            if (!(meta.code_challenge_methods_supported as unknown[] | undefined)?.includes("S256")) problems.push(`${path}: does not advertise S256 PKCE`);
            if (profile.registration === "metadata-document") {
              if (meta.client_id_metadata_document_supported !== true) problems.push(`${path}: does not advertise client_id_metadata_document_supported, so this client cannot name itself`);
            } else if (typeof meta.registration_endpoint !== "string") problems.push(`${path}: offers no dynamic registration`);
            if (profile.issuerIdentification && meta.authorization_response_iss_parameter_supported !== true) {
              problems.push(`${path}: does not advertise authorization_response_iss_parameter_supported, so this client will not use ${profile.redirectUri}`);
            }
          }
        }
      }
    }
  }

  // 2. A browser preflights every request that carries a bearer token.
  if (profile.origin) {
    const pre = await endpoint.fetch(
      new Request(endpoint.url, { method: "OPTIONS", headers: { origin: profile.origin, "access-control-request-method": "POST", "access-control-request-headers": "authorization, content-type, mcp-protocol-version" } }),
    );
    if (pre.status < 200 || pre.status > 299) problems.push(`preflight: expected 2xx, got ${pre.status}`);
    cors(pre, "preflight");
    const headers = listed(pre.headers.get("access-control-allow-headers"));
    for (const h of ["authorization", "content-type", "mcp-protocol-version"]) if (!headers.includes(h) && !headers.includes("*")) problems.push(`preflight: does not allow the ${h} header`);
    if (!listed(pre.headers.get("access-control-allow-methods")).includes("post")) problems.push("preflight: does not allow POST");
  }

  const token = await endpoint.token(profile);
  // A client that sends what was pasted as the whole header (Grok's `authorization`) is given `Bearer <key>` by the person.
  const auth = { authorization: profile.pastedHeader === "authorization" ? token : `Bearer ${token}` };

  // Modern clients send the complete per-request metadata on discovery, list and call.
  const metadata = {
    "io.modelcontextprotocol/protocolVersion": MODERN_PROTOCOL_VERSION,
    "io.modelcontextprotocol/clientInfo": { name: profile.id, version: "1" },
    "io.modelcontextprotocol/clientCapabilities": {},
  };
  const stateless = async (method: string, params: Record<string, unknown>) =>
    readAnswer(await rpc(method, { ...params, _meta: metadata }, {
      ...auth, "mcp-protocol-version": MODERN_PROTOCOL_VERSION, "mcp-method": method,
      ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}),
    }));
  const verifyModern = (answer: RpcAnswer, method: string) => {
    const result = answer.body?.result;
    if (result?.resultType !== "complete") problems.push(method + ": expected a complete result");
    if (method !== "tools/call" && (typeof result?.ttlMs !== "number" || result.ttlMs < 0 ||
      (result.cacheScope !== "private" && result.cacheScope !== "public"))) problems.push(method + ": missing cache semantics");
  };
  let modern = false;
  if (profile.modern) {
    const first = await stateless("server/discover", {});
    if (first.status === 200 && first.body?.result) {
      modern = true;
      verifyModern(first, "server/discover");
      const versions = first.body.result.supportedVersions;
      if (!Array.isArray(versions) || !versions.includes(MODERN_PROTOCOL_VERSION)) problems.push("server/discover: revision is not advertised");
    } else if (first.status !== 400) problems.push("modern client: expected 400 for legacy fallback");
    else if (first.body?.error?.code === MODERN_UNSUPPORTED_VERSION_CODE) problems.push("modern client: incompatible protocol versions");
  }

  let after: Record<string, string> = auth;
  if (!modern) {
    const init = await readAnswer(await rpc("initialize", { protocolVersion: profile.protocolVersion, capabilities: {}, clientInfo: { name: profile.id, version: "1" } }, auth));
    if (init.status !== 200 || !init.body?.result) {
      problems.push(`initialize: ${init.status} ${init.body?.error?.message ?? ""}`.trim());
      return problems;
    }
    if (profile.origin && init.headers.get("access-control-allow-origin") !== profile.origin && init.headers.get("access-control-allow-origin") !== "*") problems.push("initialize: a browser cannot read the answer");
    const version = init.body.result.protocolVersion;
    // A server that speaks the version asked for answers with it; any other answer is one this client does not speak and it disconnects.
    if (version !== profile.protocolVersion) problems.push(`initialize: asked for ${profile.protocolVersion}, answered ${String(version)}; speak ${MCP_PROTOCOL_VERSIONS.join(", ")}`);
    const session = init.headers.get("mcp-session-id");
    after = { ...auth, "mcp-protocol-version": typeof version === "string" ? version : profile.protocolVersion, ...(session ? { "mcp-session-id": session } : {}) };

    const note = await post({ jsonrpc: "2.0", method: "notifications/initialized" }, after);
    if (note.status < 200 || note.status > 299) problems.push(`notifications/initialized: expected 202, got ${note.status}`);
  }
  const send = (method: string, params: Record<string, unknown>) =>
    modern ? stateless(method, params) : rpc(method, params, after).then(readAnswer);
  const list = await send("tools/list", {});
  if (modern) verifyModern(list, "tools/list");
  const tools = (list.body?.result?.tools ?? null) as { name?: unknown; inputSchema?: { type?: unknown; required?: unknown }; annotations?: { readOnlyHint?: unknown } }[] | null;
  if (list.status !== 200 || !Array.isArray(tools)) {
    problems.push(`tools/list: ${list.status} ${list.body?.error?.message ?? ""}`.trim());
    return problems;
  }
  for (const t of tools) {
    if (typeof t.name !== "string" || !CLIENT_TOOL_NAME.test(t.name)) problems.push(`tools/list: ${String(t.name)} is not a name this client accepts (${CLIENT_TOOL_NAME.source})`);
    if (t.inputSchema?.type !== "object") problems.push(`tools/list: ${String(t.name)} has no object input schema`);
  }
  const call =
    endpoint.call ??
    (() => {
      const read = tools.find((t) => t.annotations?.readOnlyHint === true && !(Array.isArray(t.inputSchema?.required) && t.inputSchema.required.length));
      return read && typeof read.name === "string" ? { name: read.name, arguments: {} } : undefined;
    })();
  if (!call) {
    problems.push("tools/call: no read-only tool without required arguments to call; name one in mcpEndpoint.call");
    return problems;
  }
  const result = await send("tools/call", { name: call.name, arguments: call.arguments ?? {} });
  if (modern) verifyModern(result, "tools/call");
  const content = result.body?.result?.content;
  if (result.status !== 200 || !Array.isArray(content)) problems.push(`tools/call ${call.name}: ${result.status} ${result.body?.error?.message ?? "no content"}`.trim());
  else if (result.body?.result?.isError === true) problems.push(`tools/call ${call.name}: answered isError`);
  return problems;
}

// ---- the rules -------------------------------------------------------------

interface ListedTool {
  name?: unknown;
  inputSchema?: Record<string, unknown>;
  annotations?: { readOnlyHint?: unknown; destructiveHint?: unknown };
}

async function listedTools(app: AppUnderTest): Promise<ListedTool[] | string> {
  const raw = await app.mcpTools!();
  const tools = Array.isArray(raw) ? raw : (raw as { tools?: unknown } | null)?.tools;
  return Array.isArray(tools) ? (tools as ListedTool[]) : "mcpTools must resolve to a tools/list result ({ tools: [...] }) or its tools array";
}

const noMcp = (m: AppManifest) => (m.mcp ? null : "the manifest declares no mcp");
/** JSON Schema keywords at the top of an input schema that tool-calling APIs refuse: the top must be one plain object. */
const TOP_LEVEL_REFUSED = ["oneOf", "anyOf", "allOf", "not", "enum"] as const;

const profileRule = (id: ClientProfileId): Check => ({
  id: `clients.${id}`,
  needs: ["mcpEndpoint"],
  async run(app) {
    const problems = await checkMcpClient(CLIENT_PROFILES[id], app.mcpEndpoint!);
    return problems.length ? problems.join("; ") : null;
  },
});

export const CLIENT_CHECKS: Check[] = [
  {
    // The enterprise gateway lists canonical names or reversible dotted aliases (ADR 0083).
    id: "clients.tool-names",
    needs: ["mcpTools"],
    notFor: noMcp,
    async run(app, _iss, appId) {
      const tools = await listedTools(app);
      if (typeof tools === "string") return tools;
      const bad = tools.filter(t => typeof t.name !== "string" || !nativeMcpName(appId, t.name)).map(t => `${appId}_${String(t.name)}`);
      return bad.length ? `federated names Claude and ChatGPT refuse (letters, digits, _ and -, at most 64): ${bad.join(", ")}` : null;
    },
  },
  {
    id: "clients.tool-schemas",
    needs: ["mcpTools"],
    notFor: noMcp,
    async run(app) {
      const tools = await listedTools(app);
      if (typeof tools === "string") return tools;
      const bad: string[] = [];
      for (const t of tools) {
        const s = t.inputSchema;
        if (!s || s.type !== "object") bad.push(`${String(t.name)}: the input schema is not type "object"`);
        else for (const k of TOP_LEVEL_REFUSED) if (k in s) bad.push(`${String(t.name)}: top-level ${k}`);
      }
      return bad.length ? bad.join("; ") : null;
    },
  },
  {
    // A client asks before a tool that may write; it can only tell which ones from the annotations.
    id: "clients.tool-annotations",
    needs: ["mcpTools"],
    notFor: noMcp,
    async run(app) {
      const tools = await listedTools(app);
      if (typeof tools === "string") return tools;
      const bad: string[] = [];
      for (const t of tools) {
        const a = t.annotations;
        if (typeof a?.readOnlyHint !== "boolean") bad.push(`${String(t.name)}: no readOnlyHint`);
        else if (a.readOnlyHint === false && typeof a.destructiveHint !== "boolean") bad.push(`${String(t.name)}: writes, but says nothing in destructiveHint`);
      }
      return bad.length ? bad.join("; ") : null;
    },
  },
  ...(Object.keys(CLIENT_PROFILES) as ClientProfileId[]).map(profileRule),
];
