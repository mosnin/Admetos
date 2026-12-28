import { expect } from "vitest";
import { createLocalJWKSet, decodeJwt, type JSONWebKeySet } from "jose";
import { z } from "zod";
import {
  MCP_ACCESS_KEY_GRANT, MCP_ORIGIN, MCP_REVIEWED_ROUTES, TOKEN_EXCHANGE_GRANT, federatedToolName, formatMcpReadList, mcpListCatalog,
  mcpServiceRoute, type McpDefinitionPolicy, type Scope,
} from "@admetos/contracts";
import { stageMcpProduct } from "@admetos/conformance";
import { createMcpProduct, defineMcpCatalog, defineMcpTool } from "@admetos/sdk/mcp";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { ISSUER, cheapPasswordHasher, manifest, org, register, setup } from "@admetos/accounts/test/helpers.js";
import { installFirstPartyApp } from "@admetos/accounts/src/clients.js";
import { httpAccounts } from "@admetos/mcp/src/accounts.js";
import { createGateway, gatewayTokenVerifier } from "@admetos/mcp/src/gateway.js";
import { memoryOperations } from "@admetos/mcp/src/operations.js";
import { memoryPolicy } from "@admetos/mcp/src/policy.js";
import { productRoutes } from "@admetos/mcp/src/routes.js";

export interface ReadFixture {
  app: string;
  names: string[];
  scope: Scope;
}

