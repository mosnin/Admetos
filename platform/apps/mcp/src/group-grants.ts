import { decodeJwt, type JWTPayload } from "jose";
import {
  ACCESS_TOKEN_TYPE, MCP_ACCESS_VERSION, MCP_CALL_TTL_SECONDS, MCP_GROUP_GRANTS_RESOURCE,
  MCP_GROUP_GRANTS_TYPE, MCP_GROUP_GRANTS_REQUEST_BYTES, MCP_GROUP_GRANTS_RESPONSE_BYTES,
  McpGroupGrantsRequest, TOKEN_EXCHANGE_GRANT, canonicalJson, AgentTokenClaims,
  currentMcpProduct, isMcpRead, mcpDigest, type McpExchangePermit,
} from "@admetos/contracts";
import { TokenRequestError } from "@admetos/sdk/auth";
import { decodeMcpGroupGrants, readJson, record } from "@admetos/sdk/mcp-wire";
import type { Accounts, CatalogApp, ProductToken } from "./gateway.js";

const invalid = () => new TokenRequestError("invalid_response", "Grouped read issuance unavailable");
const resultFields = new Set(["access_token", "token_type", "scope", "expires_at", "expires_in", "issued_token_type"]);

/** Private binding only. Resolve all slots before handing out a single
 * credential. The product independently verifies every signed grant. */
export function privateGroupGrants(opts: {
  issuer: string; send: typeof fetch; basic: () => string;
  service: (id: string) => string | undefined;
  verify: (issued: ProductToken, id: string, permit: McpExchangePermit, caller: JWTPayload, product: CatalogApp) =>
    Promise<{ exp: number; claims: JWTPayload }>;
}): NonNullable<Accounts["exchangeGroup"]> {
  return async (token, signal, workspace, targets, requireAllTickets) => {
    signal.throwIfAborted();
    // The only ordinary fallback is a route ineligible before any I/O.
    if (targets.some(({ app }) => opts.service(app.id) !== app.mcp)) return;
    const request = McpGroupGrantsRequest.parse({
      v: 1, accessVersion: MCP_ACCESS_VERSION, nonce: crypto.randomUUID(),
      org: { id: workspace.id, slug: workspace.slug },
      ...(requireAllTickets && { requireAllTickets }),
      calls: targets.map(({ app, permit }) => ({ app: app.id, permit })),
    });
    if (targets.some(({ app }, i) => !currentMcpProduct(app) ||
        !isMcpRead(app.tools?.find(t => t.name === request.calls[i]!.permit.tool)))) throw invalid();
    const raw = canonicalJson(request);
    if (new TextEncoder().encode(raw).length > MCP_GROUP_GRANTS_REQUEST_BYTES) throw invalid();
    const [digest, response] = await Promise.all([mcpDigest(request), opts.send(`${opts.issuer}/oauth2/token`, {
      method: "POST", signal, redirect: "manual", headers: {
        "content-type": "application/x-www-form-urlencoded", accept: "application/json",
        authorization: opts.basic(), "cache-control": "no-store",
      },
      body: new URLSearchParams({
        grant_type: TOKEN_EXCHANGE_GRANT, subject_token: token, subject_token_type: ACCESS_TOKEN_TYPE,
        resource: MCP_GROUP_GRANTS_RESOURCE, requested_token_type: MCP_GROUP_GRANTS_TYPE, admetos_mcp: raw,
      }).toString(),
    })]);
    try {
      const body = await readJson(response, response.ok ? MCP_GROUP_GRANTS_RESPONSE_BYTES : 16384, signal);
      if (response.status !== 200 || !record(body) || body.issued_token_type !== MCP_GROUP_GRANTS_TYPE ||
          body.token_type !== "N_A" || Object.keys(body).some(k => !resultFields.has(k)) ||
          typeof body.expires_at !== "number" || !Number.isSafeInteger(body.expires_at) ||
          (body.scope !== undefined && body.scope !== "") || typeof body.access_token !== "string" ||
          typeof body.expires_in !== "number" || !Number.isSafeInteger(body.expires_in) ||
          body.expires_in < 1 || body.expires_in > MCP_CALL_TTL_SECONDS) throw invalid();
      const envelope = decodeMcpGroupGrants(body.access_token);
      if (envelope.request !== digest || envelope.requireAllTickets !== requireAllTickets ||
          envelope.org.id !== request.org.id || envelope.org.slug !== request.org.slug ||
          envelope.entries.length !== request.calls.length) throw invalid();
      const caller = decodeJwt(token);
      const lifetime = body.expires_in;
      const expiry = body.expires_at;
      const ids = new Set<string>();
      const entries = await Promise.all(envelope.entries.map(async (entry, i) => {
        if (!entry) return null;
        const product = targets[i]!.app;
        const { app, permit } = request.calls[i]!;
        const issued = { ...entry, expires_in: lifetime };
        const { exp, claims } = await opts.verify(issued, app, permit, caller, product);
        if (exp !== expiry || !claims.jti || !/^[A-Za-z0-9]{32}$/.test(claims.jti) || ids.has(claims.jti) ||
            "key" in claims || "act" in claims || "sid" in claims || "cnf" in claims ||
            "admetos_metered_read" in claims || "mcpGrant" in claims) throw invalid();
        if (caller.agent) {
          if (claims.app !== caller.app || !AgentTokenClaims.safeParse(claims).success) throw invalid();
        } else if ("app" in claims || "agent" in claims) throw invalid();
        ids.add(claims.jti);
        return issued;
      }));
      signal.throwIfAborted();
      const now = Math.floor(Date.now() / 1000);
      if (!caller.exp || expiry > caller.exp || expiry <= now || expiry - lifetime > now + 5) throw invalid();
      return entries;
    } catch { throw invalid(); }
  };
}
