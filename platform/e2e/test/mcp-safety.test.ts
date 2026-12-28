import { expect, it } from "vitest";
import {
  MCP_INHERIT, MCP_MIXED_READ_SCOPES, MCP_SAFETY, federatedToolName, mcpAccess, mcpBinding,
  type McpBoundary, type Scope,
} from "@admetos/contracts";
import discovery from "../../integrations/mcp/discovery.lock.json";
import catalog from "../../integrations/mcp/inventory.json";
import policy from "../../apps/mcp/definitions.json";
import { practiceData } from "./mcp-practice-data.js";

it("restricts all installed declarations for each role with inherited and pinned selections", async () => {
  const { products } = await practiceData(policy, discovery);
  const totals = [];
  for (const safety of [...MCP_SAFETY, undefined]) {
    const visible = new Set<string>();
    let decisions = 0;
    for (const { product } of products) {
      const declaration = catalog.tools.filter(t => t.id === product.id);
      expect(product.tools).toHaveLength(declaration.length);
      const chosen: McpBoundary = { version: 1, mode: "custom", graph: true, apps: [
        { app: product.id, binding: await mcpBinding(product), tools: product.tools.map(t => t.name), scopes: product.scopes as Scope[] },
      ] };
      for (const role of ["agent", "admin", "member", "owner"]) {
        const granted = role === "agent" ? product.scopes.filter(s => product.agentScopes?.includes(s)) : product.scopes;
        const expected = declaration.filter(t => t.audiences.includes(role) && t.scopes.every(s => granted.includes(s)) &&
          (!safety || (safety !== "paused" && t.readList &&
            (safety !== "basic" || !t.scopes.some(s => MCP_MIXED_READ_SCOPES.includes(s as Scope))))));
        for (const base of [MCP_INHERIT, chosen]) {
          const access = mcpAccess([{ version: 1, mode: "inherit", safety }], base);
          const result = await access.apply(product, granted, role === "agent" ? "agent" : "person", role);
          const names = result?.tools.map(t => federatedToolName(product.id, t.name)) ?? [];
          expect(names.sort(), [safety, role, product.id, base.mode].join("/")).toEqual(expected.map(t => t.name).sort());
          if (safety) {
            expect(access.graph).toBe(false);
            if (result) expect(result.restricted).toBe(true);
            expect(result?.scopes.slice().sort() ?? []).toEqual([...new Set(expected.flatMap(t => t.scopes))].sort());
          }
          for (const name of names) visible.add(name);
          decisions += product.tools.length;
        }
      }
    }
    expect(decisions).toBe(1000);
    totals.push(visible.size);
  }
  expect(totals).toEqual([0, 12, 50, 125]);
});
