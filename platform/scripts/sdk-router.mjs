// Run on an otherwise idle core with node --expose-gc. Use trusted installed
// baseline and candidate projects, never source aliases. The output excludes
// the cost of installation, record placement, IO and serving an application.
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

if (process.argv.length !== 4 || !global.gc) {
  throw Error("node --expose-gc scripts/sdk-router.mjs <prior field-notes> <candidate field-notes>");
}
const digest = (data) => createHash("sha256").update(data).digest("hex");
async function load(root) {
  const dir = resolve(root);
  const require = createRequire(join(dir, "package.json"));
  const module = require.resolve("@admetos/sdk/geometry");
  assert.equal(module, join(dir, "node_modules/@admetos/sdk/dist/geometry.js"));
  const placement = require.resolve("@admetos/contracts/placement");
  return {
    api: await import(pathToFileURL(module).href),
    sources: { geometry: digest(readFileSync(module)), placement: digest(readFileSync(placement)) },
  };
}
const [prior, current] = await Promise.all(process.argv.slice(2).map(load));
assert.equal(prior.sources.placement, current.sources.placement);
assert.equal(prior.api.homeOf.toString(), current.api.homeOf.toString());
assert.notEqual(prior.sources.geometry, current.sources.geometry);
const range = JSON.parse(readFileSync(new URL("../docs/sdk/v1/evidence/workload-ranges.json", import.meta.url)));
const joint = [];
for (let i = 0; i < 4096; i++) {
  const n = range.population[2*i] + range.population[2*i+1];
  const w = n + 8990 * (range.popular[2*i] + range.popular[2*i+1]);
  if (n > 244300 || w > 2500000) joint.push(i.toString(2).padStart(12,"0"));
}
assert.equal(joint.length, 2405);
const layout = (depth, splits = []) => ({ geometryVersion: 1, revision: 3, depth, splits });
const shapes = {
  root: layout(0), uniform: layout(12), joint: layout(12, joint), singleton: layout(24),
  chain: layout(0, Array.from({ length: 24 }, (_, i) => "0".repeat(i))),
};
const space = 1 << 24, draws = 1 << 18, rounds = 8;
const configurations = {}, comparisons = {};
const routers = new Map();
const time = () => process.hrtime.bigint();
const elapsed = (t) => Number(time() - t);
const median = (values) => {
  const ordered = [...values].sort((a,b) => a-b);
  return (ordered[(ordered.length-1) >>> 1] + ordered[ordered.length >>> 1]) / 2;
};

// First build per shape in a single process. Imported code is already loaded.
for (const [name, input] of Object.entries(shapes)) {
  const firstNs = [], pair = [];
  for (const { api } of [prior, current]) {
    const t = time();
    const router = api.geometry(input);
    firstNs.push(elapsed(t));
    pair.push(router);
  }
  routers.set(name, pair);
  configurations[name] = { depth: input.depth, splits: input.splits.length, firstNs };
}

for (const [name, pair] of routers) {
  const [a, b] = pair;
  assert.deepEqual(a.layout, b.layout);
  assert.equal(a.cellCount, b.cellCount);
  for (let i = 0; i < 256; i++) {
    const args = ["org_example1", "urn:admetos:demo:profile:" + i];
    assert.deepEqual(a.route(...args), b.route(...args));
  }
  let count = name === "root" ? 1 : space, total = 0, changed = 0, last;
  for (let h = 0; h < count; h++) {
    const x = a.cell(h), y = b.cell(h);
    if (x !== y) throw Error("Routing mismatch " + name + " at " + h);
    total += x.length;
    if (x !== last) {
      changed++;
      last = x;
      assert(h.toString(2).padStart(24,"0").startsWith(x));
    }
  }
  assert.equal(changed, a.cellCount);
  comparisons[name] = { count, bits: total, leaves: changed };
  console.error("Verified", count, name, count === 1 ? "coordinate" : "coordinates");
}

// Estimate per-instance residency with the shared spelling dictionary already
// populated. Include typed-array backing storage. V8 heap estimates can be noisy.
function footprint() {
  global.gc();
  const m = process.memoryUsage();
  return m.heapUsed + m.arrayBuffers;
}
let keep;
for (const [key, input] of Object.entries(shapes)) {
  const copies = key === "joint" ? 96 : 4096;
  const retained = [], buildNs = [];
  for (const { api } of [prior, current]) {
    const estimates = [], construction = [];
    for (let trial = 0; trial < 3; trial++) {
      keep = null;
      const start = footprint(), t = time();
      keep = Array.from({ length: copies }, () => api.geometry(input));
      construction.push(elapsed(t)/copies);
      estimates.push((footprint()-start)/copies);
      assert.equal(keep.at(-1).cellCount, 2 ** input.depth + input.splits.length);
    }
    retained.push(estimates);
    buildNs.push(construction);
  }
  keep = null;
  Object.assign(configurations[key], { copies, retained, buildNs });
}

function walk(cell, start, stride) {
  let check = 0;
  for (let i = 0; i < draws; i++) {
    const home = (start + Math.imul(i, stride)) & (space-1);
    const p = cell(home);
    // Consume output in both versions. Exact string equivalence was checked above.
    check = (Math.imul(check, 257) + 5*p.length + (p.charCodeAt(p.length-1) | 0)) | 0;
  }
  return check;
}
const trials = [];
for (const [shape, mode] of [
  ["root", "dispersed"], ["uniform", "dispersed"], ["joint", "sequential"],
  ["joint", "dispersed"], ["joint", "concentrated"], ["singleton", "dispersed"], ["chain", "concentrated"],
]) {
  const pair = routers.get(shape);
  const start = mode === "concentrated" ? 0 : 0x600000;
  const stride = mode === "concentrated" ? 0 : mode === "dispersed" ? 7777777 : 1;
  for (const router of pair) walk(router.cell, start, stride);
  const rows = [];
  for (let i = 0; i < rounds; i++) {
    const offset = stride ? (start + i * 0x200000) & (space - 1) : 0;
    const ns = [], checks = [];
    global.gc();
    for (const side of (i % 2 ? [1,0] : [0,1])) {
      const router = pair[side];
      const t = time();
      checks[side] = walk(router.cell, offset, stride);
      ns[side] = elapsed(t);
    }
    assert.equal(checks[0], checks[1]);
    rows.push({ first: i % 2, offset, ns, checksum: checks[0] });
  }
  const nsPerLookup = [0,1].map((k) => median(rows.map((r) => r.ns[k]))/draws);
  trials.push({ shape, mode, stride, rows, nsPerLookup, ratio: nsPerLookup[0] / nsPerLookup[1] });
}
console.log(JSON.stringify({
  experiment: 1, node: process.version, platform: process.platform, arch: process.arch,
  sources: [prior.sources, current.sources], draws, rounds, configurations, comparisons, trials,
}, null, 2));
