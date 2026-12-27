import { describe, expect, it } from "vitest";
import {
  ACCEPT_CREDENTIAL_META, IDEMPOTENCY_META, IF_MATCH_META, MANDATE_META, MCP_NATIVE_OPERATION_KEY, MCP_STATELESS_VERSION,
  MCP_TOOL_SCOPES_META, UNTRUSTED_OUTPUT_META, mcpDefinitionDigest, nativeMcpName,
  type McpPermit, type ToolPolicyDeclaration,
} from "@admetos/contracts";
import { CORE_TOOLS, createGateway, type CatalogApp } from "../src/gateway.js";
import { memoryApprovals } from "../src/govern.js";
import { memoryPolicy } from "../src/policy.js";
import { memoryWaitpoints } from "../src/waitpoint.js";
import { productRoutes } from "../src/routes.js";

const name = "notes_get.note";
const url = "https://notes.example.org/mcp";
const origin = "https://mcp.example.org";
const read: ToolPolicyDeclaration = {
  name: "get.note", effect: "read", output: "untrusted",
  access: { principals: ["person"], scopes: ["context:read"] },
};

async function start(decision: "allow" | "deny" | "require_approval" = "allow") {
  const approvals = memoryApprovals();
  const waitpoints = memoryWaitpoints();
  const policy = memoryPolicy({ rule: () => ({ decision, reasons: [] }) });
  const app: CatalogApp = {
    name: "Notes", id: "notes", mcp: url, scopes: ["context:read"], protocolVersion: MCP_STATELESS_VERSION, tools: [read],
  };
  const tool = {
    name: read.name, annotations: { readOnlyHint: true },
    inputSchema: { type: "object", properties: { id: { type: "string" } }, additionalProperties: false },
    _meta: { [MCP_TOOL_SCOPES_META]: ["context:read"] },
  };
  const permits: McpPermit[] = [];
  const calls: unknown[] = [];
  const routes = productRoutes(JSON.stringify([{ app: app.id, url, binding: "MCP_PRODUCT_NOTES" }]), {
    MCP_PRODUCT_NOTES: { async fetch(req: Request) {
      const { method, id, params } = await req.json() as { method: string; id: number; params: unknown };
      if (method === "tools/call") calls.push(params);
      const reply = method === "tools/list" ? { tools: [tool] } : { content: [{ type: "text", text: "one note" }] };
      return Response.json({ jsonrpc: "2.0", id, result: { ...reply, resultType: "complete" } });
    } },
  }, { format: "admetos.mcp-definitions/v2", products: [
    { app: app.id, url, transport: "service", tools: [{ name: tool.name, digest: await mcpDefinitionDigest(tool) }] },
  ] });
  const unexpected = async (): Promise<never> => { throw Error("Unexpected dependency"); };
  const gateway = createGateway({
    enterprise: true, policy, approvals, waitpoints, routes,
    origin, issuer: "https://accounts.example.org", resolve: unexpected, fetch: unexpected, log: () => undefined,
    verify: async () => ({ kind: "person", sub: "usr_paige0001", scope: "context:read",
      org: { id: "org_test0001", name: "Test", slug: "team", role: "member" } }),
    accounts: {
      catalog: async () => [structuredClone(app)], graphToken: unexpected,
      exchange: async (_, _app, _signal, permit) => {
        if (!permit) throw Error("Expected a binding");
        permits.push(permit);
        return { access_token: "fixture-" + permit.purpose, scope: "context:read" };
      },
    },
  });
  const run = async (args: object, meta: object = {}, suffix = "") => {
    const res = await gateway.fetch(new Request(origin + "/team" + suffix, {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer test-subject" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "admetos_read", arguments: args, _meta: meta } }),
    }));
    expect(res.status).toBe(200);
    return (await res.json() as { result: { isError?: boolean; _meta?: object; content?: unknown[] } }).result;
  };
  return { approvals, app, policy, waitpoints, calls, permits, run };
}

