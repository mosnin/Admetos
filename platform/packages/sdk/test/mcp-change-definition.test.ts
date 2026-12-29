import { expect, it } from "vitest";
import {
  IDEMPOTENCY_META, MCP_DEFINITION_META, MCP_STATELESS_VERSION, MCP_TOOL_SCOPES_META, RECEIPT_ID_HEADER,
  mcpCallDigest, mcpDefinitionDigest, mcpDigest, mcpInputGuard, mcpIssuedPermit, mcpLimitedChangePermit,
  mcpPermit, type McpToolLimit, type ToolPolicyDeclaration,
} from "@admetos/contracts";
import { checkMcpPermit } from "../src/mcp-authorization.js";
import { statelessParams } from "../src/mcp-wire.js";
import { productAdapter, rememberPermit } from "../src/mcp-context.js";

declare const process: { env: Record<string, string | undefined> };

// This isolates the product's post-verification gate. The signed transport
// and delivery to a real product are covered separately. Every path ends
// before a domain operation. The only admissible one reaches the recorder.
it.runIf(process.env.MCP_CHANGE_PORT_AUDIT === "1")("checks every assignment of sixteen authority, delivery and live listing facts", async () => {
  const name = "note.save", app = "notes", receipt = "pdr_test";
  const tool: ToolPolicyDeclaration = { name, effect: "write", output: "untrusted",
    access: { scopes: ["context:write"], principals: ["person"], personRoles: ["owner"] } };
  const adapter = productAdapter(app, [tool]);
  const wire = { name, description: "Save this note", _meta: { [MCP_TOOL_SCOPES_META]: ["context:write"] },
    inputSchema: { type: "object", additionalProperties: false, properties: { title: { type: "string" } } } };
  const definition = await mcpDefinitionDigest(wire);
  const params = statelessParams({ name, arguments: { title: "Example" },
    _meta: { [IDEMPOTENCY_META]: "review-1", [MCP_DEFINITION_META]: definition } });
  const url = "https://notes.example.org/mcp";
  const permit = await mcpPermit({ id: app, scopes: ["context:write"], tools: [tool], mcp: url, protocolVersion: MCP_STATELESS_VERSION },
    { params, receipt, definition });
  if (permit.purpose !== "call") throw Error("Missing permit");
  const controller = new AbortController();
  const requests = [new Request(url), new Request(url, { headers: { [RECEIPT_ID_HEADER]: receipt } }),
    new Request(url, { headers: { [RECEIPT_ID_HEADER]: receipt }, signal: controller.signal })];
  controller.abort();
  let reserved = 0, executed = 0, listing = 0;
  const db = { prepare(): never { reserved++; throw Error("Reached command log"); } };
  const invoke = async () => { executed++; throw Error("Unexpected execution"); };
  const outcomes: string[] = [];
  const expires = Math.floor(Date.now() / 1000) + 600;
  for (let i = 0; i < 1 << 16; i++) {
    const bit = (n: number) => !!(i & (1 << n));
    const req = requests[!bit(7) ? 0 : bit(15) ? 1 : 2]!;
    rememberPermit(req, {
      app: bit(0) ? app : "other", org: "org_12345678", actor: bit(1) ? { kind: "person", id: "usr_example1" } :
        { kind: "agent", id: "agt_example1" }, scopes: bit(2) ? ["context:write"] : ["context:read"],
      role: bit(3) ? "owner" : "member", expires: bit(4) ? expires : 0,
      permit: bit(5) ? permit : { ...permit, effect: "external" },
    });
    const msg = { method: "tools/call", params: {
      ...params, ...(!bit(6) ? { _meta: {} } : {}), ...(!bit(8) ? { arguments: { title: "Other" } } : {}),
    } };
    const inspect = async () => {
      listing++;
      const item = { ...wire, ...(!bit(11) ? { inputSchema: { type: "object" } } : {}),
        ...(!bit(12) ? { extension: true } : {}) };
      return { jsonrpc: "2.0", id: 1, ...(!bit(10) ? { error: {} } : {}),
        result: { tools: bit(13) ? [item] : [item, item], ...(!bit(14) ? { nextCursor: "page" } : {}) } };
    };
    const opened = reserved, listed = listing;
    await adapter.dispatch(req, msg, db, invoke, bit(9) ? inspect : undefined);
    const decision = reserved > opened ? "R" : listing > listed ? "L" : "-";
    if ((decision === "R") !== (i === 65535)) throw Error("Unexpected product admission at " + i);
    outcomes.push(decision);
  }
  expect({ reserved, executed, listing }).toEqual({ reserved: 1, executed: 0, listing: 32 });
  console.log("MCP_CHANGE_PORT " + JSON.stringify({
    cases: outcomes.length, reserved, executed, listing, digest: await mcpDigest(outcomes.join("")),
  }));
}, 60_000);

