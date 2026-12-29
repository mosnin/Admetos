import { createLocalJWKSet, type JSONWebKeySet } from "jose";
import {
  ACCESS_TOKEN_TYPE, AGENT_TOKEN_GRANT, MCP_AGENT_READ_AUDIENCE, MCP_STATELESS_VERSION,
  TOKEN_EXCHANGE_GRANT, packMcpAgentReads,
} from "@admetos/contracts";
import { installFirstPartyApp } from "../src/clients.js";
import { gatewayRequest } from "../src/mcp-gateway-binding.js";
import { ISSUER, appAudience, manifest, org, register, setup, tokenRequest } from "./helpers.js";

export const agent = { id: "agt_live_mcp12345", name: "Ledger bot" };
export const list = "admetos.read-list/v1 agent\nnotes_summary context:read\n";
export const resource = MCP_AGENT_READ_AUDIENCE;
const basic = ["openid", "profile", "email", "org:read"];
export const value = "context:read";
export const read = { scopes: [value], principals: ["person", "agent"] };

export async function world(ticketed = false) {
  const env = await setup({ keyRecheck: "compare", publicRecheck: "compare" });
  const govern = await register(env, manifest({ id: "govern", firstParty: true, scopes: [...basic, "agents:read", "agents:act"] }));
  const gateway = await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
  const acme = await org(env, "acme");
  const seed = (appId: string) => installFirstPartyApp(env.auth, env.config, { org: acme.id, appId }, { headers: env.operator });
  await seed("govern");
  async function add(id: string, tools: object[] = [
    { name: "summary", effect: "read", access: read, ...(ticketed && { readTicket: "fixed-single-use" }) },
    { name: "detail", effect: "read", access: read, ...(ticketed && { readTicket: "single-use" }) },
    { name: "personal", effect: "read", access: { ...read, principals: ["person"] } },
    { name: "save", effect: "write", access: { ...read, scopes: ["context:write"] } },
  ]) {
    const agentScopes = [value, "context:write"];
    const app = await register(env, {
      ...manifest({ id, firstParty: true, scopes: [...basic, ...agentScopes], agentScopes }) as object,
      mcp: { url: "https://" + id + ".example.org/mcp", protocolVersion: MCP_STATELESS_VERSION, tools },
    });
    await seed(id);
    return app;
  }
  await add("notes");
  const form = {
    grant_type: AGENT_TOKEN_GRANT, org: acme.slug, agent_id: agent.id,
    agent_name: agent.name, resource, admetos_reads: packMcpAgentReads(list),
  };
  const mint = (extra: Record<string, string> = {}) => tokenRequest(env, govern, new URLSearchParams({ ...form, ...extra }));
  async function privateRequest(req: Request) {
    return gatewayRequest(req, ISSUER, async () => env.app.request(req));
  }
  const catalog = (token: string, suffix = "app=notes&access=1") =>
    privateRequest(new Request(ISSUER + "/mcp/apps?" + suffix, { headers: { authorization: "Admetos-Subject " + token } }));
  const exchange = (token: string, permit?: object, delegated = true) => {
    const req = new Request(ISSUER + "/oauth2/token", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: "Basic " + btoa(gateway.clientId + ":" + gateway.clientSecret),
      },
      body: new URLSearchParams({
        grant_type: TOKEN_EXCHANGE_GRANT, subject_token: token, subject_token_type: ACCESS_TOKEN_TYPE, resource: appAudience("notes"),
        ...(permit && { admetos_mcp: JSON.stringify(permit) }),
      }),
    });
    return delegated ? privateRequest(req) : env.app.request(req);
  };
  const keys = async () => createLocalJWKSet(await (await env.app.request(ISSUER + "/.well-known/jwks.json")).json() as JSONWebKeySet);
  return { env, govern, gateway, acme, add, form, mint, catalog, exchange, keys, privateRequest };
}
