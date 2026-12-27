// Exhaust ordered samples, using every subset of gaps for the independent optimum.
// Run with a packed app and no network. --check compares a compact JSON report.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";

const pages = process.argv.includes("--pages");
const peakCheck = pages || process.argv.includes("--peak");
const [project, check, file] = process.argv.slice(2).filter(a => a !== "--peak" && a !== "--pages");
assert(project && (!check || check === "--check" && file), "Supply an installed project and optionally --check FILE");
const req = createRequire(resolve(project, "package.json"));
const load = name => import(pathToFileURL(req.resolve("@admetos/sdk/" + name)));
const { address } = await load("geometry");
const { indexRangePages } = pages?await load("range-pages"):{};
const { rangeSurvey, rangeDirectory, minimizeRangePeak } = await load("ranges");
const key = (i, org="org_example1") => address(org,"urn:admetos:demo:profile:"+i);
// Three occupied homes, including a mixed workspace and lexical vs numeric order.
const points = [key(195558), key(200003,"org_水"), key(136335), key(165658), key(29029),
  key(200573,"org_水"), key(200486,"org_💡")];
assert.deepEqual(points.map(p => p.home), [7701496,7701496,8010548,8010548,8010548,16488735,16488735]);

function optimum(items, k) {
  let best = Infinity, witness = [];
  for (let mask=0; mask<2**(items.length-1); mask++) {
    const groups = [0];
    for (let i=0; i<items.length; i++) {
      if (i && mask & 1 << (i-1)) groups.push(0);
      groups[groups.length-1] += items[i].units;
    }
    if (groups.length > k) continue;
    const peak = Math.max(...groups);
    if (peak < best || (peak === best && groups.length < witness.length)) { best = peak; witness = groups; }
  }
  return { best, witness };
}
function checkOne(plan, rows, k, whole, itemLoads) {
  // Direct search over each allowed prefix including zero and the end.
  const weights = [0], ends = [];
  for (const r of rows) weights.push(weights.at(-1)+r.units);
  const total = weights.at(-1);
  let worst = 0;
  for (let j=1;j<k;j++) {
    let idx = 0, distance = Infinity;
    for (let i=0; i<weights.length; i++) {
      if (whole && i && i < rows.length && rows[i].home === rows[i-1].home) continue;
      const error = Math.abs(k*weights[i] - j*total);
      if (error < distance) { distance = error; idx = i; }
    }
    worst = Math.max(worst, distance);
    if (idx && idx !== rows.length && idx !== ends.at(-1)) ends.push(idx);
  }
  ends.push(rows.length);
  const directory = rangeDirectory(plan.partition);
  assert.equal(ends.length, directory.size);
  let peak = 0, start = 0;
  for (let i=0; i<ends.length; i++) {
    const end = ends[i];
    const { records, units } = plan.loads[i];
    assert.equal(records, end-start);
    assert.equal(units, weights[end]-weights[start]);
    peak = Math.max(peak,units);
    for (let r=start; r<end; r++) assert.equal(directory.locate(rows[r]), i);
    start = end;
  }
  const maxItem = Math.max(...itemLoads.map(r => r.units));
  assert.equal(peak, plan.peak);
  assert.equal(plan.maximumError, Math.ceil(worst/k));
  assert(2*worst <= k*maxItem);
  assert((peak-maxItem)*k <= total);
}
function* vectors(n, prefix = []) {
  if (!n) { yield prefix; return; }
  for (let x=1;x<=4;x++) yield* vectors(n-1,[...prefix,x]);
}
const certificate = { checked: 0, fewerPositions: 0,
  singleRecordExceedsLimit: 0, budgetReached: 0, maximumReduction: 0, confirmedEdges: 0 };