it("checks the issuer's signed projection against the actual body even with a matching request digest", async () => {
  const name = "note.save", receipt = "pdr_test", url = "https://notes.example.org/mcp";
  const tool: ToolPolicyDeclaration = { name, effect: "write", output: "untrusted",
    access: { scopes: ["context:write"], principals: ["person"] },
    facts: [{ name: "cost", type: "amount", argument: "micros" }, { name: "recipient", type: "domain", argument: "domain" }] };
  const limits: McpToolLimit[] = [{ tool: name, name: "cost", type: "amount", max: 2 },
    { tool: name, name: "recipient", type: "domain", allow: ["a.example", "b.example"] }];
  const definition = await mcpDigest("definition");
  const args = { domain: "b.example", micros: 1, title: "test" };
  const body = (args: object) => statelessParams({ name, arguments: args,
    _meta: { [IDEMPOTENCY_META]: "review-1", [MCP_DEFINITION_META]: definition } });
  const permit = mcpIssuedPermit(await mcpLimitedChangePermit({
    id: "notes", scopes: ["context:write"], tools: [tool], mcp: url,
    protocolVersion: MCP_STATELESS_VERSION, requireChangeReview: true, inputLimits: limits,
  }, { params: body(args), receipt, definition }));
  if (permit.purpose !== "call" || !permit.inputs) throw Error("Missing permit");
  const wire = (args: object) => JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: body(args) });
  const request = (raw: string) => new Request(url, { method: "POST", body: raw, headers: {
    "content-type": "application/json", "mcp-protocol-version": MCP_STATELESS_VERSION,
    "mcp-name": name, "mcp-method": "tools/call", [RECEIPT_ID_HEADER]: receipt,
  } });
  const req = request(wire(args));
  expect(await checkMcpPermit(permit, req)).toEqual(permit);
  expect(await req.json()).toMatchObject({ params: { arguments: args } });
  for (const raw of [wire({ ...args, title: "other" }), wire(args).replace('"micros":1', '"micros":9,"micros":1'),
    wire(args).replace('"micros":1', '"micros":1.0000000000000001')]) {
    await expect(checkMcpPermit(permit, request(raw))).rejects.toThrow();
  }
  for (const input of [args, { ...args, domain: "x.example" }, { ...args, micros: 100 }, { ...args, micros: "1" },
    { ...args, domain: ["a.example"] }, { micros: 1 }, {}]) {
    const digest = await mcpCallDigest(body(input), receipt);
    for (const choice of [[1, 0], [0, 1], [1, 1]]) {
      const inputs = await mcpInputGuard(tool, limits, digest, choice);
      if (!inputs) throw Error("Missing restriction");
      const claim = { ...permit, inputs, request: digest };
      const actual = checkMcpPermit(claim, request(wire(input)));
      if (input === args && choice[0] === 1 && choice[1] === 1) await expect(actual).resolves.toEqual(permit);
      else await expect(actual).rejects.toThrow();
    }
  }
});
