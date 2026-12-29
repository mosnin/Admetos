import { expect, it } from "vitest";
import {
  IDEMPOTENCY_META, MCP_DEFINITION_META, MCP_STATELESS_VERSION, MCP_TOOL_SCOPES_META, RECEIPT_ID_HEADER,
  mcpDefinitionDigest, mcpDigest, mcpPermit, type ToolPolicyDeclaration,
} from "@admetos/contracts";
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
