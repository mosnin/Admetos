// Local CPU and retained heap measurements. Use node --expose-gc on a disposable host.
// Pass an installed consumer. Add --baseline only for the unmodified 1.23 control.
import { createRequire } from "node:module";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const base = resolve(process.argv[2]);
const file = createRequire(join(base, "package.json")).resolve("@admetos/sdk/ratelimit");
assert(file.startsWith(base + sep));
const { TokenBuckets } = await import(pathToFileURL(file));
assert.equal(typeof globalThis.gc, "function", "Use node --expose-gc");
const baseline = process.argv[3] === "--baseline";
assert.equal(process.argv.length, baseline ? 4 : 3);
const origin = Date.UTC(2026, 11, 27);
const keys = (label, i, n) =>
  Array.from({ length: n }, (_, k) => ({ key: label + "." + (i + k), max: 2, windowSeconds: 120 }));
const retained = () => {
  gc();
  gc();
  return process.memoryUsage().heapUsed;
};

function scenario(capacity, extended = false) {
  const prior = retained();
  const index = capacity === 50_000 ? new TokenBuckets() : new TokenBuckets(capacity);
  let peak = 0;
  const run = (name, count, at, generate) => {
    let accepted = 0,
      first = null,
      last = null;
    const cpu = process.cpuUsage();
    for (let i = 0; i < count; i++) {
      const r = index.take(generate(i), at);
      if (r.ok) accepted++;
      else {
        first ??= r.retryAfterSeconds;
        last = r.retryAfterSeconds;
      }
      peak = Math.max(peak, index.size);
    }
    const { user, system } = process.cpuUsage(cpu);
    return { name, count, accepted, first, last, places: index.size, cpuMicros: user + system };
  };
  const fill = run("fill", capacity / 8, origin, (i) => keys("known", 8 * i, 8));
  const heap = retained() - prior;
  const hot = run("known", Math.min(512, capacity / 2), origin, (i) => keys("known", 2 * i, 2));
  const blocked = run("new", 1024, origin, (i) => keys("ask", 2 * i, 2));
  const phases = [fill, hot, blocked];
  if (!baseline) {
    assert.equal(hot.accepted, hot.count);
    assert.equal(blocked.accepted, 0);
    assert.equal(blocked.first, hot.count * 2 === capacity ? 120 : 60);
    assert.equal(blocked.last, blocked.first);
    if (extended) {
      phases.push(run("full", 1_000_000, origin, (i) => keys("more", 2 * i, 2)));
      assert.equal(phases.at(-1).accepted, 0);
    }
  }
  const replace = run("replace", capacity / 8, origin + 120_000, (i) => keys("replacement", 8 * i, 8));
  phases.push(replace);
  assert.equal(replace.accepted, replace.count);
  if (!baseline) {
    assert.equal(peak, capacity);
    assert.equal(replace.places, capacity);
  }
  index.sweep(origin + 180_000);
  assert.equal(index.size, 0);
  return { capacity, heap, peak, phases };
}

scenario(256); // warm JS execution
const rows = [];
for (let trial = 0; trial < 3; trial++)
  for (const n of [8, 256, 4096, 50_000]) rows.push(scenario(n, trial === 2 && n === 50_000));
console.log(
  JSON.stringify(
    { format: 1, runtime: process.version, baseline, rows, peakRSSKiB: process.resourceUsage().maxRSS },
    null,
    2
  )
);
