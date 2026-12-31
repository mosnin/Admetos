import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";

export type Graph = Map<string, Set<string>>;
type Scope = { include(name: string): boolean; allowOutside: boolean };

export const boundaries = ["service", "gateway", "panel"] as const;

/** Keep the test and the contributor's dependency map on the same source
 * roots. Edges into Web's shared shell and package imports end the walk. */
export function filesGraph(boundary: (typeof boundaries)[number]): Graph {
  switch (boundary) {
    case "service":
      return moduleGraph(new URL("../../apps/drive/src/", import.meta.url));
    case "gateway":
      return moduleGraph(new URL("../../apps/web/worker/", import.meta.url), { include: () => true, allowOutside: true });
    case "panel":
      return moduleGraph(new URL("../../apps/web/src/pages/", import.meta.url), {
        include: (name) => name === "drive" || name.startsWith("files/"),
        allowOutside: true,
      });
  }
}

/** One shortest local import chain to each reachable dependency. Sort
 * equal-length choices so a query has the same answer on every platform. */
export function pathsFrom(graph: Graph, source: string): Map<string, string[]> {
  if (!graph.has(source)) throw new Error(`Unknown module: ${source}`);
  const paths = new Map([[source, [source]]]);
  for (const [name, path] of paths) {
    for (const dependency of [...(graph.get(name) ?? [])].sort()) {
      if (!paths.has(dependency)) paths.set(dependency, [...path, dependency]);
    }
  }
  return paths;
}

export function reversed(graph: Graph): Graph {
  const result = new Map([...graph.keys()].map((name) => [name, new Set<string>()]));
  for (const [name, dependencies] of graph) {
    for (const dependency of dependencies) result.get(dependency)?.add(name);
  }
  return result;
}

/** Include type references and lazy imports. A type-only dependency on a
 * dialog or storage implementation inverts ownership even if Vite erases it.
 * Each test supplies its own root, so this code never executes an app. */
export function moduleGraph(root: URL, scope?: Scope): Graph {
  const graph: Graph = new Map();
  const moduleName = (path: string) => path.replaceAll("\\", "/").replace(/\.[jt]sx?$/, "");
  for (const path of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    if (!/\.tsx?$/.test(path)) continue;
    const name = moduleName(path);
    if (scope && !scope.include(name)) continue;
    const file = new URL(path, root);
    const source = ts.createSourceFile(path, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
    const edges = new Set<string>();
    const visit = (node: ts.Node) => {
      if (!ts.isStringLiteralLike(node) || !node.text.startsWith(".")) return;
      const url = new URL(node.text, file);
      url.search = "";
      url.hash = "";
      if (/\.(css|wasm)$/.test(url.pathname)) return;
      if (!url.href.startsWith(root.href)) {
        if (scope?.allowOutside) return;
        throw new Error(`Unexpected dependency outside Files: ${name} → ${node.text}`);
      }
      const target = moduleName(url.href.slice(root.href.length));
      if (!scope || scope.include(target)) edges.add(target);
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
  for (const edges of graph.values()) {
    for (const target of edges) {
      if (!graph.has(target) && graph.has(target + "/index")) {
        edges.delete(target);
        edges.add(target + "/index");
      }
    }
  }
  return graph;
}

export function assertAcyclic(graph: Graph) {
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
}
