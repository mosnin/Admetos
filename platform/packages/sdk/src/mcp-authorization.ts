import { APP_ROLE, EXCHANGED_TOKEN_TTL_SECONDS, McpListSelection, MCP_COMMAND_STATUS, MCP_STATELESS_VERSION, McpStatusParams, mcpStatusDigest, MCP_CALL_TTL_SECONDS, Slug, type AccessTokenClaims, type AgentTokenClaims, McpPermit, RECEIPT_ID_HEADER, mcpCallDigest, mcpDigest } from "@admetos/contracts";
import { IDEMPOTENCY_META, MCP_IDEMPOTENCY_KEY, MCP_DEFINITION_META, MCP_ACCESS_KEY_CLIENT, ReceiptId, canonicalJson, mcpFixedReadProof, matchesMcpInputGuard } from "@admetos/contracts";
import { rememberPermit } from "./mcp-context.js";
import { AGENT_AUTHORITY_APP, agentSubject } from "@admetos/contracts";
import { MAX_REQUEST_BYTES, parseJson, readJson, record, statelessParams, utf8Chunks } from "./mcp-wire.js";

/** The private gateway serializes these calls once using JSON.stringify.
 * Reject ambiguous representations (duplicate fields, rounded numeric
 * spellings) before any product-specific parser can act on the body. */
async function exactCall(request: Pick<Request, "headers" | "body" | "signal">, limit: number) {
  let text = "";
  for await (const part of utf8Chunks(request, limit, request.signal)) text += part;
  const value = parseJson(text);
  return JSON.stringify(value) === text ? value : undefined;
}

/**
 * Check ONLY after signature, token type, issuer and audience verification.
 * No ambient request means no acceptance of a purpose-bound JWT (e.g. REST).
 * Application code must authorize the workspace, subject and resource too.
 */
export async function checkMcpPermit(claim: unknown, request?: Request): Promise<McpPermit | undefined> {
  if (claim === undefined) return undefined; // ordinary access token
  const denied = () => new Error("MCP token does not cover this request");
  const permit = McpPermit.safeParse(claim);
  if (!permit.success || !request || request.method !== "POST" || request.bodyUsed) throw denied();
  const cap = permit.data;
  if (await mcpDigest(new URL(request.url).href) !== cap.destination) throw denied();
  const body = cap.purpose === "call" && (cap.fixedInput || cap.definition)
    ? await exactCall(request.clone(), cap.fixedInput ? 16 * 1024 : MAX_REQUEST_BYTES)
    : await readJson(request.clone(), MAX_REQUEST_BYTES, request.signal);
  if (!record(body) || body.jsonrpc !== "2.0") throw denied();
  const meta = record(body.params) && record(body.params._meta) ? body.params._meta : undefined;
  if (meta?.[MCP_DEFINITION_META] !== (cap.purpose === "call" ? cap.definition : undefined)) throw denied();
  if (cap.purpose === "call" && (cap.singleUse || cap.definition) &&
      (body.method !== "tools/call" || request.headers.get("mcp-protocol-version") !== MCP_STATELESS_VERSION ||
        request.headers.get("mcp-method") !== body.method || request.headers.get("mcp-name") !== cap.tool ||
        !Number.isSafeInteger(body.id) || (body.id as number) < 1 ||
        !ReceiptId.safeParse(request.headers.get(RECEIPT_ID_HEADER)).success ||
        !record(body.params) || !record(body.params.arguments))) throw denied();
  if (cap.purpose === "call" && cap.definition) {
    const params = body.params;
    const key = meta?.[IDEMPOTENCY_META];
    if (typeof key !== "string" || !MCP_IDEMPOTENCY_KEY.test(key) || !record(params) || !record(params.arguments) ||
        (params.arguments.idempotencyKey !== undefined && params.arguments.idempotencyKey !== key) ||
        Object.keys(body).some(k => !["jsonrpc", "id", "method", "params"].includes(k))) throw denied();
    const expected = statelessParams({ name: cap.tool, arguments: params.arguments,
      _meta: { [IDEMPOTENCY_META]: key, [MCP_DEFINITION_META]: cap.definition } });
    if (canonicalJson(params) !== canonicalJson(expected) ||
        (cap.inputs && !await matchesMcpInputGuard(cap.inputs, cap.request, params.arguments)) ||
        await mcpCallDigest(params, request.headers.get(RECEIPT_ID_HEADER)) !== cap.request) throw denied();
    return cap;
  }
  if (cap.purpose === "call" && cap.fixedInput) {
    const params = body.params;
    const receipt = request.headers.get(RECEIPT_ID_HEADER);
    if (body.method !== "tools/call" || request.headers.get("mcp-protocol-version") !== MCP_STATELESS_VERSION ||
        request.headers.get("mcp-method") !== body.method || request.headers.get("mcp-name") !== cap.tool ||
        !Number.isSafeInteger(body.id) || (body.id as number) < 1 ||
        !ReceiptId.safeParse(receipt).success || !record(params) || !record(params.arguments) || params.name !== cap.tool ||
        Object.keys(body).some(k => !["jsonrpc", "method", "id", "params"].includes(k))) throw denied();
    // Only a stateless request with gateway-owned protocol metadata is
    // eligible. Check the receipt-specific call AND the original approval.
    const expected = statelessParams({ name: cap.tool, arguments: params.arguments });
    const proof = await mcpFixedReadProof(cap.fixedInput.nonce, cap.fixedInput.app, cap.tool, params.arguments);
    if (!proof || proof.digest !== cap.fixedInput.digest || canonicalJson(expected) !== canonicalJson(params) ||
        await mcpCallDigest(params, receipt) !== cap.request) throw denied();
    return cap;
  }
  if (cap.purpose === "status") {
    const params = McpStatusParams.safeParse(body.params);
    if (body.method !== MCP_COMMAND_STATUS || request.headers.get("mcp-protocol-version") !== MCP_STATELESS_VERSION ||
        request.headers.has(RECEIPT_ID_HEADER) || !params.success || params.data.name !== cap.tool ||
        await mcpStatusDigest(body.params) !== cap.request) throw denied();
    return cap;
  }
  switch (body.method) {
    case "initialize":
    case "notifications/initialized":
    case "ping":
    case "server/discover":
      return cap;
    case "tools/list":
      if (cap.purpose === "list") return cap;
      break;
    case "tools/call":
      if (cap.purpose === "call" && record(body.params) && body.params.name === cap.tool &&
        await mcpCallDigest(body.params, request.headers.get(RECEIPT_ID_HEADER)) === cap.request) return cap;
      break;
  }
  throw denied();
}
/** Called only with the claims from the signature-checked JWT. A narrower
 * lifetime applies to this credential class, including on old handlers. */
