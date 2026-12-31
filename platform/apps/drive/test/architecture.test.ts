import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Include type-only edges and lazy loads. A service interface that imports a
// feature's implementation can invert the dependency even if esbuild erases it.
function dependencies() {
  const root = new URL("../src/", import.meta.url);
  const graph = new Map<string, Set<string>>();
  for (const path of readdirSync(root, { recursive: true })) {
    if (!path.endsWith(".ts")) continue;
    const name = path.replaceAll("\\", "/").slice(0, -3);
    const file = new URL(path, root);
    const source = ts.createSourceFile(path, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
    const edges = new Set<string>();
    const visit = (node: ts.Node) => {
      if (ts.isStringLiteral(node) && node.text.startsWith(".")) {
        const url = new URL(node.text, file);
        if (!url.href.startsWith(root.href)) throw new Error(`Unexpected dependency outside Files: ${name} → ${node.text}`);
        edges.add(url.href.slice(root.href.length).replace(/\.(js|ts)$/, ""));
      }
    };
    function walk(n: ts.Node) {
      if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) {
        if (n.moduleSpecifier) visit(n.moduleSpecifier);
      } else if (ts.isImportTypeNode(n) && ts.isLiteralTypeNode(n.argument)) visit(n.argument.literal);
      else if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && n.arguments[0]) visit(n.arguments[0]);
      ts.forEachChild(n, walk);
    }
    walk(source);
    graph.set(name, edges);
  }
  return graph;
}

const graph = dependencies();
const edges = [...graph].flatMap(([from, dependencies]) => [...dependencies].map((to) => ({ from, to })));

describe("Files dependency direction", () => {
  it("resolves every local edge without a cycle, including indirect imports", () => {
    const path: string[] = [];
    const done = new Set<string>();
    function visit(name: string) {
      if (done.has(name)) return;
      const imports = graph.get(name);
      if (!imports) throw new Error(`Missing local module: ${[...path, name].join(" → ")}`);
      if (path.includes(name)) throw new Error(`Circular dependency: ${[...path.slice(path.indexOf(name)), name].join(" → ")}`);
      path.push(name);
      for (const dependency of imports) visit(dependency);
      path.pop();
      done.add(name);
    }
    for (const name of graph.keys()) visit(name);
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
