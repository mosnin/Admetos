// Copy beside an installed @admetos/sdk, or use scripts/sdk-geometry.sh.
// A streaming placement experiment. It makes zero service calls.
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { isMainThread, parentPort, workerData, Worker } from "node:worker_threads";
import { geometry, HOME_BITS, homeOf } from "@admetos/sdk/geometry";

const depth = 12;
const cells = 2 ** depth;
const cut = geometry({ geometryVersion: 1, revision: 1, depth, splits: [] });
const first = "0".repeat(depth);
const changed = cut.split(first);
const reversed = changed.merge(first);

function sample({ start, end, mode, full }) {
  const counts = new Uint32Array(full ? 2 ** HOME_BITS : cells);
  let reassigned = 0;
  let modulo = 0;
  for (let i = start; i < end; i++) {
    const org = mode === "dispersed" ? "org_" + i : "org_example1";
    const urn = "urn:admetos:demo:profile:" + (mode === "hot" ? 0 : i);
    const home = homeOf(org, urn);
    const cell = home >>> (HOME_BITS - depth);
    counts[full ? home : cell]++;
    if (home % cells !== home % (cells + 1)) modulo++;
    // All users go through homeOf. Cross-check complete routes on a systematic
    // subsample and every member of the changing cell, including the inverse.
    if (cell === 0 || i % 997 === 0) {
      const before = cut.route(org, urn);
      const after = changed.route(org, urn);
      const restored = reversed.route(org, urn);
      assert.equal(before.home, home);
      assert.equal(after.home, home);
      assert.equal(restored.home, home);
      assert.equal(parseInt(before.cell, 2), cell);
      assert.equal(before.cell, restored.cell);
      if (cell === 0) {
        assert.equal(after.cell.slice(0, -1), first);
        reassigned++;
      } else {
        assert.equal(before.cell, after.cell);
      }
    }
    if (i > start && (i - start) % 50_000_000 === 0) {
      console.error("shard", start, "processed", i - start);
    }
  }
  return { counts, reassigned, modulo };
}

function partition(work) {
  return new Promise((resolve, reject) => {
    const thread = new Worker(new URL(import.meta.url), { workerData: work });
    thread.once("error", reject);
    thread.once("message", resolve);
    thread.once("exit", (code) => reject(new Error("worker exited without a result: " + code)));
  });
}

function summary(hist) {
  let min = Infinity, max = 0, empty = 0, sum = 0, squares = 0;
  for (const n of hist) {
    min = Math.min(n, min);
    max = Math.max(n, max);
    if (n === 0) empty++;
    sum += n;
    squares += n * n;
  }
  const mean = sum / hist.length;
  const stdev = Math.sqrt(Math.max(0, squares / hist.length - mean ** 2));
  const digest = createHash("sha256").update(hist).digest("hex");
  return { buckets: hist.length, sum, empty, min, max, mean, stdev, digest };
}

async function run(users, mode, parts, full) {
  const t = performance.now();
  const ranges = Array.from({ length: parts }, (_, i) => ({
    start: Math.floor(i * users / parts), end: Math.floor((i + 1) * users / parts), mode, full,
  }));
  const batches = parts === 1 ? [sample(ranges[0])] : await Promise.all(ranges.map(partition));
  const [result, ...rest] = batches;
  for (const batch of rest) {
    result.reassigned += batch.reassigned;
    result.modulo += batch.modulo;
    for (let i = 0; i < batch.counts.length; i++) result.counts[i] += batch.counts[i];
  }
  const { counts, reassigned, modulo } = result;
  let groups = counts;
  if (full) {
    groups = new Uint32Array(cells);
    for (let i = 0; i < counts.length; i++) groups[i >>> (HOME_BITS - depth)] += counts[i];
  }
  const before = summary(groups);
  assert.equal(before.sum, users);
  assert.equal(groups[0], reassigned);
  if (mode === "hot") assert.equal(before.max, users);
  else if (before.mean >= 1000) assert(before.max < 2 * before.mean);
  const homes = full ? summary(counts) : undefined;
  console.error("measured", users, mode, parts);
  return { users, mode, parts, before, homes, prefixChanges: reassigned, moduloChanges: modulo,
    workspaceOnlyPeak: mode === "dispersed" ? undefined : users,
    elapsedMs: Math.round(performance.now() - t), peakRssKiB: process.resourceUsage().maxRSS };
}

if (!isMainThread) {
  const result = sample(workerData);
  parentPort.postMessage(result, [result.counts.buffer]);
} else {
  const full = process.argv.includes("--billion");
  const rows = [];
  for (const n of [5, 1000, 1_000_000]) rows.push(await run(n, "team", 1, false));
  const parallel = await run(1_000_000, "team", 3, false);
  assert.deepEqual(parallel.before, rows.at(-1).before);
  rows.push(parallel, await run(1_000_000, "dispersed", 2, false), await run(100_000, "hot", 1, false));
  if (full) rows.push(await run(1_000_000_000, "team", 3, true));
  console.log(JSON.stringify({ experiment: 1, node: process.version, arch: process.arch, platform: process.platform,
    homeBits: HOME_BITS, layout: cut.layout, split: first, rows }, null, 2));
}
