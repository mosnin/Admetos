import { describe, expect, it } from "vitest";
import { SignJWT, decodeJwt, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { MCP_AUDIENCE, MCP_CALL_TTL_SECONDS, MCP_STATELESS_VERSION, MCP_TOOL_SCOPES_META, mcpDefinitionDigest, mcpIssuedPermit, mcpListCatalog, type OrgClaim } from "@admetos/contracts";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { admetosVerifier, appAudience } from "@admetos/sdk/auth";
import { formatMcpCheck, runMcpCheck, runMcpEvals } from "@admetos/mcp-check";
import { createGateway, gatewayTokenVerifier, type Accounts, type CatalogApp, type Graph } from "../src/gateway.js";
import { productRoutes } from "../src/routes.js";
import { memoryPolicy } from "../src/policy.js";

/**
 * The gateway under MCPJam (docs/testing/mcp.md): the real Worker handler in
 * process, with Accounts, the shared graph and one product app faked at its
 * ports. `pnpm --filter @admetos/mcp mcp:check` runs this file alone;
 * `MCP_CHECK_UPDATE=1` rewrites the committed tool surface.
 */

const ISSUER = "https://accounts.admetos.org";
const ORIGIN = "https://mcp.admetos.org";
const ACME: OrgClaim = { id: "org_acme0001", slug: "acme", name: "Acme", role: "owner" };
const GLOBEX: OrgClaim = { id: "org_globex01", slug: "globex", name: "Globex", role: "owner" };
const TASK = "urn:admetos:operate:task:tsk_1";

const keys = await generateKeyPair("ES256");
const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(keys.publicKey)), kid: "k1", alg: "ES256", use: "sig" }] });
const sign = (claims: Record<string, unknown>, aud: string, sub: string, lifetime = 300) =>
  new SignJWT({ jti: crypto.randomUUID(), ...claims })
    .setProtectedHeader({ alg: "ES256", kid: "k1", typ: "at+jwt" })
    .setIssuer(ISSUER)
    .setAudience(aud)
    .setSubject(sub)
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + lifetime)
    .sign(keys.privateKey);
const personToken = (org: OrgClaim) => sign({ client_id: "cl_claude", scope: "openid offline_access org:read context:read context:write", org }, MCP_AUDIENCE, "usr_ada00001");

const OPERATE: CatalogApp = {
  id: "operate", name: "Operate", mcp: "https://operate.test/api/mcp",
  protocolVersion: MCP_STATELESS_VERSION,
  scopes: ["context:read", "context:write"],
  tools: [
    { name: "list_tasks", effect: "read", output: "untrusted", access: { principals: ["person"], scopes: ["context:read"] } },
    { name: "count_tasks", effect: "read", output: "trusted", access: { principals: ["person"], scopes: ["context:read"] } },
    { name: "create_task", effect: "write", output: "untrusted", access: { principals: ["person"], scopes: ["context:write"] } },
  ],
};
const tools = [
  {
    name: "list_tasks", description: "List tasks", annotations: { readOnlyHint: true },
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    _meta: { [MCP_TOOL_SCOPES_META]: ["context:read"] },
  },
  {
    name: "count_tasks", description: "Count tasks", annotations: { readOnlyHint: true },
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    _meta: { [MCP_TOOL_SCOPES_META]: ["context:read"] },
  },
  {
    name: "create_task", description: "Create a task", annotations: { readOnlyHint: false },
    inputSchema: { type: "object", properties: { title: { type: "string" } }, required: ["title"], additionalProperties: false },
    _meta: { [MCP_TOOL_SCOPES_META]: ["context:write"] },
  },
];
const catalog = mcpListCatalog(OPERATE.id, tools.map(t => t.name));
let completedReads = 0;
const verifier = admetosVerifier({ issuer: ISSUER, jwks, audience: OPERATE.id });

/** Exercise the enterprise service route and the SDK's request binding.
 * A check may list or read tasks. No mutation is implemented by this fixture. */