export async function authorizeMcpRequest(
  raw: unknown, request: Request | undefined, claims: AccessTokenClaims | AgentTokenClaims, list?: unknown,
  agentInput?: unknown, oauthTicket?: unknown,
) {
  const permit = await checkMcpPermit(raw, request);
  const now = Math.floor(Date.now() / 1000);
  const prefix = "urn:admetos:app:";
  const app = typeof claims.aud === "string" && claims.aud.startsWith(prefix) ? claims.aud.slice(prefix.length) : "";
  if (oauthTicket !== undefined) {
    if (oauthTicket !== true || agentInput !== undefined || "agent" in claims || claims.app !== undefined ||
        claims.client_id === MCP_ACCESS_KEY_CLIENT || claims.org.role === "agent" || claims.sub.startsWith("agent:") ||
        permit?.purpose !== "call" || permit.effect !== "read" || !permit.singleUse ||
        permit.fixedInput?.app !== app) throw Error("Invalid OAuth read approval");
  } else if (agentInput !== undefined) {
    // A separate signed marker is mandatory. Only an exact input on a
    // Govern agent read may use this path. The once marker and the
    // product's durable redemption requirement must agree in both directions.
    if (permit?.purpose !== "call" || permit.effect !== "read" ||
        agentInput !== (permit.singleUse ? "once" : true) || permit.fixedInput?.app !== app ||
        !("agent" in claims) || claims.org.role !== "agent" ||
        claims.sub !== agentSubject(claims.agent.id) || claims.app !== AGENT_AUTHORITY_APP ||
        claims.client_id === MCP_ACCESS_KEY_CLIENT) throw Error("Invalid agent read approval");
  } else if (permit?.purpose === "call" && (permit.fixedInput || permit.singleUse) &&
      ((permit.fixedInput && permit.fixedInput.app !== app) || claims.client_id !== MCP_ACCESS_KEY_CLIENT || "agent" in claims ||
        claims.org.role === "agent" || claims.sub.startsWith("agent:"))) {
    throw new Error("Invalid MCP read approval");
  }
  if (!request || !permit || !Slug.safeParse(app).success || claims.act || claims.org.role === APP_ROLE ||
      claims.exp <= now || claims.iat > now + 5 || claims.exp <= claims.iat ||
      claims.exp - claims.iat > (permit.purpose === "list" ? EXCHANGED_TOKEN_TTL_SECONDS : MCP_CALL_TTL_SECONDS)) {
    throw new Error("Invalid MCP delegation");
  }
  const selection = list === undefined ? undefined : McpListSelection.parse(list);
  if (selection && permit.purpose !== "list") throw Error("Unexpected product list selection");
  let ticket: string | undefined;
  if (permit.purpose === "call" && permit.singleUse) {
    if (!/^[A-Za-z0-9]{32}$/.test(claims.jti) || !claims.iss) throw Error("Invalid MCP ticket identity");
    ticket = await mcpDigest(["admetos.mcp-read-ticket/v1", claims.iss, app, claims.jti]);
  }
  rememberPermit(request, {
    permit, selection, app, org: claims.org.id, role: claims.org.role, expires: claims.exp, ticket,
    actor: "agent" in claims ? { kind: "agent", id: claims.agent.id } : { kind: "person", id: claims.sub },
    scopes: claims.scope.split(/\s+/).filter(Boolean),
  });
}
