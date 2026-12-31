// Inspect the published TypeScript interface, not workspace-only source imports.
// Run after pnpm build:packages. --write is an explicit reviewable baseline update.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import ts from "typescript";

const root = fileURLToPath(new URL("../", import.meta.url));
const path = join(root, "docs/sdk/v1/api.json");
const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });
const modules = ["contracts", "sdk", "conformance"].map((part) => {
  const dir = join(root, "packages", part);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const files = readdirSync(join(dir, "dist")).filter((name) => name.endsWith(".d.ts")).sort();
  assert(files.length, "Build " + pkg.name + " before checking the API");
  assert.deepEqual(Object.keys(pkg.exports).sort(), Object.keys(pkg.publishConfig.exports).sort());
  return { pkg, dir, files };
});
assert.equal(new Set(modules.map(({ pkg }) => pkg.version)).size, 1, "Publish the three packages at the same version");
const program = ts.createProgram(modules.flatMap(({ dir, files }) => files.map((f) => join(dir, "dist", f))), {
  noEmit: true, strict: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext,
});
const checker = program.getTypeChecker();
const snapshot = { inventoryVersion: 1, typescript: ts.version, packages: {} };
let paths = 0;

for (const { pkg, dir, files } of modules) {
  const exports = {};
  const declarations = {};
  for (const [subpath, published] of Object.entries(pkg.publishConfig.exports).sort()) {
    const name = pkg.name + subpath.slice(1);
    assert(existsSync(join(dir, published.default)), "Missing runtime " + name);
    const file = program.getSourceFile(join(dir, published.types));
    assert(file, "Missing declarations for " + name);
    const symbol = checker.getSymbolAtLocation(file);
    assert(symbol, "Missing module " + name);
    const names = checker.getExportsOfModule(symbol).map((item) => item.getName()).sort();
    assert(names.length, "Empty module " + name);
    exports[name] = names;
    paths++;
  }
  // Include the declarations imported transitively, including supporting
  // types behind barrel files. A changed digest requests review, not a
  // conclusion that a compatible addition is a breaking change.
  for (const name of files) {
    const source = program.getSourceFile(join(dir, "dist", name));
    const normalized = printer.printFile(source);
    assert(!normalized.includes(root), "Declaration contains a local path");
    declarations[name] = createHash("sha256").update(normalized).digest("hex");
  }
  const bin = pkg.publishConfig.bin ?? {};
  for (const file of Object.values(bin)) assert(existsSync(join(dir, file)), "Missing binary " + file);
  snapshot.packages[pkg.name] = { version: pkg.version, exports, bin, declarations };
}

const body = JSON.stringify(snapshot, null, 2) + "\n";
if (process.argv.includes("--write")) {
  writeFileSync(path, body);
  console.log("Recorded", paths, "public entry points");
} else {
  const before = readFileSync(path, "utf8");
  if (before !== body) {
    const old = JSON.parse(before);
    for (const [key, pkg] of Object.entries(old.packages)) {
      const current = snapshot.packages[key];
      for (const [entry, names] of Object.entries(pkg.exports)) {
        const removed = names.filter((n) => !current?.exports[entry]?.includes(n));
        if (removed.length) console.error("Removed from", entry, removed.join(", "));
      }
      for (const [file, digest] of Object.entries(pkg.declarations)) {
        if (current?.declarations[file] !== digest) console.error("Review declaration", key, file);
      }
    }
    throw new Error("API inventory changed. Review compatibility and migration notes before running node scripts/sdk-api.mjs --write.");
  }
  console.log("Verified", paths, "public entry points and all declaration digests");
}