async function operate(req: Request): Promise<Response> {
  const token = req.headers.get("authorization")?.slice(7) ?? "";
  const msg = await req.clone().json() as { id: number; method: string; params?: { name?: string } };
  const claims = await verifier.verifyAccessToken(token, ["context:read"], req).catch(() => null);
  if (claims?.org.id !== ACME.id) return new Response("unauthorized", { status: 401 });
  const ok = (result: object) => Response.json({ jsonrpc: "2.0", id: msg.id, result: { resultType: "complete", ...result } });
  if (msg.method === "tools/list") {
    const names = await catalog.open(decodeJwt(token).admetos_mcp_selection);
    return ok({ tools: tools.filter(t => names.has(t.name)) });
  }
  if (msg.method === "tools/call" && msg.params?.name === "count_tasks") {
    completedReads++;
    return ok({ content: [{ type: "text", text: "1" }] });
  }
  if (msg.method === "tools/call" && msg.params?.name === "list_tasks") {
    completedReads++;
    return ok({ content: [{ type: "text", text: "Ship it" }] });
  }
  return Response.json({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } });
}
const routes = productRoutes(JSON.stringify([{ app: OPERATE.id, url: OPERATE.mcp, binding: "MCP_PRODUCT_OPERATE" }]),
  { MCP_PRODUCT_OPERATE: { fetch: operate } }, { format: "admetos.mcp-definitions/v2", products: [{
    app: OPERATE.id, url: OPERATE.mcp, transport: "service",
    tools: await Promise.all(tools.map(async t => ({ name: t.name, digest: await mcpDefinitionDigest(t) }))),
  }] });

const accounts: Accounts = {
  async catalog() {
    return [OPERATE];
  },
  async catalogSet() { return [OPERATE]; },
  async exchange(_token, appId, _signal, permit) {
    if (!permit || appId !== OPERATE.id) throw Error("Expected a product permit");
    const scope = permit.purpose === "list" && !("onlyReads" in permit) ? OPERATE.scopes.join(" ") : "context:read";
    const selection = permit.purpose === "list" ? await catalog.issue(
      "onlyReads" in permit ? permit.onlyReads : tools.map(t => t.name)) : undefined;
    const access_token = await sign({ client_id: "cl_claude", scope, org: ACME,
      admetos_mcp: mcpIssuedPermit(permit), admetos_mcp_selection: selection },
      appAudience(appId), "usr_ada00001", MCP_CALL_TTL_SECONDS);
    return { access_token, scope };
  },
  async graphToken() {
    return { access_token: "graph-token" };
  },
};

const graph: Graph = {
  async object(_token, urn) {
    return urn === TASK ? { urn, app: "operate", kind: "task", card: { is: "work", title: "Ship it", state: "open" }, time: "2026-12-07T12:00:00.000Z" } : null;
  },
  async links() {
    return { outgoing: [{ rel: "part_of", urn: "urn:admetos:operate:project:prj_1", time: "2026-12-07T12:00:00.000Z" }], incoming: [] };
  },
  async node(_token, urn) {
    return urn === TASK ? { urn, id: urn, urns: [urn], card: { is: "work", title: "Ship it", state: "open" }, recent: [], claims: [] } : null;
  },
  async fitness() {
    return { agents: [], truncated: false };
  },
  async neighbours(_token, urn) {
    const project = "urn:admetos:operate:project:prj_1";
    return { root: urn, nodes: [{ id: urn, urns: [urn], depth: 0 }, { id: project, urns: [project], depth: 1 }], edges: [{ from: urn, rel: "part_of", to: project }], truncated: false };
  },
};

const gateway = createGateway({
  origin: ORIGIN,
  issuer: ISSUER,
  verify: gatewayTokenVerifier({ issuer: ISSUER, jwks }),
  accounts,
  graph,
  enterprise: true, routes,
  fetch: async () => { throw Error("Unexpected public route"); },
  resolve: async () => ["93.184.216.34"],
  policy: memoryPolicy(),
  log: () => undefined,
});
const handler = ((input: RequestInfo | URL, init?: RequestInit) => gateway.fetch(new Request(input, init))) as typeof fetch;

