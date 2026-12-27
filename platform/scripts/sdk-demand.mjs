// Verify integer distributions against installed SDK gates. No live dispatch or grants.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(process.argv[2]);
const local = createRequire(join(root, "package.json"));
async function installed(name) {
  const file = local.resolve("@admetos/sdk/" + name);
  assert(file.startsWith(root + sep), "Use the installed SDK");
  return import(pathToFileURL(file).href);
}
const { planGateBatch, reviewGateDemand } = await installed("fleet");
const { admission, geometry, homeOf } = await installed("geometry");
const small = process.argv[3] === "--small";
assert(process.argv.length === 3 || (process.argv.length === 4 && small));

const cap = (total, perWorkspace, perCell) => ({ total, perWorkspace, perCell });
const cut = depth => geometry({ geometryVersion: 1, revision: 1, depth, splits: [] });
const org = i => "org_test" + String(i).padStart(6, "0");
const name = i => "urn:admetos:demo:profile:" + i;
const halves = cut(1);
const jobs = [{}, { orgId: org(0) }, { orgId: org(1) }];
for (const w of [org(0),org(1)]) {
  for (const cell of [0,1]) {
    for (let i = 0; i < 1000; i++) {
      const subject = name(i), home = homeOf(w, subject);
      if (home >>> 23 === cell) { jobs.push({ orgId: w, subject, home }); break; }
    }
  }
}
assert.equal(jobs.length,7);
const order = (a, b) => (a.orgId ?? "") < (b.orgId ?? "") ? -1 : (a.orgId ?? "") > (b.orgId ?? "") ? 1 : 0;

function input(cut, limits, copies, unavailable, entries) {
  let total = 0, identified = 0, placed = 0;
  const rows = entries.map(({ subject, ...row }) => {
    total += row.count;
    if (row.orgId) identified += row.count;
    if (row.home !== undefined) placed += row.count;
    return row;
  });
  const expected = { rows: rows.length, total, identified, placed };
  return { rows, spec: { copies, unavailable, layout: cut.layout, limits, expected } };
}

function verify(entries, layout, limits, available, lost, replay) {
  const { rows, spec } = input(layout,limits,available+lost,lost,entries);
  const report = reviewGateDemand(spec,[...rows].sort(order));
  const plan = planGateBatch(spec,rows);
  assert.deepEqual(JSON.parse(JSON.stringify(plan)),report);
  const k = plan.available;
  assert.equal(available,k);
  assert.equal(plan.kind,"fits");
  const span = 2 ** 24;
  // Independent lookup by numerical containment, including deeper exceptional splits.
  const labels = rows.map(({home}) => {
    if (home === undefined) return;
    let depth = layout.layout.depth;
    const prefix = home.toString(2).padStart(24,"0");
    while (layout.layout.splits.includes(prefix.slice(0,depth))) depth++;
    return Math.floor(home / (span / 2**depth)) * (span / 2**depth);
  });
  const add = (table, key, count) => {
    if (key === undefined) return;
    const n = (table.get(key) ?? 0) + count;
    table.set(key,n);
    return n;
  };
  function aggregate(part) {
    const tenants = new Map(), areas = new Map(), peak = cap(0,0,0);
    for (const {row, count} of part) {
      peak.total += count;
      peak.perWorkspace = Math.max(peak.perWorkspace,add(tenants,rows[row].orgId,count) ?? 0);
      peak.perCell = Math.max(peak.perCell,add(areas,labels[row],count) ?? 0);
    }
    return { peak, tenants, areas };
  }
  const population = aggregate(rows.map(({count},row) => ({row,count})));
  assert.deepEqual(report.peak,population.peak);
  for (const field of Object.keys(limits)) assert.equal(plan.required[field],Math.ceil(report.peak[field] / limits[field]));
  assert.equal(plan.minimum, Math.max(...Object.values(plan.required)));
  const tally = rows.map(() => 0);
  let previous = -1, used = 0, slots = 0;
  const byRow = rows.map(() => 0);
  const fullTenants = new Map(), fullCells = new Map();
  function aligned(v, n) { assert(v === Math.floor(n/k) || v === Math.ceil(n/k)); }
  for (const assignment of plan.assignments()) {
    const { index, total, rows: part } = assignment;
    assert(previous < index && index < k && total > 0 && total <= limits.total);
    previous = index;
    used++;
    if (k <= 7 || !index || index === k-1 || index === Math.floor(k/2)) assert.deepEqual(plan.gate(index),assignment);
    const load = aggregate(part);
    assert.equal(load.peak.total,total);
    assert(load.peak.perWorkspace <= limits.perWorkspace && load.peak.perCell <= limits.perCell);
    aligned(total,plan.peak.total);
    for (const [from,all,seen] of [[load.tenants,population.tenants,fullTenants],[load.areas,population.areas,fullCells]]) {
      for (const [axis,n] of from) {
        aligned(n,all.get(axis));
        add(seen,axis,1);
      }
    }
    const gate = replay ? admission(limits,layout) : undefined;
    const live = [];
    let last = -1;
    for (const {row,count} of part) {
      assert(Number.isSafeInteger(count) && count > 0);
      assert(last < row && row < rows.length);
      last = row;
      aligned(count, rows[row].count);
      tally[row] += count;
      byRow[row]++;
      if (!gate) continue;
      for (let i=0; i<count; i++) {
        const reservation = gate.prepare();
        assert(reservation);
        live.push(reservation);
        const e = entries[row];
        if (e.orgId) assert(reservation.identify(e.orgId));
        if (e.home !== undefined) {
          const result = reservation.enter(e.subject);
          assert(result.ok);
          assert.equal(result.route.home,e.home);
        }
      }
    }
    if (gate) {
      slots += live.length;
      assert.equal(gate.stats().active,total);
      for (const x of live) x.release();
      assert.equal(gate.stats().active,0);
    }
  }
  assert.equal(used,Math.min(k,plan.peak.total));
  assert.deepEqual(tally,rows.map(r => r.count));
  assert.deepEqual(byRow,rows.map(r => Math.min(k,r.count)));
  for (const [from,counts] of [[population.tenants,fullTenants],[population.areas,fullCells]]) {
    for (const [key,n] of from) assert.equal(counts.get(key),Math.min(k,n));
  }
  assert.equal(slots,replay ? plan.peak.total : 0);
  const short = plan.minimum > 0 && planGateBatch({ ...spec, unavailable: spec.copies - plan.minimum + 1 }, rows);
  if (short) { assert.equal(short.kind,"shortfall"); assert(!("gate" in short)); }
  return { review: report, rows: rows.length, used, slots };
}

