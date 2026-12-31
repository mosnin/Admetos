// Run against the installed preview. Synthetic identifiers only, no live effects.
// node scripts/sdk-ranges.mjs <kit>/field-notes [--billion] [--verify-all] [--workers=3]
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isMainThread, Worker, parentPort, workerData } from "node:worker_threads";
import { endianness } from "node:os";

const [project, ...args] = process.argv.slice(2);
assert(project && args.every(a => /^--(billion|verify-all|workers=[1-8])$/.test(a)), "Expected project and supported switches");
const require = createRequire(resolve(project, "package.json"));
const installed = (path) => import(pathToFileURL(require.resolve("@admetos/sdk/" + path)));
const { address, homeOf, HOME_BITS } = await installed("geometry");
const { rangeDirectory, rangeSurvey } = await installed("ranges");
const n = args.includes("--billion") ? 1_000_000_000 : 1_000_000;
const hot = n / 1000;
const workers = Number(args.find(a => a.startsWith("--workers="))?.split("=")[1] ?? (n === 1_000_000 ? 1 : 3));
const org = "org_example1", prefix = "urn:admetos:demo:profile:";
const width = 2 ** HOME_BITS, extra = 8990;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const digest = (data) => hash(JSON.stringify(data));
const weight = (i) => i < hot ? extra + 1 : 1;
const world = { appId: "demo", domain: "profiles", prefix: "", records: n };
assert.equal(endianness(), "LE");
assert.equal(width, 16_777_216);

function run({ stage, start, end, needed, partition }) {
  const all = stage === "homes" ? new Uint32Array(width) : undefined;
  const popular = all && start < hot ? new Uint32Array(width) : undefined;
  const selected = [];
  const directory = partition && rangeDirectory(partition);
  const assigned = directory && new Uint32Array(directory.size);
  for (let i = start; i < end; i++) {
    const name = prefix + i;
    if (directory) {
      // Recompute each complete address at the private writer lookup.
      assigned[directory.locate(address(org, name))]++;
    } else {
      const home = homeOf(org, name);
      if (all) {
        all[home]++;
        if (i < hot) popular[home]++;
      } else if (needed[home]) selected.push(i);
    }
    if (i > start && (i - start) % 50_000_000 === 0) console.error(stage, start, i - start);
  }
  const result = { all, popular, assigned, ids: Uint32Array.from(selected) };
  parentPort.postMessage(result, Object.values(result).filter(Boolean).map(x => x.buffer));
}

async function parallel(stage, data) {
  const from = performance.now();
  const tasks = Array.from({ length: workers }, (_, i) => new Promise((ok, fail) => {
    const w = new Worker(new URL(import.meta.url), { argv: [project, ...args], workerData: {
      stage, start: Math.floor(n*i/workers), end: Math.floor(n*(i+1)/workers), ...data,
    } });
    let value;
    w.on("message", out => { value = out; });
    w.on("error", fail);
    w.on("exit", code => { if (code || !value) fail(Error("Worker failed: " + code)); else ok(value); });
  }));
  const results = await Promise.all(tasks);
  const elapsedMs = Math.round(performance.now()-from);
  console.error(stage, "completed", elapsedMs, "ms");
  return { results, elapsedMs };
}

function sum(arrays) {
  const [head, ...tail] = arrays.filter(Boolean);
  for (const counts of tail) {
    assert.equal(head.length, counts.length);
    for (let i = 0; i < head.length; i++) head[i] += counts[i];
  }
  return head;
}
function describe(values) {
  return { min: Math.min(...values), max: Math.max(...values), total: values.reduce((a,b) => a+b, 0), digest: digest(values) };
}
function moved(old, fresh) {
  let a = 0, b = 0, overlap = 0;
  for (let i = 0; i < Math.min(old.length, fresh.length); i++) {
    overlap += Math.max(0, Math.min(a + old[i], b + fresh[i]) - Math.max(a,b));
    a += old[i]; b += fresh[i];
  }
  return n - overlap;
}

