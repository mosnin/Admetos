import { describe, expect, it } from "vitest";
import { assertAcyclic, moduleGraph } from "../../../e2e/files/module-graph.js";

const graph = moduleGraph(new URL("../src/", import.meta.url));
const edges = [...graph].flatMap(([from, dependencies]) => [...dependencies].map((to) => ({ from, to })));

describe("Files dependency direction", () => {
  it("resolves every local edge without a cycle, including indirect imports", () => {
    assertAcyclic(graph);
  });

  it("keeps the integration facade out of production imports", () => {
    expect(graph.has("drive")).toBe(true);
    expect(edges.filter((e) => e.to === "drive").map((e) => e.from)).toEqual([]);
  });

  it("keeps identity, storage contracts and access decisions below feature workflows", () => {
    const core = (name: string) => name.startsWith("core/") || name === "util";
    const access = (name: string) => name.startsWith("access/") || name === "current" || name === "page-access";
    expect(graph.has("core/context")).toBe(true);
    expect(graph.has("access/authority")).toBe(true);
    expect(edges.filter(({ from, to }) => core(from) && !core(to))).toEqual([]);
    expect(edges.filter(({ from, to }) => access(from) && !core(to) && !access(to))).toEqual([]);
  });

  it("keeps the R2 adapter and incoming transports at the composition root", () => {
    const adapters = new Set(["app", "service", "mcp", "index", "blob"]);
    expect(edges.filter(({ from, to }) => adapters.has(to) && !adapters.has(from))).toEqual([]);
  });

  it("keeps the recipient rules independent of member authority", () => {
    const rules = "access/rules";
    const checks = new Set(["access/authority", "access/delivery"]);
    expect(graph.has(rules)).toBe(true);
    expect(edges.filter(({ from, to }) => to === rules && !checks.has(from))).toEqual([]);
    expect(edges.filter(({ from, to }) => from === rules && !(to.startsWith("core/") || to === "access/roles"))).toEqual([]);
    expect(edges.filter(({ from, to }) => to === "delivery" && from !== "commands")).toEqual([]);
  });

  it("routes upload publication through inspected completion", () => {
    const entry = "uploads/complete";
    for (const dependency of ["uploads/claims", "uploads/eligibility", "uploads/inspection", "uploads/publication"]) {
      expect(graph.get(entry)?.has(dependency), dependency).toBe(true);
    }
    expect(edges.filter(({ from, to }) => to === "uploads/publication" && from !== entry)).toEqual([]);
    expect(edges.filter(({ from, to }) => to === "uploads/seal" && from !== "uploads/inspection")).toEqual([]);
    expect(edges.filter(({ from, to }) => from === "uploads/claims" && !(to.startsWith("core/") || to === "uploads/record"))).toEqual([]);
  });
});
