import { expect, it } from "vitest";
import {
  MCP_INHERIT, MCP_MIXED_READ_SCOPES, MCP_SAFETY, federatedToolName, mcpAccess, mcpBinding,
  mcpAuthority, mcpDigest, mcpExchangeTools, type McpBoundary, type Scope,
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

it("preserves declared reads, admits only guarded actions and excludes credentials across all installed roles", async () => {
  const { products } = await practiceData(policy, discovery);
  const request = await mcpDigest("review-limit-case");
  const totals = { cases: 0, unavailable: 0, credential: 0, read: 0, change: 0 };
  const rows: string[] = [];
  for (const { product } of products) for (const role of ["agent", "admin", "member", "owner"]) {
    const principal = role === "agent" ? "agent" : "person";
    const scopes = role === "agent" ? product.scopes.filter(s => product.agentScopes?.includes(s)) : product.scopes;
    const limit = mcpAccess([{ ...MCP_INHERIT, requireChangeReview: true }]);
    const visible = await limit.apply(product, scopes, principal, role);
    const entry = visible && { ...product, ...visible };
    expect(limit.graph).toBe(true);
    for (const tool of product.tools) {
      const name = federatedToolName(product.id, tool.name);
      const manifest = catalog.tools.find(row => row.name === name)!;
      const eligible = manifest.audiences.includes(role) && manifest.scopes.every(s => scopes.includes(s));
      const expected = !eligible ? "unavailable" : manifest.extra.includes("issues a credential") ? "credential"
        : manifest.effect === "read" ? "read" : "change";
      totals.cases++;
      totals[expected]++;
      rows.push([role, name, expected].join("/"));
      if (expected === "unavailable" || expected === "credential") {
        expect(entry?.tools.some(t => t.name === tool.name)).not.toBe(true);
        continue;
      }
      if (!entry?.tools.some(t => t.name === tool.name)) throw Error("Missing eligible tool " + name);
      expect(entry.requireChangeReview).toBe(true);
      const binding = await mcpAuthority(entry, tool.name);
      const call = { ...binding, request, purpose: "call" as const, tool: tool.name, effect: tool.effect };
      expect(mcpExchangeTools(entry, call)).toEqual(expected === "read" ? [tool] : undefined);
      expect(mcpExchangeTools(entry, { ...call, definition: request })).toEqual(expected === "change" ? [tool] : undefined);
    }
  }
  expect(totals.cases).toBe(500);
  if (process.env.MCP_EVIDENCE === "1") console.log("MCP_REVIEW_PRODUCTS " +
    JSON.stringify({ ...totals, digest: await mcpDigest(rows.sort()) }));
});