async function experiment() {
  const { results, elapsedMs: countMs } = await parallel("homes");
  const all = sum(results.map(r => r.all)), popular = sum(results.map(r => r.popular));
  const histogram = hash(all), popularHistogram = hash(popular);
  if (n === 1_000_000_000) assert.equal(histogram, "6078b9e0cc5c52f998f4cd1e43c885534bec5b7eb0dd9b32d18d31e3229669b0");
  const prefixCounts = new Array(4096).fill(0), prefixDemand = prefixCounts.slice();
  let peak = 0, active = 0;
  for (let i=0; i<width; i++) {
    if (all[i] > all[peak]) peak = i;
    if (all[i]) active++;
    prefixCounts[i>>>12] += all[i];
    prefixDemand[i>>>12] += all[i] + popular[i]*extra;
  }
  assert.equal(describe(prefixCounts).total, n);
  assert.equal(describe(prefixDemand).total, n + hot*extra);
  function* homes(weighted) {
    for (let home=0; home<width; home++) {
      const records = all[home];
      if (records) yield { home, records, units: records + (weighted ? popular[home]*extra : 0) };
    }
  }

  const needed = new Uint8Array(new SharedArrayBuffer(width));
  needed[peak] = 1;
  const start = performance.now();
  const jobs = [[1,false], [4096,false], [4097,false], [4096,true]].map(([groups,weighted]) => {
    const sample = { ...world, snapshot: weighted ? "weighted" : "count", units: n + (weighted ? hot*extra : 0) };
    const scan = rangeSurvey(sample, groups, homes(weighted));
    for (const row of scan.detail) needed[row.home] = 1;
    return { groups, weighted, sample, scan };
  });
  const surveyMs = Math.round(performance.now()-start);

  const { results: rows, elapsedMs: detailMs } = await parallel("detail", { needed });
  const buckets = new Map();
  for (const { ids } of rows) for (const id of ids) {
    const home = homeOf(org, prefix + id);
    assert(needed[home]);
    if (!buckets.has(home)) buckets.set(home, []);
    buckets.get(home).push(id);
  }
  for (const [home, ids] of buckets) {
    assert.equal(ids.length, all[home]);
    assert.equal(ids.filter(i => i < hot).length, popular[home]);
    ids.sort((a,b) => String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0);
  }
  assert.equal(buckets.size, needed.reduce((a,b) => a+b,0));
  const record = (id, home, weighted) => ({ home, orgId: org, subject: prefix + id, units: weighted ? weight(id) : 1 });
  function* requested(scan, weighted) {
    for (const row of scan.detail) for (const id of buckets.get(row.home)) yield record(id, row.home, weighted);
  }

  // Compute both loads for each cut, even if the planner optimized just one.
  function summarize(plan, weighted) {
    const { partition, peakLowerBound, maximumError } = plan;
    const directory = rangeDirectory(JSON.parse(JSON.stringify(partition)));
    const counts = [], demand = [];
    let h = 0, count = 0, units = 0, before = 0, prev = 0, internal = 0;
    function emit(c, w) {
      counts.push(c-before);
      demand.push(w-prev);
      before = c; prev = w;
    }
    for (const [k, point] of partition.boundaries.entries()) {
      while (h < point.home) {
        count += all[h];
        units += all[h] + popular[h]*extra;
        h++;
      }
      let c = count, w = units;
      if (point.subject !== undefined) {
        internal++;
        assert.equal(directory.locate(point), k+1);
        const list = buckets.get(h);
        const i = list.findIndex(id => prefix + id === point.subject);
        assert(i > 0 && directory.locate(record(list[i-1], h, false)) === k);
        c += i;
        for (let j=0; j<i; j++) w += weight(list[j]);
      }
      emit(c, w);
    }
    emit(n, n + extra*hot);
    assert.deepEqual(counts, plan.loads.map(l => l.records));
    assert.deepEqual(weighted ? demand : counts, plan.loads.map(l => l.units));
    assert.equal(plan.peak, Math.max(...(weighted ? demand : counts)));
    assert.equal(directory.size, plan.loads.length);
    return {
      positions: directory.size, internal, peakLowerBound, maximumError,
      counts: describe(counts), demand: describe(demand),
      boundaryDigest: digest(partition.boundaries.map(b => b.subject === undefined ? [b.home] : [b.home, b.orgId, b.subject])),
      privateBytes: Buffer.byteLength(JSON.stringify(partition)),
      fromDepth12: moved(prefixCounts, counts),
    };
  }

  const plans = [], placement = [];
  let verify;
  const t = performance.now();
  for (const { groups, weighted, sample, scan } of jobs) {
    const result = scan.refine(sample, requested(scan, weighted));
    const records = result.loads.map(l => l.records);
    if (!weighted) {
      assert.equal(result.loads.length, groups);
      assert.equal(Math.min(...records), Math.floor(n/groups));
      assert.equal(Math.max(...records), Math.ceil(n/groups));
      if (groups === 4096) verify = result.partition;
    }
    placement.push(records);
    plans.push({
      groups, weighted, inspectedHomes: scan.detail.length,
      inspectedRecords: scan.detail.reduce((total, item) => total + item.records, 0),
      whole: summarize(scan.whole, weighted), exact: summarize(result, weighted),
    });
  }
  const refinementMs = Math.round(performance.now()-t);
  const peakRecords = all[peak], ids = buckets.get(peak);
  const sample = { ...world, snapshot: "maximum", prefix: peak.toString(2).padStart(HOME_BITS,"0"),
    records: peakRecords, units: peakRecords };
  const local = rangeSurvey(sample, Math.min(8, peakRecords), [{ home: peak, records: peakRecords, units: peakRecords }]);
  const divided = local.refine(sample, requested(local, false));
  const indexes = rangeDirectory(divided.partition);
  const sizes = new Array(indexes.size).fill(0);
  for (const id of ids) sizes[indexes.locate(record(id, peak, false))]++;
  assert.deepEqual(sizes, divided.loads.map(l => l.records));
  const localMax = Math.max(...placement[1]);
  const outcomes = {
    histogram, popularHistogram, active,
    prefix: { counts: describe(prefixCounts), demand: describe(prefixDemand) },
    selected: { homes: buckets.size, records: rows.reduce((s,r) => s+r.ids.length,0) },
    mostPopulated: { home: peak, records: peakRecords, ids, oldPeak: local.whole.peak, sizes },
    plans,
    movement: {
      byOrderedPosition: moved(placement[1], placement[2]),
      changeToDemand: moved(placement[1], placement[3]),
      oneRetiredWriter: localMax, oneNewPosition: Math.ceil(localMax/2),
    },
  };
  let checked = 0, directoryMs = 0;
  if (args.includes("--verify-all")) {
    const check = await parallel("directory", { partition: verify });
    directoryMs = check.elapsedMs;
    assert.deepEqual([...sum(check.results.map(r=>r.assigned))], placement[1]);
    checked = n;
  }
  console.log(JSON.stringify({ experiment: 1, node: process.version, platform: process.platform, arch: process.arch,
    records: n, hot, workers, countMs, surveyMs, detailMs, refinementMs, directoryMs, checked,
    peakRssKiB: process.resourceUsage().maxRSS, outcomes }, null, 2));
}
if (isMainThread) await experiment();
else run(workerData);