function complete(n) {
  const count = new Array(7).fill(0), byMinimum = new Array(n+1).fill(0);
  const checks = createHash("sha256");
  let tested = 0, slots = 0, batches = 0;
  function visit(at,remaining) {
    if (at < 7) {
      for (let value=0; value<=remaining; value++) {
        count[at] = value;
        visit(at+1,remaining-value);
      }
      return;
    }
    batches++;
    const entries = jobs.map((job,i) => ({...job,count:count[i]})).filter(r => r.count);
    const axes = [
      n-remaining, Math.max(count[1]+count[3]+count[4],count[2]+count[5]+count[6]),
      Math.max(count[3]+count[5],count[4]+count[6]),
    ];
    const bytes = [];
    for (let t=1; t<=4; t++) for (let w=1; w<=3; w++) for (let c=1; c<=3; c++) {
      const minimum = Math.max(...axes.map((v,i) => Math.ceil(v / [t,w,c][i])));
      const proof=verify(entries,halves,cap(t,w,c),minimum,1,true);
      assert.equal(proof.review.minimum,minimum);
      byMinimum[minimum]++;
      tested++;
      slots+=proof.slots;
      bytes.push(minimum);
    }
    checks.update(Buffer.from(bytes));
  }
  visit(0,n);
  return { size: n, batches, tested, slots, byMinimum, digest: checks.digest("hex") };
}

const five = Array.from({length:5},(_,i) => ({orgId:org(0),subject:name(i),home:homeOf(org(0),name(i)),count:1}));
const example = [3,4,5].map(i => ({ ...jobs[i], count: 2 }));
const scenarios = {
  five: verify(five,cut(0),cap(8,8,8),1,0,true),
  greedy: verify(example,halves,cap(3,2,2),2,1,true),
};
// Reuse the earlier one-workspace histogram. A representative home is sufficient at the fixed cut.
function concentration() {
  const fixed = cut(12);
  const limits = cap(1e6, 1000, 244);
  const doc = new URL("../docs/sdk/v1/evidence/workload-ranges.json", import.meta.url);
  const file = existsSync(doc) ? doc : new URL("../architecture/evidence/workload-ranges.json", import.meta.url);
  const { population } = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(population.length, 8192);
  const grouped = population.map((count, i) => ({ orgId: "org_example1", home: i << 11, count }));
  const hot = [{ orgId: "org_example1", home: homeOf("org_example1", name(0)), count: 1e9 }];
  return [grouped, hot].map(entries => {
    const { rows, spec } = input(fixed, limits, 1024, 24, entries);
    assert.equal(spec.expected.placed, 1e9);
    const review = reviewGateDemand(spec,rows);
    assert.deepEqual(planGateBatch(spec, rows), review);
    assert.equal(review.kind, "shortfall");
    return review;
  });
}
const start = performance.now();
const all = complete(small ? 3 : 7);
const checkedMs = performance.now() - start;
const began = performance.now();
if (!small) {
  const entries = Array.from({ length:12500 }, (_,i) => {
    const orgId=org(i%1024), subject=name(i);
    return { orgId, subject, home:homeOf(orgId,subject), count:12 };
  });
  scenarios.burst = verify(entries,cut(12).split("0".repeat(12)),cap(512,64,4),293,7,true);
  // 65,536 rows on a single even cycle. A gap in the middle forces a long alternating path.
  const n = 32768, cycle = [];
  for (let i=0; i<n; i++) {
    const pair=i < n/2 ? [i,(i+1)%n] : [(i+1)%n,i];
    for (const j of pair) cycle.push({orgId:org(i),home:j << 9,count:1});
  }
  scenarios.cycle = verify(cycle,cut(15),cap(n,1,1),2,0,false);
  scenarios.billion = verify(entries.slice(0,100).map(r => ({...r,count:1e7})),cut(12),
    cap(1e6,1e4,1e5),1000,24,false);
}
console.log(JSON.stringify({ experiment: 1, node: process.version, all, scenarios, concentration: concentration(),
  observed: { checkedMs, casesMs: performance.now()-began, rssKiB: process.resourceUsage().maxRSS } }, null, 2));
