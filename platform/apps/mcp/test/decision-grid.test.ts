import { describe, expect, it } from "vitest";
import {
  MCP_INHERIT, McpBoundary, mcpAccess, mcpBinding, mcpPermit, mcpScopesMatch,
  type McpProduct, type ToolPolicyDeclaration,
} from "@admetos/contracts";
import { checkMcpPermit } from "../../../packages/sdk/src/mcp-authorization.js";
import { memoryOperations } from "../src/operations.js";

// Finite observations suitable for independent analysis. No bearer tokens,
// input values or data from a deployment are written to this optional output.
const toggle = (on: boolean): McpBoundary => on ? MCP_INHERIT : { version: 1, mode: "off" };
const edit: ToolPolicyDeclaration = { name: "edit_item", effect: "write", access: { scopes: ["context:write"], principals: ["person"] } };
const product: McpProduct = {
  id: "items", mcp: "https://items.example.org/mcp", scopes: ["context:write"], tools: [edit],
};
const reviewed: McpBoundary = {
  version: 1, mode: "custom", graph: false, apps: [{
    app: product.id, binding: await mcpBinding(product), scopes: ["context:write"], tools: [edit.name],
  }],
};
const data = { name: edit.name, arguments: { id: 42 } };
const receipt = "receipt-a";
const permit = await mcpPermit(product, { params: data, receipt });

async function grid(fields: string[], check: (...conditions: boolean[]) => Promise<boolean>,
  predict: (...conditions: boolean[]) => boolean = (...bits) => bits.every(Boolean)) {
  const observations: { bits: number[]; run: boolean }[] = [];
  for (let i = 0; i < 2 ** fields.length; i++) {
    const bits = fields.map((_, index) => (i >> index) & 1);
    const run = await check(...bits.map(Boolean));
    observations.push({ bits, run });
    expect(run, fields.filter((_, j) => !bits[j]).join(" ")).toBe(predict(...bits.map(Boolean)));
  }
  if (process.env.MCP_EVIDENCE === "1") console.log("GRID " + JSON.stringify({ fields, observations }));
}

describe("admission decision tables", () => {
  it("combines live authority, pinned facts and the scope advertised at runtime", async () => {
    await grid(["workspace", "personal", "client", "scope", "principal", "destination", "runtime"],
      async (workspace, personal, client, scope, person, destination, runtime) => {
        const access = mcpAccess([toggle(workspace), toggle(personal), client ? reviewed : toggle(false)]);
        const candidate = destination ? product : { ...product, mcp: "https://new.example.org/mcp" };
        const entry = await access.apply(candidate, scope ? product.scopes : ["context:read"], person ? "person" : "agent");
        return !!entry && mcpScopesMatch(entry.tools[0]!, runtime ? product.scopes : ["context:read"]);
      });
  });

  it("distinguishes inheritance from a required individual selection at either parent", async () => {
    await grid(["workspaceAllows", "personAllows", "workspaceRequires", "personRequires", "custom", "selected"],
      async (workspace, person, requireWorkspace, requirePerson, custom, selected) => {
        const parent = (allow: boolean, requireSelection: boolean): McpBoundary => ({
          ...toggle(allow), ...(requireSelection ? { requireSelection: true } : {}),
        });
        const client: McpBoundary = custom
          ? { version: 1, mode: "custom", apps: selected ? reviewed.apps : [], graph: selected }
          : MCP_INHERIT;
        const access = mcpAccess([parent(workspace, requireWorkspace), parent(person, requirePerson)], client);
        const permit = await access.apply(product, product.scopes, "person");
        // The fixture selects both channels or neither. They are separately
        // controlled in the full exhaustive boundary test.
        expect(access.graph).toBe(!!permit);
        return !!permit;
      },
      (workspace, person, requireWorkspace, requirePerson, custom, selected) =>
        workspace && person && (custom ? selected : !requireWorkspace && !requirePerson));
  });

  it("binds exact work after verification of the signature and audience", async () => {
    await grid(["purpose", "tool", "arguments", "receipt", "destination"], async (purpose, tool, args, same, destination) => {
      const body = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool ? data.name : "create_item", arguments: args ? data.arguments : { id: 41 } } };
      const request = new Request(destination ? product.mcp : product.mcp + "/other", {
        method: "POST", body: JSON.stringify(body), headers: { "admetos-receipt-id": same ? receipt : "receipt-b" },
      });
      return checkMcpPermit(purpose ? permit : await mcpPermit(product), request).then(Boolean, () => false);
    });
  });

  it("admits at most one request even after a missing response or a conflict", async () => {
    const states: { state: string; same: string; changed: string }[] = [];
    for (const status of ["absent", "submitted", "complete"]) {
      const registry = memoryOperations();
      if (status !== "absent") expect(await registry.reserve("key", "args")).toBe("start");
      if (status === "complete") await registry.complete("key", "args");
      const state = await registry.status("key");
      expect(state).toBe(status);
      const same = await registry.reserve("key", "args");
      const changed = await registry.reserve("key", "other");
      expect(same).toBe(status === "absent" ? "start" : status);
      expect(changed).toBe("conflict");
      states.push({ state, same, changed });
    }
    if (process.env.MCP_EVIDENCE === "1") console.log("OUTCOMES " + JSON.stringify(states));
  });
});
