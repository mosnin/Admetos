import { describe, expect, it, vi } from "vitest";
import {
  MCP_GRAPH_TOOLS, MCP_INHERIT, McpBoundary, compareMcpBoundaries, mcpAccess, mcpGraphSelection,
  type McpGraphTool,
} from "../src/index.js";

// Independent 4-bit model, in v1 permission order. Extending the tool set
// should fail here until old "all" documents have a deliberate migration.
const names = ["admetos_object", "admetos_related", "admetos_brief", "admetos_fitness"] as const;
const set = (mask: number) => names.filter((_, i) => mask & (1 << i));
const bits = (tools: readonly McpGraphTool[]) =>
  tools.reduce((n, tool) => n | (1 << names.indexOf(tool)), 0);
const app = { app: "drive", binding: "sha256:" + "a".repeat(64), tools: ["list_files"], scopes: ["drive:read"] };
const rule = (mask: number, apps: unknown[] = []) => McpBoundary.parse({
  version: 1, mode: "custom", graph: !!mask, apps, ...(mask && mask !== 15 ? { graphTools: set(mask) } : {}),
});

describe("workspace graph operation limits", () => {
  it("retains legacy all and none, and admits one document per nonempty strict subset", () => {
    expect(MCP_GRAPH_TOOLS).toEqual(names);
    for (let i = 0; i < 16; i++) {
      expect(mcpGraphSelection(rule(i))).toEqual(set(i));
      expect(mcpAccess([rule(i)]).graphTools).toEqual(set(i));
    }
    const partial = rule(3);
    for (const graphTools of [[], ["admetos_call"], ["object"], [null], [names[1], names[0]],
      [names[0], names[0]], names, true, "all"]) {
      expect(McpBoundary.safeParse({ ...partial, graphTools }).success).toBe(false);
    }
    for (const changed of [{ mode: "off" }, { mode: "inherit" }, { graph: false }]) {
      expect(McpBoundary.safeParse({ ...partial, ...changed }).success).toBe(false);
    }
    expect(mcpAccess([]).graphTools).toEqual(names);
    expect(mcpAccess([MCP_INHERIT], rule(0)).graph).toBe(false);
    const grant = mcpAccess([partial]);
    if (partial.mode !== "custom") throw Error();
    partial.graphTools!.push("admetos_fitness");
    expect(grant.graphTools).toEqual(set(3));
    expect(Object.isFrozen(grant.graphTools)).toBe(true);
  });

  it("matches all 4,096 ordered intersections and the same inputs as repeated or permuted parent limits", () => {
    const rules = Array.from({ length: 16 }, (_, i) => rule(i));
    const observed: string[] = [];
    for (let i = 0; i < 4096; i++) {
      const a = i & 15, b = i >> 4 & 15, c = i >> 8;
      const x = rules[a]!, y = rules[b]!, z = rules[c]!;
      const expected = a & b & c;
      const access = mcpAccess([x, y], z, { kind: "key" });
      const permuted = mcpAccess([z, x, z, MCP_INHERIT, y, x]);
      if (bits(access.graphTools) !== expected || access.graph !== !!expected ||
          bits(permuted.graphTools) !== expected || permuted.graphTools.join() !== set(expected).join()) {
        throw new Error("Incorrect intersection at " + i);
      }
      observed.push(bits(access.graphTools).toString(16));
    }
    expect(observed).toHaveLength(4096);
    if (process.env.MCP_EVIDENCE) console.log("MCP_GRAPH_LIMITS " + JSON.stringify({ names, observed: observed.join("") }));
  });

  it("detects additions, removals and swaps even at equal counts, independently of product selections", () => {
    for (const kind of ["workspace", "team", "person", "key", "client", "agent"] as const) {
      for (const apps of [[], [app]]) {
        const rules = Array.from({ length: 16 }, (_, i) => rule(i, apps));
        for (let a = 0; a < 16; a++) for (let b = 0; b < 16; b++) {
          const result = compareMcpBoundaries(kind, rules[a]!, rules[b]!);
          const more = !!(b & ~a), less = !!(a & ~b);
          const expected = more ? less ? "mixed" : "broader" : less ? "narrower" : "equivalent";
          if (result.relation !== expected) throw Error([kind, a, b, result.relation].join(" "));
          if (apps.length && (result.mayExpand.includes("graph") !== more || result.mayReduce.includes("graph") !== less)) {
            throw Error("Lost graph change");
          }
        }
      }
    }
  });

  it("preserves denied clients, mandatory enrollment, off and strict expiration in a retained result", () => {
    const selected = rule(5);
    const via = { kind: "key" } as const;
    const clients = { keys: false, agents: true, specialists: true, approved: [], oauth: "all" as const };
    const gate = { ...MCP_INHERIT, requireSelection: true as const };
    expect(mcpAccess([gate], selected, via).graphTools).toEqual(set(5));
    for (const blocked of [
      mcpAccess([gate, selected], MCP_INHERIT, via),
      mcpAccess([selected], undefined, { kind: "key", requiresSelection: true }),
      mcpAccess([{ ...MCP_INHERIT, clients }], selected, via),
      mcpAccess([selected, { version: 1, mode: "off" }], selected, via),
      mcpAccess([MCP_INHERIT], { ...selected, requireSelection: true }, via),
    ]) expect(blocked.graphTools).toEqual([]);
    const now = 1_850_000_000;
    vi.useFakeTimers();
    try {
      vi.setSystemTime(now * 1_000 - 1);
      const retained = mcpAccess([{ version: 1, mode: "inherit", expiresAt: now }], selected, via);
      expect(retained.graphTools).toEqual(set(5));
      vi.setSystemTime(now * 1_000);
      expect(retained.graphTools).toEqual([]);
      expect(retained.graph).toBe(false);
    } finally { vi.useRealTimers(); }
  });
});