describe("the read-only host surface", () => {
  it("runs current declared reads with fresh narrow permits, receipts and data provenance", async () => {
    expect(CORE_TOOLS.find(t => t.name === "admetos_read")?.annotations)
      .toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: true });
    const w = await start();
    const input = { since: new Date().toISOString(), app: "drive", tool: "read_file" };
    for (const suffix of ["", "/all"]) {
      const target = suffix ? nativeMcpName("notes", "get.note") : name;
      const reply = await w.run({ name: target, arguments: { id: "abc" }, untrustedInput: input }, { [ACCEPT_CREDENTIAL_META]: true }, suffix);
      expect(reply).toMatchObject({ content: [{ type: "text", text: "one note" }],
        _meta: { [UNTRUSTED_OUTPUT_META]: { app: "notes", tool: "get.note" } } });
    }
    expect(w.policy.requests).toHaveLength(2);
    expect(w.policy.requests[0]?.context.taint).toMatchObject({ app: "drive", tool: "read_file" });
    expect(w.permits.filter(p => p.purpose === "call")).toMatchObject(Array(2).fill({ effect: "read", tool: "get.note" }));
    expect(w.calls).toHaveLength(2);
    expect(JSON.stringify(w.calls)).not.toContain(ACCEPT_CREDENTIAL_META);
  });

  it("rejects every core wrapper, undeclared effect, missing access and operation control before product discovery", async () => {
    const w = await start();
    for (const t of CORE_TOOLS) expect((await w.run({ name: t.name })).isError).toBe(true);
    for (const control of [{ mandate: "mnd_x" }, { idempotencyKey: "x" }, { arguments: { [MCP_NATIVE_OPERATION_KEY]: "k" } },
      { arguments: { idempotencyKey: "k" } }, { extra: true }]) expect((await w.run({ name, ...control })).isError).toBe(true);
    for (const key of [MANDATE_META, IDEMPOTENCY_META, IF_MATCH_META]) expect((await w.run({ name }, { [key]: "k" })).isError).toBe(true);
    for (const override of [
      { effect: "external" }, { effect: "destructive" }, { effect: "write" }, { credential: true },
      { areas: ["secrets"] }, { irreversible: true }, { access: { principals: ["agent"], scopes: ["context:read"] } },
      { access: { principals: ["person"], scopes: ["context:write"] } },
    ] satisfies Partial<ToolPolicyDeclaration>[]) {
      w.app.tools = [{ ...read, ...override }];
      expect((await w.run({ name })).isError).toBe(true);
    }
    w.app.tools = [{ name: read.name, effect: "read" }];
    expect((await w.run({ name })).isError).toBe(true);
    w.app.tools = [read];
    delete w.app.protocolVersion;
    expect((await w.run({ name })).isError).toBe(true);
    expect(w.permits).toEqual([]);
    expect(w.policy.requests).toEqual([]);
    expect(w.calls).toEqual([]);
  });

  it("dispatches exactly the one independently permitted combination of nine read conditions", async () => {
    const fields = ["current", "declared", "principal", "scope", "read", "reversible", "ordinary", "noSecrets", "policy"];
    const observations: { bits: number[]; run: boolean }[] = [];
    // Keep every group below the normal credential and workspace limits.
    for (let block = 0; block < 16; block++) {
      const w = await start(block >= 8 ? "allow" : "deny");
      for (let row = 0; row < 32; row++) {
        const mask = block * 32 + row;
        const bits = fields.map((_, i) => (mask >> i) & 1);
        const [current, explicit, person, scope, readable, reversible, ordinary, plain] = bits;
        if (current) w.app.protocolVersion = MCP_STATELESS_VERSION;
        else delete w.app.protocolVersion;
        w.app.tools = [{
          name: read.name, effect: readable ? "read" : "write", irreversible: !reversible,
          areas: plain ? [] : ["secrets"], ...(ordinary ? {} : { credential: true }),
          ...(explicit ? { access: {
            scopes: [scope ? "context:read" : "context:write"], principals: [person ? "person" : "agent"],
          } } : {}),
        }];
        const before = w.calls.length;
        const reply = await w.run({ name });
        const run = w.calls.length === before + 1;
        expect(w.calls.length - before).toBe(mask === 511 ? 1 : 0);
        expect(run).toBe(reply.isError !== true);
        observations.push({ bits, run });
      }
    }
    if (process.env.MCP_EVIDENCE === "1") console.log("GRID " + JSON.stringify({ fields, observations }));
  }, 30_000);

  it("does not turn a successful cached read into authorization after a definition changes", async () => {
    const w = await start();
    expect((await w.run({ name })).isError).not.toBe(true);
    w.app.tools = [{ ...read, effect: "write" }];
    expect((await w.run({ name })).isError).toBe(true);
    expect(w.calls).toHaveLength(1);
    expect(w.policy.requests).toHaveLength(1);
  });

  it("never opens an approval, stores a hold or dispatches after a non-allow decision", async () => {
    for (const outcome of ["deny", "require_approval"] as const) {
      const w = await start(outcome);
      expect((await w.run({ name })).isError).toBe(true);
      expect(w.policy.requests).toHaveLength(1);
      expect(w.waitpoints.calls.size).toBe(0);
      expect(w.approvals.opened).toEqual([]);
      expect(w.calls).toEqual([]);
      expect(w.permits.map(p => p.purpose)).toEqual(["list"]);
    }
  });
});
