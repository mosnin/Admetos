// Compile the actual TypeScript examples against one private, installed consumer.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

export async function runBlocks(name, count, example) {
  const root = resolve(process.argv[2]);
  const resolveLocal = createRequire(join(root, "package.json")).resolve;
  function module(name) {
    const path = resolveLocal(name);
    assert(path.startsWith(root + sep));
    return path;
  }
  const imported = (file) => import(pathToFileURL(file));
  const temporary = mkdtempSync(join(tmpdir(), "sdk-guide-"));

  try {
    const layout = ["../docs/sdk/v1/" + name + ".md", "../architecture/" + name + ".md"].map(
      (s) => new URL(s, import.meta.url)
    );
    const source = readFileSync(
      layout.find((u) => existsSync(u)),
      "utf8"
    );
    const modules = [...source.matchAll(/^\x60{3}ts\r?\n([\s\S]+?)^\x60{3}\r?$/gm)].map((m) => m[1]);
    assert.equal(modules.length, count);
    const files = join(temporary, "src");
    mkdirSync(files);
    symlinkSync(
      join(root, "node_modules"),
      join(temporary, "node_modules"),
      process.platform === "win32" ? "junction" : "dir"
    );
    writeFileSync(join(temporary, "package.json"), '{"private":true,"type":"module"}');
    copyFileSync(join(root, "tsconfig.json"), join(temporary, "tsconfig.json"));
    modules.forEach((block, i) => writeFileSync(join(files, i + ".ts"), block));
    execFileSync(process.execPath, [module("typescript/bin/tsc"), "-p", "."], { cwd: temporary, stdio: "inherit" });

    const output = (file) => imported(join(temporary, "dist", file + ".js"));
    await example(output, (specifier) => imported(module(specifier)));
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
