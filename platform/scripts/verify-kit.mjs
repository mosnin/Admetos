// Local integrity check, not an attestation. Obtain the archive from a trusted source.
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const root = fileURLToPath(new URL(".", import.meta.url));
const inventory = join(root, "SHA256SUMS");
const files = ["README.md", "verify.mjs"];
for (const part of ["architecture", "checks", "field-notes", "packs", "schemas"]) {
  const visit = (dir) => {
    for (const name of readdirSync(join(root, dir)).sort()) {
      if (dir === "field-notes" && ["node_modules", "dist"].includes(name)) continue;
      const rel = dir + "/" + name;
      const info = lstatSync(join(root, rel));
      if (info.isDirectory()) visit(rel);
      else {
        assert(info.isFile() && !/[\r\n]/.test(name), "Expected regular kit files");
        files.push(rel);
      }
    }
  };
  visit(part);
}
const text = files.sort().map((file) => {
  const data = readFileSync(resolve(root, file));
  return createHash("sha256").update(data).digest("hex") + "  " + file + "\n";
}).join("");
if (process.argv[2] === "--record") writeFileSync(inventory, text, { flag: "wx" });
else {
  assert(readFileSync(inventory, "utf8") === text, "Kit differs from its inventory");
  console.log("Verified", files.length, "kit files");
}