// Exercise the real issuer, fixed grant, signed directory, product SDK and
// client. Only names and supported scopes enter this synthetic fleet. No
// product code, routing choices, grants or network access come from inputs.
export async function readFleet(fixtures: ReadFixture[]) {
  const env = await setup({ passwordHasher: cheapPasswordHasher });
  try {
    const client = await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
    const acme = await org(env, "acme");
    const browser = acme.member.browser;
    const jwks = createLocalJWKSet(await (await env.app.request(ISSUER + "/.well-known/jwks.json")).json() as JSONWebKeySet);
    const services: Record<string, { fetch(req: Request): Promise<Response> }> = {};
    const listings: { app: string; names: string[]; selected: string[]; scopes: string[] }[] = [];
    const calls: string[] = [];
    const entries: string[] = [];
    let registry: McpDefinitionPolicy = { format: "admetos.mcp-definitions/v2", products: [] };
    for (const { app, names, scope } of fixtures) {
      const url = `https://${app}.example.com/mcp`;
      const declared = [...names, "held_back"];
      const catalog = defineMcpCatalog(app, url, declared.map(name => defineMcpTool({
        description: "Read the label for an authorized reference",
        input: z.strictObject({ record: z.string().min(1) }),
        output: z.strictObject({ record: z.string(), tool: z.string(), workspace: z.string() }),
        policy: { name, effect: "read", output: "untrusted", access: { principals: ["person"], scopes: [scope] } },
        async execute(ctx, args) {
          const tool = federatedToolName(app, name);
          entries.push(tool);
          return { record: args.record, tool, workspace: ctx.principal.org.id };
        },
      })));
      const product = {
        ...manifest({ id: app, firstParty: true, scopes: catalog.auth.scopes }) as object, mcp: catalog.mcp,
      };
      const proposal = await stageMcpProduct(product, { listing: catalog.tools.map(t => t.wire), registry, transport: "service" });
      if (!proposal.ok) throw Error(proposal.problems.join(", "));
      registry = proposal.candidate;
      await register(env, product);
      await installFirstPartyApp(env.auth, env.config, { org: "acme", appId: app }, { headers: env.operator });
      const service = createMcpProduct({ catalog, issuer: ISSUER, jwks, version: "1",
        async authorize(p) { return p.org.id === acme.id && p.id === acme.member.id && p.kind === "person"; },
      });
      const selector = mcpListCatalog(app, declared);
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
    const rows = fixtures.flatMap(f => f.names.map(name => ({ name: federatedToolName(f.app, name), scopes: [f.scope] })));
    const list = formatMcpReadList({ principal: "person", rows });
    const route = "/mcp-keys/reads";
    const preview = await browser.post(route, { intent: "preview", name: "Fixture", org: "acme", minutes: "15", readList: list });
    expect(preview.status).toBe(200);
    const fields = Object.fromEntries([...(await preview.text()).matchAll(/type="hidden" name="([^"]+)" value="([^"]+)"/g)]
      .map(m => [m[1]!, m[2]!.replaceAll("&amp;", "&")]));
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
    function replica() {
      const gateway = createGateway({
        origin: MCP_ORIGIN, issuer: ISSUER, verify: gatewayTokenVerifier({ issuer: ISSUER, jwks }),
        accounts: httpAccounts({ issuer: ISSUER, clientId: client.clientId, clientSecret: client.clientSecret!,
          fetch: local, requireAccessVersion: true, checkListing: routing.checkListing, batchDiscovery: true }),
        fetch: async () => { throw Error("Unexpected network"); }, resolve: async () => { throw Error("Unexpected DNS"); },
        policy, routes: routing, operations: memoryOperations(), metadataCache: "off", enterprise: true, log: () => {},
      });
      return createGatewayClient({ url: MCP_ORIGIN + "/acme", client: { name: "fleet", version: "1" },
        fetch: async (input, init) => gateway.fetch(new Request(input, init)) });
    }
    const auth = () => ({ token, signal: AbortSignal.timeout(30_000) });
    const first = replica(), second = replica();
    const report = await first.prepareReadList({ ...auth(), list, principal: "person" });
    expect(report.reads.every(t => t.state === "matches")).toBe(true);
    if (!report.complete) throw Error("Unexpected incomplete review");
    expect(report.reads.map(t => t.name)).toEqual(rows.map(r => r.name).sort());
    expect(report.checkedGroups).toEqual(Math.ceil(rows.length / 6));
    const expected = report.plan.groups.map(g => [...new Set(g.reads.map(n => n.split("_")[0]!))].sort());
    expect(directories).toEqual(expected);
    expect(redemptions).toBe(expected.length);
    expect(exchanges).toBe(expected.length);
    expect(listings).toHaveLength(report.plan.productListings);
    let at = 0;
    for (const [i, apps] of expected.entries()) {
      const views = listings.slice(at, at + apps.length);
      at += apps.length;
      expect(views.map(v => v.app).sort()).toEqual(apps);
      for (const app of apps) {
        const names = report.plan.groups[i]!.reads.filter(n => n.startsWith(app + "_")).map(n => n.slice(app.length + 1)).sort();
        expect(views.find(v => v.app === app)).toEqual({
          app, selected: names, names, scopes: [fixtures.find(f => f.app === app)!.scope],
        });
      }
    }
    expect(calls).toEqual([]);
    expect(entries).toEqual([]);
    expect(policy.requests).toHaveLength(0);
    const listingCount = listings.length;
    const receipts = new Set<string>();
    for (const prepared of report.prepared) {
      const reads = prepared.reads.map(({ name }) => ({ name, arguments: { record: "example-" + name } }));
      const batch = await second.readPrepared({ ...auth(), prepared, reads, concurrency: 3 });
      expect(batch.outcomes.map(o => o.state)).toEqual(reads.map(() => "success"));
      for (const item of batch.outcomes) {
        if (item.state !== "success") throw Error("Read failed");
        receipts.add(item.receipt);
        expect(item.result.structuredContent).toEqual({ record: "example-" + item.name, tool: item.name, workspace: acme.id });
      }
    }
    expect(receipts.size).toBe(rows.length);
    expect(redemptions).toBe(expected.length + rows.length);
    expect(directories).toHaveLength(expected.length + rows.length);
    expect(exchanges).toBe(expected.length + 2 * rows.length);
    expect(calls).toHaveLength(rows.length);
    expect(entries.sort()).toEqual(rows.map(r => r.name).sort());
    expect(policy.requests).toHaveLength(rows.length);
    const rechecked = listings.slice(listingCount);
    expect(rechecked).toHaveLength(rows.length);
    expect(rechecked.every(v => v.selected.length === 1 && v.names.length === 1 && v.names[0] === v.selected[0])).toBe(true);
    expect(rechecked.map(v => federatedToolName(v.app, v.names[0]!)).sort()).toEqual(entries);
    const excluded = fixtures.map(f => federatedToolName(f.app, "held_back"));
    for (let i = 0; i < excluded.length; i += 6) {
      const check = await second.prepareReads({ ...auth(), names: excluded.slice(i, i + 6) });
      expect(check.reads.map(r => r.state)).toEqual(excluded.slice(i, i + 6).map(() => "unavailable"));
    }
    const before = { redemptions, exchanges, directory: directories.length };
    const revoked = await browser.post("/mcp-keys/revoke", { key: fields.id! });
    expect(revoked.status).toBe(303);
    const prepared = report.prepared[0]!;
    const denied = await first.readPrepared({ ...auth(), prepared, reads: prepared.reads.map(r => ({
      name: r.name, arguments: { record: "after-revocation" },
    })), concurrency: 1 });
    expect(denied.complete).toBe(false);
    expect(denied.outcomes[0]).toMatchObject({ state: "http_error", status: 401 });
    expect(redemptions).toBe(before.redemptions + 1);
    expect(exchanges).toBe(before.exchanges);
    expect(directories).toHaveLength(before.directory);
    expect(denied.outcomes.slice(1).every(o => o.state === "not_sent")).toBe(true);
    expect(listings).toHaveLength(listingCount + rows.length);
    expect(policy.requests).toHaveLength(rows.length);
    expect(calls).toHaveLength(rows.length);
    expect(entries).toHaveLength(rows.length);
    return { apps: fixtures.length, reads: rows.length, requests: report.checkedGroups, listings: listingCount,
      rechecked: rechecked.length, receipts: receipts.size, excluded: excluded.length, revoked: true };
  } finally { env.sqlite.close(); }
}
