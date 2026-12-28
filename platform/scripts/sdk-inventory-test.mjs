// Exercise a synthetic kit so release checks never need to install or execute a project.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cwd = mkdtempSync(join(tmpdir(), "admetos kit "));
const name = rel => join(cwd, rel);
let checks = 0;
const run = (pass, ...args) => {
  const result = spawnSync(process.execPath, ["verify.mjs", ...args], { cwd, encoding: "utf8", timeout: 15_000 });
  if (result.error) throw result.error;
  assert.equal(result.status, pass ? 0 : 1, result.stderr);
  if (!pass) assert.match(result.stderr, /AssertionError/);
  checks++;
};
try {
  copyFileSync(new URL("./verify-kit.mjs", import.meta.url), name("verify.mjs"));
  for (const dir of ["architecture", "checks", "field-notes", "job-desk", "packs", "python", "schemas"]) {
    mkdirSync(name(dir));
    writeFileSync(name(dir + "/test.txt"), "fixture");
  }
  for (const file of ["create.mjs", "README.md"]) writeFileSync(name(file), "fixture");
  run(true, "--record");
  run(true, "--clean");
  run(true);
  run(false, "--cleen");
  writeFileSync(name(".npmrc"), "fixture");
  run(false);
  rmSync(name(".npmrc"));
  mkdirSync(name("field-notes/node_modules"));
  run(false, "--clean");
  run(true);
  rmSync(name("field-notes/node_modules"), { recursive: true });
  mkdirSync(name("job-desk/.admetos"));
  writeFileSync(name("job-desk/.admetos/contract.v1.json"), "{}");
  run(false, "--clean");
  run(true);
  rmSync(name("job-desk/.admetos"), { recursive: true });
  if (process.platform !== "win32") {
    // The link targets are fixture-owned and byte-identical.
    symlinkSync("../architecture", name("field-notes/dist"), "dir");
    run(false);
    rmSync(name("field-notes/dist"));
    for (const rel of ["README.md", "schemas", "SHA256SUMS"]) {
      const other = cwd + "-held";
      renameSync(name(rel), other);
      try {
        symlinkSync(other, name(rel), rel === "schemas" ? "dir" : "file");
        run(false, "--clean");
      } finally {
        rmSync(name(rel), { force: true });
        renameSync(other, name(rel));
      }
    }
  }
  run(true, "--clean");
  writeFileSync(name("python/test.txt"), "changed");
  run(false);
  console.log("Kit inventory checks:", checks);
} finally {
  rmSync(cwd, { force: true, recursive: true });
}
