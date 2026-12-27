// Measure two scans for a closed sample and the separate time to plan and bind.
// node scripts/sdk-range-peak.mjs <kit>/field-notes [--billion] [--workers=3]
// Only the selected neighbors of the optimal cuts need to be retained as keys.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isMainThread, Worker, parentPort, workerData } from "node:worker_threads";
import { endianness } from "node:os";

const [project, ...args] = process.argv.slice(2);
assert(project && args.every(a => /^--(billion|workers=[1-8])$/.test(a)), "Expected project and supported switches");
const require = createRequire(resolve(project, "package.json"));
const installed = path => import(pathToFileURL(require.resolve("@admetos/sdk/" + path)));
const { homeOf, HOME_BITS } = await installed("geometry");
const { rangeDirectory, minimizeRangePeak } = await installed("ranges");
const n = args.includes("--billion") ? 1_000_000_000 : 1_000_000;
const hot = n / 1000, bonus = 8990, width = 1 << HOME_BITS;
const workers = Number(args.find(a => a.startsWith("--workers="))?.split("=")[1] ?? (n === 1_000_000 ? 1 : 3));
const orgId = "org_example1", prefix = "urn:admetos:demo:profile:";
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const digest = data => hash(JSON.stringify(data));
const home = i => homeOf(orgId, prefix + i);
const shared = count => new Uint32Array(new SharedArrayBuffer(4*count));
assert.equal(endianness(), "LE");
assert.equal(width, 16_777_216);

function run({ start, end, head, link, needed }) {
  const all = head && new Uint32Array(width);
  const earlier = head && new Uint32Array(hot);
  const selected = [];
  for (let i=start; i<end; i++) {
    const h = home(i);
    if (head) {
      all[h]++;
      // The input is enumerated numerically. Rank the popular subset in each
      // home by the actual string comparison to every profile in that home.
      for (let p=head[h]; p; p=link[p-1]) if (String(i) < String(p-1)) earlier[p-1]++;
    } else if (needed[h]) selected.push(i);
    if (i>start && (i-start) % 50_000_000 === 0) console.error(head ? "rank" : "edges", start, i-start);
  }
  const result = { all, earlier, ids: Uint32Array.from(selected) };
  parentPort.postMessage(result, Object.values(result).filter(Boolean).map(x => x.buffer));
}
async function scan(data) {
  return await Promise.all(Array.from({ length:workers }, (_, i)=>new Promise((ok, fail) => {
    const w = new Worker(new URL(import.meta.url), { argv:[project,...args], workerData:{
      start:Math.floor(i*n/workers), end:Math.floor((i+1)*n/workers), ...data,
    } });
    let value;
    w.on("message", out => { value = out; });
    w.on("error", fail);
    w.on("exit", code => { if (code || !value) fail(Error("Incomplete worker: " + code)); else ok(value); });
  })));
}
function sum([first, ...others]) {
  for (const other of others) {
    assert.equal(other.length,first.length);
    for (let i=0;i<first.length;i++) first[i] += other[i];
  }
  return first;
}

async function order() {
  const head = shared(width), link = shared(hot), key = new Uint32Array(hot);
  for (let i=0;i<hot;i++) {
    const h = home(i);
    key[i] = h;
    link[i] = head[h];
    head[h] = i+1;
  }
  const raw = await scan({ head, link });
  const starts = sum(raw.map(r=>r.all)), ranks = sum(raw.map(r=>r.earlier));
  const histogram = hash(starts);
  if (n===1_000_000_000) assert.equal(histogram,"6078b9e0cc5c52f998f4cd1e43c885534bec5b7eb0dd9b32d18d31e3229669b0");
  let cumulative = 0;
  for (let i=0;i<width;i++) {
    const records = starts[i];
    starts[i] = cumulative;
    cumulative += records;
  }
  assert.equal(cumulative,n);
  for (let i=0;i<hot;i++) {
    const h = key[i];
    ranks[i] += starts[h];
    assert(ranks[i] < (starts[h+1] ?? n));
  }
  const byId = hash(ranks);
  ranks.sort();
  for (let i=1;i<hot;i++) assert(ranks[i-1]<ranks[i]);
  return { starts, ranks, histogram, byId };
}

