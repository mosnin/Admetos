import { expect, it } from "vitest";
import {
  MCP_REVIEWED_ROUTES, MCP_STATELESS_VERSION, MCP_TOOL_SCOPES_META, mcpDefinitionDigest, nativeMcpName,
  type McpExchangePermit, type ToolPolicyDeclaration,
} from "@admetos/contracts";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { createGateway, type Caller, type CatalogApp } from "../src/gateway.js";
import { productRoutes } from "../src/routes.js";
import { memoryPolicy } from "../src/policy.js";

const name = "notes_get.note";
const server = "https://mcp.example.org/tools/mcp";
const request = { name, arguments: { id: "private-record" } };
const auth = () => ({ token: "verified-session", signal: AbortSignal.timeout(8000) });
const actor = (): Caller => ({
  kind: "person", sub: "usr_first0001", scope: "context:read",
  org: { id: "org_test0001", slug: "team", name: "Team", role: "member", membershipVersion: 4 },
  connection: { client: "client_reviewed", keyId: "key_first" },
  delegation: [{ kind: "client", id: "client_reviewed" }],
});

async function fixture(options: { issuer?: string; origin?: string; url?: string; dynamic?: boolean; description?: string } = {}) {
  const origin = options.origin ?? server;
  const url = options.url ?? "https://notes.example.org/mcp";
  const declared: ToolPolicyDeclaration = {
    name: "get.note", effect: "read", output: "untrusted",
    access: { principals: ["person"], scopes: ["context:read"] },
  };
  const app: CatalogApp = { id: "notes", name: "Notes", mcp: url, protocolVersion: MCP_STATELESS_VERSION,
    scopes: ["context:read"], tools: [declared] };
  const tool = {
    name: declared.name, description: options.description ?? "Look up one note",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, additionalProperties: false },
    _meta: { [MCP_TOOL_SCOPES_META]: ["context:read"] },
  };
  const live = { caller: actor(), listed: true, permitted: true, discovery: 0, lookups: 0 };
  const permits: McpExchangePermit[] = [], calls: unknown[] = [], logs: unknown[] = [], requests: unknown[] = [];
  const binding = {
    async fetch(req: Request) {
      const { method, id, params } = await req.json() as { method: string; id: number; params: unknown };
      requests.push(params);
      if (method === "tools/list") live.discovery++;
      else if (method === "tools/call") calls.push(params);
      else throw Error("Unexpected product method");
      return Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", ...(method === "tools/list"
        ? { tools: live.listed ? [tool] : [] } : { content: [{ type: "text", text: "fixture" }] }) } });
    },
  };
  const routes = productRoutes(MCP_REVIEWED_ROUTES, { MCP_PRODUCT_NOTES: binding }, {
    format: "admetos.mcp-definitions/v2", products: [
      { app: "notes", url, transport: "service", tools: [{ name: tool.name, digest: await mcpDefinitionDigest(tool, options.dynamic),
        ...(options.dynamic ? { providerInput: true } : {}) }] },
    ],
  });
  const directory = async () => { live.lookups++; return [structuredClone(app)]; };
  const unexpected = async (): Promise<never> => { throw Error("Unexpected network call"); };
  const policy = memoryPolicy({ rule: () => ({ decision: live.permitted ? "allow" : "deny", reasons: [] }) });
  const gateway = createGateway({
    origin, issuer: options.issuer ?? "https://accounts.example.org", routes, policy, metadataCache: "token", enterprise: true,
    log: message => logs.push(message), resolve: unexpected, fetch: unexpected, verify: async () => structuredClone(live.caller),
    accounts: {
      catalog: directory, catalogSet: directory, graphToken: unexpected,
      exchange: async (_, _app, _signal, permit) => {
        if (!permit) throw Error();
        permits.push(permit);
        return { access_token: "fixture-" + permit.purpose, scope: "context:read" };
      },
    },
  });
  const sdk = createGatewayClient({ url: origin + "/team", client: { name: "host", version: "1" },
    fetch: async (url, init) => gateway.fetch(new Request(url, init)) });
  function rpc(args: object, core = "admetos_read") {
    return sdk.request({ ...auth(), id: 1, method: "tools/call", params: { name: core, arguments: args } });
  }
  async function prepare() {
    const result = await sdk.prepareReads({ ...auth(), names: [name] });
    const row = result.reads[0];
    if (!row || row.state !== "listed") throw Error("Missing prepared read");
    return { prepared: result, guard: row.ifReadMatches };
  }
  return { live, declared, tool, permits, calls, logs, requests, policy, sdk, prepare, rpc };
}

it("rechecks the observed read before policy and never forwards a comparison value or caches confirmation", async () => {
  const w = await fixture();
  const { prepared, guard } = await w.prepare();
  expect(w.live.discovery).toBe(1);
  expect(JSON.stringify(prepared)).not.toMatch(/usr_first|key_first|org_test|client_reviewed|example.org|private-record/);
  w.live.listed = false;
  const attempt = () => w.sdk.readPrepared({ ...auth(), reads: [request], prepared });
  expect((await attempt()).complete).toBe(false);
  expect(w.live.discovery).toBe(2);
  expect(w.policy.requests).toHaveLength(0);
  expect(w.calls).toHaveLength(0);
  w.live.listed = true;
  w.live.permitted = false;
  expect((await attempt()).complete).toBe(false);
  expect(w.policy.requests).toHaveLength(1);
  expect(w.calls).toHaveLength(0);
  w.live.permitted = true;
  const ok = await w.sdk.readPrepared({ ...auth(), token: "rotated-session", reads: [request], prepared });
  expect(ok.complete).toBe(true);
  expect(ok.outcomes[0]).toMatchObject({ state: "success", name });
  expect(w.live.discovery).toBe(4);
  expect(w.permits.map(p => p.purpose)).toEqual(["list", "list", "list", "list", "call"]);
  expect(w.calls).toHaveLength(1);
  expect(w.calls[0]).toMatchObject({ name: "get.note", arguments: request.arguments });
  for (const value of [w.permits, w.requests, w.logs, w.policy.requests, ok]) expect(JSON.stringify(value)).not.toContain(guard);
  expect(JSON.stringify(w.logs)).not.toContain("private-record");
});

