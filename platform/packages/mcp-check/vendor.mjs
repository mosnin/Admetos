#!/usr/bin/env node
// Writes the MCP check harness into another repository, with a header naming
// where it came from, so a copy can be compared with its source by hash.
//
//   node platform/packages/mcp-check/vendor.mjs <destination.ts> [--check]
//
// The copy is src/index.ts as committed at HEAD (never uncommitted work).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const dest = args.find((a) => !a.startsWith("--"));
if (!dest) {
  console.error("usage: node platform/packages/mcp-check/vendor.mjs <destination.ts> [--check]");
  process.exit(2);
}
const repo = execFileSync("git", ["-C", here, "rev-parse", "--show-toplevel"]).toString().trim();
const commit = execFileSync("git", ["-C", repo, "rev-parse", "HEAD"]).toString().trim();
const path = relative(repo, join(here, "src/index.ts"));
const body = execFileSync("git", ["-C", repo, "show", `${commit}:${path}`]).toString("utf8");
const hash = createHash("sha256").update(body).digest("hex");
const text = [
  "// Vendored from the Admetos repository (https://github.com/mosnin/Admetos), Apache-2.0:",
  `// ${path} at ${commit}. Do not edit here; change the source and vendor it again`,
  `// (platform/docs/testing/mcp.md). content-sha256: ${hash}`,
  body,
].join("\n");
if (args.includes("--check")) {
  const current = existsSync(dest) ? readFileSync(dest, "utf8") : "";
  const ok = current.split("\n").slice(3).join("\n") === body;
  console.log(ok ? `${dest} matches ${path} at ${commit}` : `${dest} differs from ${path} at ${commit}`);
  process.exit(ok ? 0 : 1);
}
writeFileSync(dest, text);
console.log(`wrote ${dest} from ${path} at ${commit}`);
