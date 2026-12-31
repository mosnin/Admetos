// Assemble the three public dependencies of a developer kit outside the workspace.
// No tarballs are committed to the repository or the published SDK packages.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

assert(process.argv.length === 3, "Pass a new vendor directory");
const dir = resolve(process.argv[2]);
const root = fileURLToPath(new URL("../", import.meta.url));
const lock = readFileSync(join(root, "pnpm-lock.yaml"), "utf8").replaceAll("\r\n", "\n");
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
mkdirSync(dir);
const lines = [
  "# Third-party packages in the local developer kit", "",
  "These are unmodified npm tarballs. Their SHA-512 integrity values match the source checkout’s pnpm lockfile.",
  "The development compiler includes its own third-party notices. The original licences are included inside each archive.", "",
];
for (const [name, from, license, file] of [
  ["jose", "packages/sdk", "MIT", "LICENSE.md"],
  ["zod", "packages/contracts", "MIT", "LICENSE"],
  ["typescript", ".", "Apache-2.0", "LICENSE.txt"],
]) {
  const source = join(root, from, "node_modules", name);
  const pkg = read(join(source, "package.json"));
  assert.equal(pkg.name, name);
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.equal(pkg.license, license);
  const spec = name + "@" + pkg.version;
  const archive = name + "-" + pkg.version + ".tgz";
  execFileSync("npm", ["pack", spec, "--ignore-scripts", "--silent"], { cwd: dir, stdio: "inherit" });
  const raw = readFileSync(join(dir, archive));
  const integrity = "sha512-" + createHash("sha512").update(raw).digest("base64");
  assert(lock.includes("\n  " + spec + ":\n    resolution: {integrity: " + integrity + "}\n"),
    "Mismatched archive or unrecognized lockfile for " + spec);
  renameSync(join(dir, archive), join(dir, name + ".tgz"));
  lines.push("## " + spec + " · " + license, "", "Archive `" + name + ".tgz`", "",
    "Integrity `" + integrity + "`", "", readFileSync(join(source, file), "utf8").trim(), "");
}
writeFileSync(join(dir, "NOTICE.md"), lines.join("\n"), { flag: "wx" });
