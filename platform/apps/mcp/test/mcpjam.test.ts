import { describe, expect, it } from "vitest";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { MCP_AUDIENCE, type OrgClaim } from "@admetos/contracts";
import { appAudience } from "@admetos/sdk/auth";
import { formatMcpCheck, runMcpCheck, runMcpEvals } from "@admetos/mcp-check";
import { createGateway, gatewayTokenVerifier, type Accounts, type CatalogApp, type Graph } from "../src/gateway.js";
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
const sign = (claims: Record<string, unknown>, aud: string, sub: string) =>
  new SignJWT({ jti: crypto.randomUUID(), ...claims })
    .setProtectedHeader({ alg: "ES256", kid: "k1", typ: "at+jwt" })
    .setIssuer(ISSUER)
    .setAudience(aud)
    .setSubject(sub)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(keys.privateKey);
const personToken = (org: OrgClaim) => sign({ client_id: "cl_claude", scope: "openid offline_access org:read context:read context:write", org }, MCP_AUDIENCE, "usr_ada00001");

const OPERATE: CatalogApp = {
  catalogBinding: "sha256:" + "a".repeat(64), installationBinding: "sha256:" + "b".repeat(64),
  id: "operate",
  name: "Operate",
  mcp: "https://operate.test/api/mcp",
  scopes: ["org:read", "context:read"],
  tools: [
    { name: "list_tasks", effect: "read" },
    { name: "create_task", effect: "write" },
  ],
};

/** Operate's MCP endpoint, as small as the gateway needs it. */
async function operate(req: Request): Promise<Response> {
  if (!/^Bearer \S+$/.test(req.headers.get("authorization") ?? "")) return new Response("unauthorized", { status: 401 });
  const msg = (await req.json()) as { id?: number; method: string; params?: { name?: string } };
  if (msg.id === undefined) return new Response(null, { status: 202 });
  const ok = (result: unknown) => Response.json({ jsonrpc: "2.0", id: msg.id, result });
  if (msg.method === "initialize") return ok({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "operate", version: "1" } });
  if (msg.method === "tools/list")
    return ok({
      tools: [
        { name: "list_tasks", description: "List tasks", inputSchema: { type: "object", properties: {} } },
        { name: "create_task", description: "Create a task", inputSchema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] } },
      ],
    });
  if (msg.method === "tools/call") return ok({ content: [{ type: "text", text: `operate ran ${msg.params?.name}` }] });
  return Response.json({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } });
}

const accounts: Accounts = {
  async catalog() {
    return [OPERATE];
  },
  async exchange(_token, appId) {
    return { access_token: await sign({ client_id: "mcp", scope: OPERATE.scopes.join(" "), org: ACME }, appAudience(appId), "usr_ada00001"), scope: OPERATE.scopes.join(" ") };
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
  fetch: (async (input: RequestInfo | URL, init?: RequestInit) => operate(new Request(input, init))) as typeof fetch,
  resolve: async () => ["93.184.216.34"],
  policy: memoryPolicy(),
  log: () => undefined,
});
const handler = ((input: RequestInfo | URL, init?: RequestInit) => gateway.fetch(new Request(input, init))) as typeof fetch;

describe("the gateway under MCPJam", () => {
  it("passes the MCP check", { timeout: 60_000 }, async () => {
    const report = await runMcpCheck({
      name: "admetos-gateway",
      target: { url: `${ORIGIN}/acme`, fetch: handler, token: await personToken(ACME) },
      fixtures: {
        admetos_search: { query: "list tasks" },
        admetos_describe: { name: "operate_list_tasks" },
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
  });

  it("passes it at /<slug>/all, every federated tool", { timeout: 60_000 }, async () => {
    const report = await runMcpCheck({
      name: "admetos-gateway-all",
      target: { url: `${ORIGIN}/acme/all`, fetch: handler, token: await personToken(ACME) },
      // The gateway passes an app's own annotations through; Operate's read is known from its manifest, so it is named here.
      readTools: (t) => t.annotations?.readOnlyHint === true || OPERATE.tools!.some((d) => d.effect === "read" && `operate_${d.name}` === t.name),
      fixtures: {
        admetos_search: { query: "list tasks" },
        admetos_describe: { name: "operate_list_tasks" },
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
