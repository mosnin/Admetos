import { expect } from "vitest";
import { createLocalJWKSet, decodeJwt, type JSONWebKeySet } from "jose";
import {
  MCP_ACCESS_KEY_CLIENT, MCP_ACCESS_KEY_GRANT, MCP_ORIGIN, MCP_REVIEWED_ROUTES, TOKEN_EXCHANGE_GRANT, isMcpPilotRead, formatMcpReadList, mcpListCatalog,
  mcpServiceRoute, type McpDefinitionPolicy, type Scope,
} from "@admetos/contracts";
import { stageMcpProduct } from "@admetos/conformance";
import type { McpCatalog } from "@admetos/sdk/mcp";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { ISSUER, cheapPasswordHasher, manifest, org, register, setup } from "@admetos/accounts/test/helpers.js";
import { installFirstPartyApp } from "@admetos/accounts/src/clients.js";
import { httpAccounts } from "@admetos/mcp/src/accounts.js";
import { createGateway, gatewayTokenVerifier } from "@admetos/mcp/src/gateway.js";
import { memoryOperations } from "@admetos/mcp/src/operations.js";
import { memoryPolicy } from "@admetos/mcp/src/policy.js";
import { productRoutes } from "@admetos/mcp/src/routes.js";

// Disposable first-party service bindings for verification only. Every
// issuer request goes to the local Accounts handler. No remote fallback.
export async function createReadNetwork() {
  const env = await setup({ passwordHasher: cheapPasswordHasher });
  try {
    const client = await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
    const acme = await org(env, "acme");
    const browser = acme.member.browser;
    const publicKeys = await (await env.app.request(ISSUER + "/.well-known/jwks.json")).json() as JSONWebKeySet;
    const jwks = createLocalJWKSet(publicKeys);
    const services: Record<string, { fetch(req: Request): Promise<Response> }> = {};
    const listings: { app: string; names: string[]; selected: string[]; scopes: string[] }[] = [];
    const calls: string[] = [];
    let registry: McpDefinitionPolicy = { format: "admetos.mcp-definitions/v2", products: [] };
    const version = env.sqlite.prepare(
      'select version from "membershipVersion" where "organizationId" = ? and "userId" = ?',
    ).get(acme.id, acme.member.id) as { version: number } | undefined;
    const identity = Object.freeze({
      issuer: ISSUER, orgId: acme.id, kind: "person" as const, subject: acme.member.id,
      clientId: MCP_ACCESS_KEY_CLIENT, membershipVersion: version?.version ?? null, jwks,
    });
    let issued = false;
    async function add(catalog: Omit<McpCatalog, "tools"> & { tools: readonly Pick<McpCatalog["tools"][number], "wire">[] },
      service: { fetch(req: Request): Promise<Response> }) {
      const { appId: app, mcp: { url, tools } } = catalog;
      if (issued || !tools.every(isMcpPilotRead) || services[mcpServiceRoute(app, url).binding]) {
        throw Error("Use separate local read products before issuing a key");
      }
      const product = {
        ...manifest({ id: app, firstParty: true, scopes: catalog.auth.scopes }) as object, mcp: catalog.mcp,
      };
      const proposal = await stageMcpProduct(product, { listing: catalog.tools.map(t => t.wire), registry, transport: "service" });
      if (!proposal.ok) throw Error(proposal.problems.join(", "));
      registry = proposal.candidate;
      await register(env, product);
      await installFirstPartyApp(env.auth, env.config, { org: "acme", appId: app }, { headers: env.operator });
      const selector = mcpListCatalog(app, tools);
      services[mcpServiceRoute(app, url).binding] = { async fetch(req) {
        const response = await service.fetch(req);
        if (req.headers.get("mcp-method") === "tools/list") {
          const jwt = decodeJwt(req.headers.get("authorization")!.slice(7));
          const signed = await selector.open(jwt.admetos_mcp_selection);
          const data = await response.clone().json() as { result: { tools: { name: string }[] } };
          listings.push({ app, names: data.result.tools.map(t => t.name).sort(),
            selected: [...signed].sort(), scopes: String(jwt.scope).split(" ").sort() });
        } else calls.push(app);
        return response;
      } };
    }

    const route = "/mcp-keys/reads";
    const propose = (list: string, fields?: { readInputs?: string; readGrantLimit?: string }) =>
      browser.post(route, { intent: "preview", name: "Fixture", org: "acme", minutes: "15", readList: list, ...fields });
    async function issue(rows: Array<{ name: string; scopes: Scope[] }>, grant?: { readInputs?: string; readGrantLimit?: string }) {
      if (issued) throw Error("Already issued");
      issued = true;
      const list = formatMcpReadList({ principal: "person", rows });
      const preview = await propose(list, grant);
      expect(preview.status).toBe(200);
      const fields = Object.fromEntries([...(await preview.text()).matchAll(/type="hidden" name="([^"]+)" value="([^"]+)"/g)]
        .map(m => [m[1]!, m[2]!.replaceAll("&quot;", '"').replaceAll("&amp;", "&")]));
      expect(fields.readList).toEqual(list);
      const issue = await browser.post(route, { ...fields, confirm: "yes", intent: "issue" });
      expect(issue.status).toBe(200);
      const token = /value="(amk_[A-Za-z0-9]+)"/.exec(await issue.text())?.[1];
      if (!token) throw Error("No fixed grant issued");

      const policy = memoryPolicy();
      const routing = productRoutes(MCP_REVIEWED_ROUTES, services, registry);
      const directories: string[][] = [];
      let redemptions = 0, exchanges = 0;
      const local: typeof fetch = async (input, init) => {
        const url = new URL(String(input));
        if (url.origin !== ISSUER) throw Error("Unexpected issuer");
        if (url.pathname === "/mcp/apps") directories.push(url.searchParams.getAll("app"));
        else if (url.pathname === "/oauth2/token") {
          const grant = new URLSearchParams(String(init?.body)).get("grant_type");
          if (grant === MCP_ACCESS_KEY_GRANT) redemptions++;
          else if (grant === TOKEN_EXCHANGE_GRANT) exchanges++;
          else throw Error("Unexpected grant");
        } else throw Error("Unexpected Accounts endpoint");
        return env.app.request(url.href, init);
      };
      function replica(metadataCache: "off" | "credential" | "token" = "off") {
        const gateway = createGateway({
          origin: MCP_ORIGIN, issuer: ISSUER, verify: gatewayTokenVerifier({ issuer: ISSUER, jwks }),
          accounts: httpAccounts({ issuer: ISSUER, clientId: client.clientId, clientSecret: client.clientSecret!,
            fetch: local, requireAccessVersion: true, checkListing: routing.checkListing, batchDiscovery: true }),
          fetch: async () => { throw Error("Unexpected network"); }, resolve: async () => { throw Error("Unexpected DNS"); },
          policy, routes: routing, operations: memoryOperations(), metadataCache, enterprise: true, log: () => {},
        });
        return createGatewayClient({ url: MCP_ORIGIN + "/acme", client: { name: "fleet", version: "1" },
          fetch: async (input, init) => gateway.fetch(new Request(input, init)) });
      }
      const auth = () => ({ token, signal: AbortSignal.timeout(30_000) });

      return {
        list, auth, policy, directories, replica,
        used: () => (env.sqlite.prepare("select readGrantsUsed as used from mcpAccessKey where id=?")
          .get(fields.id!) as { used: number }).used,
        get redemptions() { return redemptions; },
        get exchanges() { return exchanges; },
        async revoke() {
          const revoked = await browser.post("/mcp-keys/revoke", { key: fields.id! });
          expect(revoked.status).toBe(303);
        },
      };
    }
    return { identity, publicKeys, calls, listings, add, propose, issue, close: () => env.sqlite.close() };
  } catch (error) {
    env.sqlite.close();
    throw error;
  }
}
export type ReadNetworkIdentity = Awaited<ReturnType<typeof createReadNetwork>>["identity"];