// Strict upper bound. Consecutive empty homes may have equal starts.
function upper(values, target) {
  let lo=0, hi=values.length;
  while (lo<hi) {
    const i=(lo+hi)>>>1;
    if (values[i]<=target) lo=i+1;
    else hi=i;
  }
  return lo;
}
function* weights(ranks, weighted) {
  let start=0;
  if (weighted) for (const rank of ranks) {
    if (start<rank) yield { records:rank-start, weight:1 };
    yield { records:1, weight:1+bonus };
    start = rank+1;
  }
  if (start<n) yield { records:n-start, weight:1 };
}
function describe(items) {
  return { min:Math.min(...items), max:Math.max(...items), total:items.reduce((a,b)=>a+b,0), digest:digest(items) };
}
function moved(a,b) {
  let x=0, y=0, overlap=0;
  for (let i=0;i<Math.min(a.length,b.length);i++) {
    overlap += Math.max(0,Math.min(x+a[i],y+b[i])-Math.max(x,y));
    x+=a[i]; y+=b[i];
  }
  return n-overlap;
}
function elapsed(start) {
  return Math.round(1000*(performance.now()-start))/1000;
}
async function experiment() {
  const start=performance.now();
  const { starts, ranks, histogram, byId } = await order();
  const orderMs=elapsed(start);
  console.error("ordered",orderMs,"ms");
  const needed = new Uint8Array(new SharedArrayBuffer(width));
  const homeAt = rank => upper(starts,rank)-1;
  const demandBefore = rank => rank + bonus*upper(ranks,rank-1);
  const query = [[1,false], [5,true], [4096,false], [4097,false], [4096,true], [4097,true]];
  const solveMs = [];
  const reviews = query.map(([groups, weighted])=>{
    const sample = { appId:"demo", domain:"profiles", prefix:"", snapshot:weighted?"weighted":"count",
      records:n, units:weighted?demandBefore(n):n };
    const t=performance.now();
    const review = minimizeRangePeak(sample, groups, weights(ranks,weighted));
    solveMs.push(elapsed(t));
    for (const {rank} of review.boundaries) {
      needed[homeAt(rank-1)]=1;
      needed[homeAt(rank)]=1;
    }
    return { groups, weighted, sample, review };
  });
  console.error("solved",solveMs,"ms");
  const edgeStart=performance.now();
  const edges = await scan({ needed });
  const buckets = new Map();
  for (const { ids } of edges) for (const id of ids) {
    const h=home(id);
    assert(needed[h]);
    if (!buckets.has(h)) buckets.set(h,[]);
    buckets.get(h).push(id);
  }
  assert.equal(buckets.size,needed.reduce((a,b)=>a+b,0));
  for (const [h,ids] of buckets) {
    assert.equal(ids.length, (starts[h+1]??n)-starts[h]);
    ids.sort((a,b)=>String(a)<String(b)?-1:String(a)>String(b)?1:0);
    for (let i=0;i<ids.length;i++) {
      const r=starts[h]+i;
      assert.equal(demandBefore(r+1)-demandBefore(r),ids[i]<hot?bonus+1:1);
    }
  }
  const detailMs=elapsed(edgeStart);
  const bindStart=performance.now();
  function record(rank,weighted) {
    const h=homeAt(rank), id=buckets.get(h)[rank-starts[h]];
    assert.equal(home(id),h);
    return { home:h,orgId,subject:prefix+id,units:weighted && id<hot ? bonus+1 : 1 };
  }
  const placement=[];
  const plans = reviews.map(({groups,weighted,sample,review})=>{
    const evidence=review.boundaries.map(({rank,unitsBefore})=>({
      rank,unitsBefore,previous:record(rank-1,weighted),next:record(rank,weighted),
    }));
    const partition=review.bind(sample,evidence);
    const directory=rangeDirectory(JSON.parse(JSON.stringify(partition)));
    assert.equal(directory.size, review.loads.length);
    let rank=0;
    const counts=[], demand=[];
    for (const [k,l] of review.loads.entries()) {
      const end=rank+l.records;
      const work=demandBefore(end)-demandBefore(rank);
      assert.equal(l.units, weighted?work:l.records);
      if (k<evidence.length) {
        const {rank:cut,unitsBefore,previous,next}=evidence[k];
        assert.equal(end,cut);
        assert.equal(unitsBefore,weighted?demandBefore(end):end);
        assert.equal(directory.locate(previous),k);
        assert.equal(directory.locate(next),k+1);
        assert(l.units+next.units>review.peak);
      }
      counts.push(l.records);
      demand.push(work);
      rank=end;
    }
    assert.equal(rank,n);
    assert.equal(review.peak,Math.max(...(weighted?demand:counts)));
    assert(review.rejected.covered.records<n);
    placement.push(counts);
    return {
      groups, weighted, runs:review.runs, positions:directory.size,
      lowerBound:Math.max(weighted?bonus+1:1, Math.ceil(sample.units/groups)),
      peak:review.peak, rejected:review.rejected,
      counts:describe(counts), demand:describe(demand),
      internal:partition.boundaries.filter(b=>b.subject!==undefined).length,
      boundaryDigest:digest(partition.boundaries.map(b=>b.subject===undefined?[b.home]:[b.home,b.orgId,b.subject])),
      privateBytes:Buffer.byteLength(JSON.stringify(partition)),
    };
  });
  const bindAndCheckMs=elapsed(bindStart);
  const outcomes={
    histogram, hotRankDigestById:byId, hotRankDigest:hash(ranks),
    selected:{homes:buckets.size,records:edges.reduce((s,edge)=>s+edge.ids.length,0)},
    plans, movement:{
      byOrderedPosition:moved(placement[2],placement[3]),
      weightedByOrderedPosition:moved(placement[4],placement[5]),
      changeToDemand:moved(placement[2],placement[4]),
    },
  };
  console.log(JSON.stringify({ experiment:1, node:process.version, platform:process.platform, arch:process.arch,
    records:n,hot,workers,orderMs,solveMs,detailMs,bindAndCheckMs,peakRssKiB:process.resourceUsage().maxRSS,outcomes },null,2));
}

if (isMainThread) await experiment();
else run(workerData);
