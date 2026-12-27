// Simulated full counter states. No API calls, timers, tokens or hosted traffic.
import { createRequire } from "node:module";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
const root = resolve(process.argv[2]);
const file = createRequire(join(root, "package.json")).resolve("@admetos/sdk/ratelimit");
assert(file.startsWith(root + sep));
const { TokenBuckets } = await import(pathToFileURL(file));
const sizes = [1, 300, 301, 600, 601, 4096, 1_000_000];
const shapes = ["one", "spread", "skew", "shared"];
function schedule(shape, n) {
  const buckets = new TokenBuckets(),
    counter = new TokenBuckets(),
    scopes = new Map();
  let jobs = 0,
    burst = 0,
    finish = 0,
    guard = null,
    totalTime = 0;
  const actor = (org, app) => {
    const key = org * 8 + app;
    let limits = scopes.get(key);
    if (!limits) {
      limits = [
        { key: "app." + key, max: 300, windowSeconds: 60 },
        { key: "org." + org, max: 600, windowSeconds: 60 },
      ];
      scopes.set(key, limits);
    }
    return limits;
  };
  const admit = (limits, now) => {
    assert(now >= finish);
    // A separate copy of the same prefix tests a single early arrival.
    // Its refusal terminates that control. No request is retried.
    if (!guard) {
      if (now === 0) assert(counter.take(limits, 0).ok);
      else {
        const former = counter.take(limits, now - 1);
        assert.equal(former.ok, false);
        guard = { at: now - 1, ...former };
      }
    }
    const result = buckets.take(limits, now);
    assert(result.ok);
    if (now === 0) burst++;
    jobs++;
    finish = now;
    totalTime += now;
  };
  if (shape === "one" || shape === "shared") {
    const m = shape === "one" ? 1 : 8;
    const initial = m === 1 ? 300 : 600;
    for (let i = 0; i < n; i++) admit(actor(0, i % m), Math.max(0, i - initial + 1) * (60000 / initial));
  } else {
    const spare = shape === "skew" ? 1 : 0;
    const width = 4096 - spare;
    const other = spare ? Math.floor(n / 2) : n;
    // For these inputs every distributed pair and workspace can start immediately.
    for (let i = 0; i < other; i++) admit(actor(spare + (i % width), Math.floor(i / width) % 8), 0);
    for (let i = 0; i < n - other; i++) admit(actor(0, 0), Math.max(0, i - 299) * 200);
  }
  assert.equal(jobs, n);
  return { shape, jobs, burst, finish, totalTime, guard, pairs: scopes.size, keys: buckets.size };
}
const runs = shapes.flatMap((shape) => sizes.map((n) => schedule(shape, n)));
console.log(JSON.stringify({ format: 1, runtime: process.version, units: "ms", runs }, null, 2));
