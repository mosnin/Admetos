// Read source only. No imports from application modules or credentials.
import { assertAcyclic, boundaries, filesGraph, pathsFrom, reversed } from "./module-graph.ts";

const usage = [
  "files:map [service|gateway|panel [module [dependency]]] [--json]",
  "  files:map service uploads/complete uploads/seal",
  "  files:map gateway files/links",
  "  files:map panel files/browser/selection",
  "Names are local module paths without an extension. Includes types and lazy imports.",
].join("\n");

function inspect(name, source, target) {
  const graph = filesGraph(name);
  assertAcyclic(graph);
  const summary = {
    name,
    modules: graph.size,
    edges: [...graph.values()].reduce((sum, deps) => sum + deps.size, 0),
  };
  if (!source) {
    const imports = Object.fromEntries([...graph.keys()].sort().map((key) => [key, [...graph.get(key)].sort()]));
    return { ...summary, imports };
  }
  for (const key of [source, target]) {
    if (key && !graph.has(key)) throw new Error(`Unknown ${name} module "${key}". Use files:map ${name} --json to list names.`);
  }
  const forward = pathsFrom(graph, source);
  if (target) return { ...summary, source, target, chain: forward.get(target) ?? null };
  const reverse = reversed(graph);
  return {
    ...summary,
    source,
    dependencies: [...graph.get(source)].sort(),
    consumers: [...reverse.get(source)].sort(),
    dependenciesIncludingIndirect: forward.size - 1,
    consumersIncludingIndirect: pathsFrom(reverse, source).size - 1,
  };
}

function format(result) {
  const { name, source, target } = result;
  if (!source) return `${name}    ${result.modules} modules    ${result.edges} local imports    acyclic`;
  if (target) return result.chain?.join(" → ") ?? `No local import path from ${source} to ${target}.`;
  const list = (label, entries, total) => [
    `${label} (${entries.length} direct, ${total} including indirect)`,
    ...entries.map((entry) => "  " + entry),
  ];
  return [
    `${name} / ${source}`,
    ...list("Imports", result.dependencies, result.dependenciesIncludingIndirect),
    ...list("Imported by", result.consumers, result.consumersIncludingIndirect),
  ].join("\n");
}

const args = process.argv.slice(2);
if (args.includes("--help")) {
  console.log(usage);
} else {
  const json = args.includes("--json");
  const [name, source, target, ...extra] = args.filter((arg) => arg !== "--json");
  try {
    if (extra.length || (name && !boundaries.includes(name))) throw new Error(usage);
    const reports = (name ? [name] : boundaries).map((area) => inspect(area, source, target));
    console.log(json ? JSON.stringify(reports, null, 2) : reports.map(format).join("\n"));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