function confirmPeak(rows, sample, k, best, positions, snapped, index) {
  const proposal = pages ? index.minimizePeak(k) : minimizeRangePeak(sample, k, rows.map(r=>({records:1, weight:r.units})));
  assert.equal(proposal.peak, best);
  assert.equal(proposal.loads.length, positions);
  let units = 0, rank = 0;
  const evidence = [];
  for (const load of proposal.loads) {
    let current = 0;
    for (let i=0;i<load.records;i++) current += rows[rank++].units;
    assert.equal(current, load.units);
    units += current;
    if (rank < rows.length) {
      assert(current + rows[rank].units > best);
      evidence.push({ rank, unitsBefore: units, previous: rows[rank-1], next:rows[rank] });
    }
  }
  assert.equal(rank, rows.length);
  const map = rangeDirectory(proposal.bind(sample,evidence));
  rank = 0;
  for (const [i,group] of proposal.loads.entries()) {
    for (let j=0;j<group.records;j++) assert.equal(map.locate(rows[rank++]),i);
  }
  let used = 0, count = 0, offset = 0;
  for (;count<k && rows[offset].units < best;count++) {
    let sum = 0;
    while (offset<rows.length && sum+rows[offset].units < best) sum += rows[offset++].units;
    used += sum;
    assert(offset < rows.length);
  }
  assert.deepEqual(proposal.rejected, {limit:best-1, positions:count, covered:{records:offset,units:used}, nextWeight:rows[offset].units});
  certificate.checked++;
  certificate.fewerPositions += Number(positions < k);
  certificate.singleRecordExceedsLimit += Number(rows[offset].units >= best);
  certificate.budgetReached += Number(count === k);
  certificate.maximumReduction = Math.max(certificate.maximumReduction, snapped.peak - best);
  certificate.confirmedEdges += evidence.length;
}

let cases = 0, populations = 0, tied = 0, improved = 0, regressed = 0, higherThanMinimum = 0;
let exactShort = 0, wholeShort = 0, queries = 0, peakGap = 0;
let firstGap, firstRegression, largestGap;
for (let n=1;n<=points.length;n++) for (const values of vectors(n)) {
  populations++;
  const rows = values.map((units,i) => ({ ...points[i], units }));
  const homes = [];
  for (const { home, units } of rows) {
    if (home !== homes.at(-1)?.home) homes.push({ home, units: 0, records: 0 });
    homes.at(-1).records++;
    homes.at(-1).units += units;
  }
  const sample = { appId:"demo", prefix:"", domain:"primary", snapshot:"ordered", records:n, units:values.reduce((a,b)=>a+b) };
  const index=pages?indexRangePages(sample,{
    pageSize:2,cachePages:1,read:(i,length)=>values.slice(i,i+length),
  }):null;
  for (let k=1;k<=8;k++) {
    const scan = rangeSurvey(sample,k,homes);
    const detail = rows.filter(r => scan.detail.some(item => item.home === r.home));
    const whole = scan.whole, exact = scan.refine(sample,detail);
    checkOne(whole,rows,k,true,homes);
    checkOne(exact,rows,k,false,rows);
    queries += detail.length;
    assert(exact.maximumError <= whole.maximumError);
    const { best, witness } = optimum(rows,k);
    assert(exact.peakLowerBound <= best && best <= exact.peak);
    if (peakCheck) confirmPeak(rows, sample, k, best, witness.length, exact, index);
    const explain = () => ({ values, k, whole: whole.loads.map(r=>r.units), exact: exact.loads.map(r=>r.units), optimum:witness });
    if (whole.peak < exact.peak) {
      regressed++;
      firstRegression ??= explain();
    } else if (whole.peak > exact.peak) improved++;
    else tied++;
    if (whole.loads.length < k) wholeShort++;
    if (exact.loads.length < k) exactShort++;
    const gap = exact.peak-best;
    if (gap > 0) {
      higherThanMinimum++;
      firstGap ??= explain();
      if (gap>peakGap) { peakGap = gap; largestGap = explain(); }
    }
    cases++;
  }
}
assert(firstGap && firstRegression && cases===174752);
const result = { experiment:1, populations, cases, queries, improved, regressed, tied,
                 wholeShort, exactShort, higherThanMinimum, peakGap, firstGap, firstRegression, largestGap };
if (peakCheck) result.certificate = certificate;
if (!check) console.log(JSON.stringify(result,null,2));
else {
  assert.deepEqual(result,JSON.parse(readFileSync(file,"utf8")));
  console.log("Verified both resolutions, every ordered cut and 174,752 comparisons.");
}
