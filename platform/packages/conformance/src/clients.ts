import { CLIENT_TOOL_NAME, MCP_PROTOCOL_VERSIONS, type AppManifest } from "@admetos/contracts";
import { mcp20260728 } from "@admetos/sdk/mcp";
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

/** The per-request revision of MCP supported by this client profile. */
export const MODERN_PROTOCOL_VERSION = "2026-07-28";
/** A peer sending this understands the newer negotiation. A blind handshake fallback is inappropriate. */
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
  body?: { jsonrpc?: string; id?: unknown; result?: Record<string, unknown>; error?: { code?: number; message?: string } };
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
 * browser preflight, discovery or handshake, tools/list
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

  // Construct these requests independently of the SDK server under test.
  const modernRpc = (method: "server/discover" | "tools/list" | "tools/call", params: Record<string, unknown>, headers: Record<string, string>) =>
    rpc(method, { ...params, _meta: {
      "io.modelcontextprotocol/protocolVersion": MODERN_PROTOCOL_VERSION,
      "io.modelcontextprotocol/clientInfo": { name: profile.id, version: "1" },
      "io.modelcontextprotocol/clientCapabilities": {},
    } }, {
      ...headers, "mcp-protocol-version": MODERN_PROTOCOL_VERSION, "mcp-method": method,
      ...(method === "tools/call" ? { "mcp-name": String(params.name) } : {}),
    });

  // 1. Discovery: the challenge names the protected resource metadata, which names the authorization server.
  if (profile.auth === "oauth") {
    const challenge = profile.modern ? await modernRpc("server/discover", {}, {}) : await rpc("initialize", { protocolVersion: profile.protocolVersion, capabilities: {}, clientInfo: { name: profile.id, version: "1" } }, {});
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
    const required = ["authorization", "content-type", "mcp-protocol-version"];
    if (profile.modern) required.push("mcp-method", "mcp-name");
    const pre = await endpoint.fetch(
      new Request(endpoint.url, { method: "OPTIONS", headers: { origin: profile.origin, "access-control-request-method": "POST", "access-control-request-headers": required.join(", ") } }),
    );
    if (pre.status < 200 || pre.status > 299) problems.push(`preflight: expected 2xx, got ${pre.status}`);
    cors(pre, "preflight");
    const headers = listed(pre.headers.get("access-control-allow-headers"));
    for (const h of required) if (!headers.includes(h) && !headers.includes("*")) problems.push(`preflight: does not allow the ${h} header`);
    if (!listed(pre.headers.get("access-control-allow-methods")).includes("post")) problems.push("preflight: does not allow POST");
  }

  const token = await endpoint.token(profile);
  // A client that sends what was pasted as the whole header (Grok's `authorization`) is given `Bearer <key>` by the person.
  const auth = { authorization: profile.pastedHeader === "authorization" ? token : `Bearer ${token}` };

  // 3. Retry discovery only. Never call a tool over a guessed revision.
  const object = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
  function complete(method: string, response: RpcAnswer) {
    const b = response.body, r = b?.result;
    if (response.status !== 200 || b?.jsonrpc !== "2.0" || b.id !== id || "error" in b ||
        !object(r) || r.resultType !== "complete") {
      problems.push(`${method}: expected a complete result for request ${id}, got status ${response.status}`);
      return false;
    }
    if (method !== "tools/call" && (!Number.isSafeInteger(r.ttlMs) || (r.ttlMs as number) < 0 ||
        (r.cacheScope !== "private" && r.cacheScope !== "public"))) {
      problems.push(`${method}: missing or invalid cache hints`);
      return false;
    }
    return true;
  }
  let modern = false;
  if (profile.modern) {
    const discovery = await modernRpc("server/discover", {}, auth);
    cors(discovery, "server/discover");
    const first = await readAnswer(discovery);
    if (first.status === 400) {
      const code = first.body?.error?.code;
      if (code === MODERN_UNSUPPORTED_VERSION_CODE || code === -32020 || code === -32021) {
        problems.push(`server/discover: per-request error ${code} prevents handshake fallback`);
      }
    } else if (complete("server/discover", first)) {
      const { supportedVersions, capabilities } = first.body!.result!;
      if (!Array.isArray(supportedVersions) || !supportedVersions.includes(MODERN_PROTOCOL_VERSION) ||
          !supportedVersions.every(v => typeof v === "string") || !object(capabilities) || !object(capabilities.tools)) {
        problems.push("server/discover: the requested version and tools must be advertised");
      } else modern = true;
    }
    if (problems.length) return problems;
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
    if (version !== profile.protocolVersion) problems.push(`initialize: asked for ${profile.protocolVersion}, answered ${String(version)}; speak ${MCP_PROTOCOL_VERSIONS.join(", ")}`);
    const session = init.headers.get("mcp-session-id");
    after = { ...auth, "mcp-protocol-version": typeof version === "string" ? version : profile.protocolVersion, ...(session ? { "mcp-session-id": session } : {}) };
    const note = await post({ jsonrpc: "2.0", method: "notifications/initialized" }, after);
    if (note.status < 200 || note.status > 299) problems.push(`notifications/initialized: expected 202, got ${note.status}`);
    if (profile.modern && problems.length) return problems;
  }

  // 4. One list and one explicitly selected or read-only call on that protocol.
  const send = modern ? modernRpc : rpc;
  const page = await send("tools/list", {}, after);
  if (modern) cors(page, "tools/list");
  const list = await readAnswer(page);
  if (modern && !complete("tools/list", list)) return problems;
  const tools = (list.body?.result?.tools ?? null) as { name?: unknown; inputSchema?: { type?: unknown; required?: unknown }; annotations?: { readOnlyHint?: unknown } }[] | null;
  if (list.status !== 200 || !Array.isArray(tools)) {
    problems.push(`tools/list: ${list.status} ${list.body?.error?.message ?? ""}`.trim());
    return problems;
  }
  if (tools.some(t => !object(t))) {
    problems.push("tools/list: invalid descriptor");
    return problems;
  }
  for (const t of tools) {
    if (typeof t.name !== "string" || !CLIENT_TOOL_NAME.test(t.name)) problems.push(`tools/list: ${String(t.name)} is not a name this client accepts (${CLIENT_TOOL_NAME.source})`);
    if (t.inputSchema?.type !== "object") problems.push(`tools/list: ${String(t.name)} has no object input schema`);
    if (modern && !mcp20260728.supports(t.inputSchema)) problems.push("tools/list: mirrored parameter headers are outside the tools profile");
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
  if (modern && (problems.length || !CLIENT_TOOL_NAME.test(call.name) || !tools.some(t => t.name === call.name))) {
    problems.push("tools/call: need an explicitly listed, portable tool");
    return problems;
  }
  const reply = await send("tools/call", { name: call.name, arguments: call.arguments ?? {} }, after);
  if (modern) cors(reply, "tools/call");
  const result = await readAnswer(reply);
  if (modern && !complete("tools/call", result)) return problems;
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
    // The gateway lists a product's tool as `<app>_<tool>`; one whose federated name a client refuses is left off the list (ADR 0058).
    id: "clients.tool-names",
    needs: ["mcpTools"],
    notFor: noMcp,
    async run(app, _iss, appId) {
      const tools = await listedTools(app);
      if (typeof tools === "string") return tools;
      const bad = tools.map((t) => `${appId}_${String(t.name)}`).filter((n) => !CLIENT_TOOL_NAME.test(n));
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