it("separates issuer, mount, reviewed route, metadata, connection, workspace and membership", async () => {
  const original = await fixture();
  const { guard } = await original.prepare();
  for (const options of [
    { issuer: "https://new.example.org" }, { origin: server + "/other" },
    { url: "https://notes.example.org/replacement" }, { description: "Changed definition" },
  ]) {
    const w = await fixture(options);
    expect((await w.rpc({ ...request, ifReadMatches: guard })).result?.isError).toBe(true);
    expect(w.calls).toHaveLength(0);
    expect(w.policy.requests).toHaveLength(0);
  }
  for (const change of [
    (v: Caller) => { v.sub = "usr_second0001"; }, (v: Caller) => { v.org.id = "org_other0001"; },
    (v: Caller) => { v.org.role = "admin"; }, (v: Caller) => { v.org.membershipVersion = 5; },
    (v: Caller) => { v.connection!.keyId = "key_second"; }, (v: Caller) => { v.connection!.client = "other"; },
    (v: Caller) => { v.delegation = []; },
  ]) {
    original.live.caller = actor();
    change(original.live.caller);
    expect((await original.rpc({ ...request, ifReadMatches: guard })).result?.isError).toBe(true);
  }
  original.live.caller = actor();
  original.declared.output = "trusted";
  expect((await original.rpc({ ...request, ifReadMatches: guard })).result?.isError).toBe(true);
  expect(original.policy.requests).toHaveLength(0);
  expect(original.calls).toHaveLength(0);
});

it("refuses malformed choices, unknown extensions and aliases before discovery", async () => {
  const w = await fixture();
  for (const args of [
    { includeReadBudget: true }, { reads: [name], includeReadBudget: false }, { reads: [name], includeReadBudget: 1 },
    { reads: [name], includeReadBudget: true, includeReadGuards: false }, { reads: [name], includeReadBudget: true, query: "" },
    { reads: [name], includeReadBudget: true }, // issuer without private budget support
    { includeReadGuards: true }, { reads: [name], includeReadGuards: false }, { reads: [name], includeReadGuards: {} },
    { reads: [name], includeReadGuards: true, app: "notes" }, { reads: [name], includeReadGuards: true, cursor: "" },
  ]) expect((await w.rpc(args, "admetos_search")).result?.isError).toBe(true);
  const zero = "sha256:" + "0".repeat(64);
  for (const ifReadMatches of [null, false, "", {}, 1, zero + "\n", zero.toUpperCase()]) {
    expect((await w.rpc({ ...request, ifReadMatches })).result?.isError).toBe(true);
  }
  expect((await w.rpc({ ...request, name: nativeMcpName("notes", "get.note"), ifReadMatches: zero })).result?.isError).toBe(true);
  expect((await w.rpc({ name, arguments: { ifReadMatches: zero } })).result?.isError).toBe(true);
  expect((await w.sdk.request({ ...auth(), id: 1, method: "tools/call", params: {
    name: "admetos_read", arguments: request, _meta: { ifReadMatches: zero },
  } })).result?.isError).toBe(true);
  expect((await w.rpc({ ...request, ifReadMatches: zero }, "admetos_call")).result?.isError).toBe(true);
  expect(w.live.lookups).toBe(0);
  expect(w.permits).toHaveLength(0);
  expect(w.calls).toHaveLength(0);
});

it("rechecks each combination of actor, definition, availability, condition and policy", async () => {
  const fields = ["person", "workspace", "role", "membership", "key", "schema", "declaration", "listed", "match", "policy"];
  const decisions = [];
  // Each group stays under the default rate limit even with a single
  // caller. A dynamic product may change its schema without a new route.
  for (let block = 0; block < 16; block++) {
    const w = await fixture({ dynamic: true });
    const { guard } = await w.prepare();
    for (let j = 0; j < 64; j++) {
      const mask = block * 64 + j;
      const flags = fields.map((_, i) => !!(mask & 1 << i));
      const [person, workspace, role, membership, key, schema, declaration, listed, match, policy] = flags;
      const current = actor();
      if (!person) current.sub = "usr_second0001";
      if (!workspace) current.org.id = "org_other0001";
      if (!role) current.org.role = "admin";
      if (!membership) current.org.membershipVersion = 7;
      if (!key) current.connection!.keyId = "key_other";
      w.live.caller = current;
      w.live.listed = !!listed;
      w.live.permitted = !!policy;
      w.tool.inputSchema.properties.id.type = schema ? "string" : "number";
      w.declared.output = declaration ? "untrusted" : "trusted";
      const before = w.calls.length, asked = w.policy.requests.length;
      const outcome = await w.rpc({ ...request, ifReadMatches: match ? guard : "sha256:" + "0".repeat(64) });
      const checked = w.policy.requests.length > asked;
      const sent = w.calls.length > before;
      expect(checked).toBe(flags.slice(0, -1).every(Boolean));
      expect(sent).toBe(flags.every(Boolean));
      expect(sent).toBe(outcome.result?.isError !== true);
      decisions.push(sent ? "1" : checked ? "0" : "-");
    }
  }
  if (process.env.MCP_EVIDENCE === "1") console.log("MCP_GUARDED_READ " + JSON.stringify({ fields, decisions: decisions.join("") }));
}, 60_000);
