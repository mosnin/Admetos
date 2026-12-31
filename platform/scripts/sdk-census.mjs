// Run the original placement experiment unchanged beside the installed packages.
// Resolve everything locally. These synthetic identities never reach a service.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { endianness, tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const [consumer, mode, ...extra] = process.argv.slice(2);
const usage = "Usage: node sdk-census.mjs <installed project> [--billion]";
if (consumer === "--help") {
  console.log(usage);
  console.log(
    "Compare six small runs to the retained census. --billion adds one billion local placements and needs more time and memory."
  );
  process.exit(0);
}
if (!consumer || consumer.startsWith("-") || (mode !== undefined && mode !== "--billion") || extra.length) {
  console.error(usage);
  process.exit(2);
}
assert.equal(endianness(), "LE", "Stored counters are little-endian uint32 values");
const here = dirname(fileURLToPath(import.meta.url));
const inKit = existsSync(join(here, "geometry.mjs"));
const benchmark = join(here, inKit ? "geometry.mjs" : "../packages/sdk/bench/geometry.mjs");
const archive = join(here, inKit ? "../architecture" : "../docs/sdk/v1", "evidence/geometry-linux-x64.json");
const expected = JSON.parse(readFileSync(archive, "utf8"));
const root = realpathSync(resolve(consumer));
const modules = join(root, "node_modules");
const entry = createRequire(join(root, "package.json")).resolve("@admetos/sdk/geometry");
assert(entry.startsWith(modules + sep), "Install the project locally before running the census");
const folder = mkdtempSync(join(tmpdir(), "sdk-census-"));

try {
  const file = join(folder, "geometry.mjs");
  copyFileSync(benchmark, file);
  symlinkSync(modules, join(folder, "node_modules"), process.platform === "win32" ? "junction" : "dir");
  assert.equal(createRequire(file).resolve("@admetos/sdk/geometry"), entry);
  const raw = execFileSync(process.execPath, [file, ...(mode ? [mode] : [])], {
    cwd: folder,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  const report = JSON.parse(raw);
  for (const field of ["experiment", "homeBits", "layout", "split"]) assert.deepEqual(report[field], expected[field]);
  const rows = expected.rows.filter((r) => mode || r.users < 1_000_000_000);
  assert.equal(rows.length, mode ? 7 : 6);
  assert.equal(report.rows.length, rows.length);
  const stable = ({ elapsedMs, peakRssKiB, ...rest }) => rest;
  rows.forEach((row, i) => {
    assert.deepEqual(stable(report.rows[i]), stable(row), "Mismatch for " + row.mode + " at " + row.users);
  });
  console.error("Verified", rows.length, "placement runs including the group histograms and split membership.");
  process.stdout.write(raw);
} finally {
  rmSync(folder, { recursive: true, force: true });
}
