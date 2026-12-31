// A census of unassigned units. No servers, networks or real tenants are involved.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { resolve, sep, join } from "node:path";
import { pathToFileURL } from "node:url";

const project = resolve(process.argv[2]);
const local = createRequire(join(project, "package.json"));
function installed(name) {
  const file = local.resolve("@admetos/sdk/" + name);
  assert(file.startsWith(project + sep));
  return import(pathToFileURL(file).href);
}
const { reviewGateDemand } = await installed("fleet");
const { homeOf } = await installed("geometry");
const billion = process.argv[3] === "--billion";
assert(process.argv.length === 3 || (process.argv.length === 4 && billion));
const n = billion ? 1e9 : 1e6;
const groups = new Uint32Array(4096);
const config = {
  copies: 1024, unavailable: 24, limits: { total: 1e6, perWorkspace: 1000, perCell: 244 },
  expected: { rows: n, total: n, identified: n, placed: n },
  layout: { geometryVersion: 1, revision: 1, depth: 12, splits: [] },
};

function* placements() {
  let i = 0;
  for (let j = 0; j < n; j++) {
    if (j && j % 50_000_000 === 0) console.error("visited", j);
    // Visit every valid decimal spelling once, in ascending workspace order.
    const orgId = "org_" + i;
    const home = homeOf(orgId, "urn:admetos:demo:profile:" + i);
    groups[home >>> 12] += 1;
    yield { orgId, home, count: 1 };
    if (i && i * 10 < n) i *= 10;
    else {
      while (i % 10 === 9 || i + 1 === n) i = Math.floor(i / 10);
      i++;
    }
  }
}

const started = performance.now();
const review = reviewGateDemand(config, placements());
const elapsedMs = performance.now() - started;
assert.deepEqual(review.peak, { total: n, perWorkspace: 1, perCell: Math.max(...groups) });
assert.equal(groups.reduce((a, b) => a+b), n);
const bytes = Buffer.alloc(4 * groups.length);
groups.forEach((count, i) => bytes.writeUInt32LE(count, 4 * i));
const outcome = {
  histogram: createHash("sha256").update(bytes).digest("hex"),
  smallest: Math.min(...groups), largest: Math.max(...groups), empty: groups.filter(x => !x).length, review,
};
console.log(JSON.stringify({ experiment: 1, node: process.version, platform: process.platform, arch: process.arch,
  config, outcome, observed: { elapsedMs, rssKiB: process.resourceUsage().maxRSS } }, null, 2));