async function groupFixture(url: string, token: string) {
  const api = createGatewayClient({ url, client: { name: "check", version: "1" }, fetch: handler });
  const prepared = await api.prepareReads({
    token, signal: AbortSignal.timeout(8000), names: ["operate_list_tasks", "operate_count_tasks"],
  });
  return { reads: prepared.reads.map(row => {
    if (row.state !== "listed") throw Error("Could not inspect the two Operate reads");
    return { name: row.name, ifReadMatches: row.ifReadMatches };
  }) };
}

describe("the gateway under MCPJam", () => {
  it("passes the MCP check", { timeout: 60_000 }, async () => {
    const start = completedReads;
    const token = await personToken(ACME);
    const report = await runMcpCheck({
      name: "admetos-gateway",
      target: { url: `${ORIGIN}/acme`, fetch: handler, token },
      fixtures: {
        admetos_search: { query: "list tasks" },
        admetos_describe: { name: "operate_list_tasks" },
        admetos_read: { name: "operate_list_tasks" },
        admetos_read_group: await groupFixture(`${ORIGIN}/acme`, token),
        admetos_object: { urn: TASK },
        admetos_related: { urn: TASK },
        admetos_brief: { urn: TASK },
        admetos_fitness: {},
      },
      snapshot: { path: new URL("./mcp-surface.json", import.meta.url).pathname },
      // The gateway's line is the org: scopes are enforced by each app behind it (docs/specs/mcp-gateway.md).
      auth: { forbidden: { token: await personToken(GLOBEX), why: "a member of another org" } },
    });
    expect(report.failures, formatMcpCheck(report)).toEqual([]);
    expect(completedReads - start).toBeGreaterThanOrEqual(3);
  });

  it("passes it at /<slug>/all, every federated tool", { timeout: 60_000 }, async () => {
    const start = completedReads;
    const token = await personToken(ACME);
    const report = await runMcpCheck({
      name: "admetos-gateway-all",
      target: { url: `${ORIGIN}/acme/all`, fetch: handler, token },
      fixtures: {
        admetos_search: { query: "list tasks" },
        admetos_describe: { name: "operate_list_tasks" },
        admetos_read: { name: "operate_list_tasks" },
        admetos_read_group: await groupFixture(`${ORIGIN}/acme`, token),
        admetos_object: { urn: TASK },
        admetos_related: { urn: TASK },
        admetos_brief: { urn: TASK },
        admetos_fitness: {},
      },
      snapshot: { path: new URL("./mcp-surface-all.json", import.meta.url).pathname },
      auth: { forbidden: { token: await personToken(GLOBEX), why: "a member of another org" } },
      // The protocol suite already ran at /acme; the same handler answers here.
      protocol: false,
    });
    expect(report.failures, formatMcpCheck(report)).toEqual([]);
    expect(report.tools.map((t) => t.name)).toContain("operate_list_tasks");
    // Both the read wrapper and the direct tool must reach the product.
    expect(completedReads - start).toBeGreaterThanOrEqual(5);
  });

  // Off unless MCP_EVALS=1 with MCP_EVAL_MODEL and MCP_EVAL_API_KEY: a model, not this file, decides these.
  it("leads a model to the right core tool (MCP_EVALS=1)", { timeout: 600_000 }, async () => {
    const results = await runMcpEvals({
      target: { url: `${ORIGIN}/acme`, fetch: handler, token: await personToken(ACME) },
      cases: [
        { id: "gw_find_tool", prompt: "Which tool would let me create a task in Operate?", expectTool: "admetos_search" },
        { id: "gw_open_record", prompt: `What is ${TASK}?`, expectTool: "admetos_object" },
        { id: "gw_brief_record", prompt: `Before I start on ${TASK}, tell me everything around it: what it belongs to, what happened recently and any open claims.`, expectTool: "admetos_brief" },
      ],
    });
    for (const r of results ?? []) expect(r.accuracy, r.id).toBeGreaterThanOrEqual(0.66);
  });
});
