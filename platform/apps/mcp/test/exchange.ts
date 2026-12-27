import { SignJWT, type JWTPayload } from "jose";
import { ACCESS_TOKEN_TYPE, EXCHANGED_TOKEN_TTL_SECONDS, MCP_CALL_TTL_SECONDS, McpPermit } from "@admetos/contracts";
import { appAudience } from "@admetos/sdk/auth";
import type { CatalogApp } from "../src/gateway.js";

/** In-process Accounts fixture. Mirror the issuer's claim reduction and
 * absolute expiry. Integration tests also exercise the real token endpoint. */
export async function productExchange(form: URLSearchParams, subject: JWTPayload, app: CatalogApp, key: Parameters<SignJWT["sign"]>[0]) {
  const permit = form.has("admetos_mcp") ? McpPermit.parse(JSON.parse(form.get("admetos_mcp")!)) : undefined;
  const tools = app.tools?.filter(t => !permit || permit.purpose === "list" || t.name === permit.tool) ?? [];
  const need = tools.length && tools.every(t => t.access) ? new Set<string>(tools.flatMap(t => t.access!.scopes)) : undefined;
  const scope = app.scopes.filter(s => !need || need.has(s)).join(" ");
  const iat = Math.floor(Date.now() / 1000);
  const exp = Math.min(subject.exp!, iat + (permit && permit.purpose !== "list" ? MCP_CALL_TTL_SECONDS : EXCHANGED_TOKEN_TTL_SECONDS));
  const token = await new SignJWT({
    iss: subject.iss, sub: subject.sub, aud: appAudience(app.id), iat, exp, jti: crypto.randomUUID(),
    client_id: subject.client_id, org: subject.org, ...(subject.agent ? { agent: subject.agent, app: subject.app } : {}),
    ...(permit ? { admetos_mcp: permit } : {}), scope,
  }).setProtectedHeader({ alg: "ES256", kid: "k1", typ: "at+jwt" }).sign(key);
  return Response.json({ access_token: token, issued_token_type: ACCESS_TOKEN_TYPE, token_type: "Bearer", expires_in: exp - iat, scope });
}
