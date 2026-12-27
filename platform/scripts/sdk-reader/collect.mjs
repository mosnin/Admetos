// Read only the installed public entry points. No source aliases or external docs service.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmdirSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("../../", import.meta.url));
const { build } = createRequire(join(root, "e2e/package.json"))("esbuild");
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const inventory = json(join(root, "docs/sdk/v1/api.json"));
const consumer = resolve(process.argv[2]);
const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });
assert.equal(ts.version, inventory.typescript, "Match the API inventory's TypeScript version");
const modules = [], files = [];
const packages = Object.keys(inventory.packages);
for (const name of packages) {
  const dir = join(consumer, "node_modules", name);
  const pkg = json(join(dir, "package.json"));
  const baseline = inventory.packages[name];
  assert.equal(pkg.name, name);
  assert.equal(pkg.version, baseline.version, "Reinstall the packed preview");
  const dist = join(dir, "dist");
  const names = readdirSync(dist).filter((file) => file.endsWith(".d.ts")).sort();
  assert.deepEqual(names, Object.keys(baseline.declarations).sort(), name);
  for (const file of names) files.push(join(dist, file));
  for (const [key, target] of Object.entries(pkg.exports).sort()) {
    const path = name + key.slice(1);
    modules.push({ path, name, file: join(dir, target.types), expected: baseline.exports[path] });
  }
}
const program = ts.createProgram(files, {
  noEmit: true, strict: true, skipLibCheck: true, module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022,
});
const checker = program.getTypeChecker();
for (const path of files) {
  const source = program.getSourceFile(path);
  const [packageName, file] = path.split(/node_modules[/\\]/).at(-1).replaceAll("\\", "/").split("/dist/");
  const actual = createHash("sha256").update(printer.printFile(source)).digest("hex");
  assert.equal(actual, inventory.packages[packageName].declarations[file], "Wrong declaration revision for " + path);
}

function describe(symbol) {
  const alias = Boolean(symbol.flags & ts.SymbolFlags.Alias);
  const target = alias ? checker.getAliasedSymbol(symbol) : symbol;
  const typed = !(target.flags & ts.SymbolFlags.Value) || (alias && Boolean(checker.getTypeOnlyAliasDeclaration(symbol)));
  const name = symbol.getName();
  const docs = ts.displayPartsToString(target.getDocumentationComment(checker));
  const declarations = [];
  for (const node of target.getDeclarations() ?? []) {
    // External types (e.g. z from zod) keep their public import but aren't copied into the guide.
    const source = node.getSourceFile().fileName.replaceAll("\\", "/");
    if (!packages.some((p) => source.includes("/node_modules/" + p + "/dist/"))) continue;
    if (typed && ts.isVariableDeclaration(node) && target.getDeclarations().length > 1) continue;
    const text = ts.isVariableDeclaration(node) ? "export declare const " + node.getText() + ";" : node.getText();
    declarations.push(text);
  }
  const signature = declarations.length ? [...new Set(declarations)].join("\n\n")
    : symbol.getDeclarations()?.map((n) => ts.isExportSpecifier(n) ? n.parent.parent.getText() : n.getText()).join("\n");
  assert(signature && !signature.includes(consumer) && !signature.includes(root), "Unresolved signature " + name);
  return { name, typed, docs: declarations.length ? docs : "", signature };
}

const result = {};
for (const entry of modules) {
  const module = checker.getSymbolAtLocation(program.getSourceFile(entry.file));
  const symbols = checker.getExportsOfModule(module);
  symbols.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  assert.deepEqual(symbols.map((s) => s.name), entry.expected, "Different public exports " + entry.path);
  result[entry.path] = symbols.map(describe);
}
assert.equal(modules.length, Object.values(inventory.packages).reduce((n, pkg) => n + Object.keys(pkg.exports).length, 0));
async function portable(globalName, contents) {
  const bundle = await build({
    stdin: { contents, resolveDir: consumer }, globalName,
    platform: "browser", format: "iife", target: "es2022", legalComments: "inline",
    bundle: true, minify: true, write: false, metafile: true,
  });
  const output = Object.values(bundle.metafile.outputs)[0];
  assert.equal(output.imports.length, 0);
  for (const path of Object.keys(output.inputs)) {
    assert(path === "<stdin>" || path.replaceAll("\\", "/").includes("/node_modules/@admetos/"), "Unexpected placement dependency");
  }
  const source = bundle.outputFiles[0].text;
  assert(bundle.outputFiles[0].contents.length <= 16 * 1024 && !source.includes("</script"), globalName);
  return source;
}
const bundleText = [
  await portable("Placement", 'export * from "@admetos/sdk/geometry";export * from "@admetos/sdk/capacity";export { reviewLayoutHistory } from "@admetos/sdk/layouts";'),
  await portable("GateDemand", 'export { planGateBatch, planGatePair, verifyGateConflict } from "@admetos/sdk/fleet";'),
  await portable("Pressure", 'export { measureAdmission } from "@admetos/sdk/metrics";'),
  await portable("Intervals", 'export { rangeSurvey, rangeDirectory, indexRangeLoads } from "@admetos/sdk/ranges";'),
].join("\n");
const installed = createRequire(join(consumer, "package.json"));
const load = path => import(pathToFileURL(installed.resolve(path)));
const { RESERVED_APP_IDS: reserved } = await load("@admetos/contracts");
const { SLUG_PATTERN_SOURCE: pattern, MAX_SLUG_LENGTH: max } = await load("@admetos/contracts/placement");
// A preview shows this build's generated file count. Archived install trials
// measure specific older builds and can include fewer example programs.
const portableFiles = {};
const work = mkdtempSync(join(tmpdir(), "admetos-guide-"));
try {
  const creator = join(consumer, "..", "create.mjs");
  for (const template of ["read", "notes"]) {
    const plan = JSON.parse(execFileSync(process.execPath, [
      creator, join(work, "team-reports"), "--template", template, "--dry-run", "--json",
    ], { encoding: "utf8" }));
    assert.equal(plan.kind, "planned");
    assert.equal(plan.mode, "portable");
    assert.equal(plan.template, template);
    assert.equal(plan.sdkVersion, inventory.packages["@admetos/sdk"].version);
    portableFiles[template] = plan.files.length;
  }
} finally {
  rmdirSync(work);
}
console.log(JSON.stringify({ api: result, bundle: bundleText, project: {reserved, pattern, max, portableFiles}, version: inventory.packages["@admetos/sdk"].version }));
