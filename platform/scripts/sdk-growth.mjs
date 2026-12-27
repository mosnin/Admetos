// node scripts/sdk-growth.mjs <kit>/field-notes <inputs> [--reuse | --dense] [--check REPORT]
// Raw observations come from sdk-growth-recount.py. The SDK receives counts,
// activity and selected homes. It receives no proposed cuts. The dense
// variant uses the inputs from sdk-dense-recount.py.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { closeSync, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { createRequire } from "node:module";
import { endianness } from "node:os";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";

const [project, folder, ...argv]=process.argv.slice(2);
const mode=["--reuse","--dense"].includes(argv[0])?argv.shift():"--single";
const dense=mode==="--dense";
const [action,report]=argv;
assert(project && folder && (!action || action==="--check" && report));
assert.equal(endianness(),"LE");
const req=createRequire(resolve(project,"package.json"));
const load=name=>import(pathToFileURL(req.resolve("@admetos/sdk/"+name)));
const {planRangeGrowth,indexRangeLoads}=await load("ranges");
const {indexRangePages}=dense?await load("range-pages"):{};
const {homeOf}=await load("geometry");

const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
function input(name) {
  const bytes=readFileSync(join(folder,name+".bin"));
  assert.equal(bytes.byteLength%4,0);
  return new Uint32Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/4);
}
function upper(xs,key) {
  let lo=0,hi=xs.length;
  while (lo<hi) {
    const i=(lo+hi)>>>1;
    if (xs[i]<=key) lo=i+1; else hi=i;
  }
  return lo;
}

const started=performance.now();
const orgId="org_example1", urn="urn:admetos:demo:profile:";
const width=1<<24, deployed=4096, extra=8990;
const starts=input("homes"), ranks=dense?new Uint32Array():input("order"), selected=input("detail");
assert.equal(starts.length,width);
assert(selected.length>0 && selected.length%2===0);
const histogram=hash(starts), hotRankDigestById=hash(ranks);
let n=0;
for (let i=0;i<width;i++) {
  const count=starts[i];
  starts[i]=n;
  n+=count;
}
assert([1_000_000,1_000_000_000].includes(n) && (dense || ranks.length===n/1000));
const hot=ranks.length;
const ids=new Map();
for (let i=0;i<selected.length;i+=2) {
  const home=selected[i], id=selected[i+1];
  assert(home<width && id<n && (i===0 || id>selected[i-1]));
  assert.equal(homeOf(orgId,urn+id),home);
  if (!ids.has(home)) ids.set(home,[]);
  ids.get(home).push(id);
}
for (const [h,rows] of ids) {
  assert.equal(rows.length,(starts[h+1]??n)-starts[h]);
  rows.sort();
  for (let i=0;i<rows.length;i++) {
    const id=rows[i];
    if (id<hot) assert.equal(ranks[id],starts[h]+i);
  }
}
ranks.sort();
if (!dense) assert(ranks[hot-1]<n);
for (let j=1;j<hot;j++) assert(ranks[j-1]<ranks[j]);
const hotRankDigest=hash(ranks);
const current={appId:"demo",rangeVersion:1,prefix:"",
  boundaries:Array.from({length:deployed-1},(_,i)=>({home:(i+1)*width/deployed}))};
const observed=new Set();

function key(rank,weighted) {
  const home=upper(starts,rank)-1;
  observed.add(home);
  const id=ids.get(home)?.[rank-starts[home]];
  assert(id!==undefined,"Missing selected key for rank "+rank);
  return {home,orgId,subject:urn+id,units:dense?activity(rank):weighted && id<hot?1+extra:1};
}
let sourceScans=0,runReads=0;
function* ordered(weighted) {
  sourceScans++;
  let offset=0;
  if (weighted) for (const rank of ranks) {
    if (offset<rank) { runReads++; yield {records:rank-offset,weight:1}; }
    runReads++;
    yield {records:1,weight:extra+1};
    offset=rank+1;
  }
  if (offset<n) { runReads++; yield {records:n-offset,weight:1}; }
}

const windows=[];
const timings=[],builds=[];
let stats,units,weights,readPages=0;
function solve(weighted) {
  const sample={appId:"demo",domain:"profiles",prefix:"",snapshot:weighted?"demand":"uniform",
    records:n,units:n+(weighted?hot*extra:0)};
  const occupancy=[];
  let prior=0;
  for (let i=0;i<deployed;i++) {
    const end=starts[(i+1)*width/deployed]??n;
    const count=upper(ranks,end-1)-upper(ranks,prior-1);
    const records=end-prior;
    occupancy.push({records,units:records+(weighted?count*extra:0)});
    prior=end;
  }
  const t=performance.now();
  const index=mode==="--reuse"?indexRangeLoads(sample,ordered(weighted)):null;
  if (index) builds.push(+(performance.now()-t).toFixed(3));
  const plan=index?input=>index.planGrowth(input):input=>planRangeGrowth(sample,input,ordered(weighted));
  compare(sample,occupancy,weighted,[4096,4097,4112,4608,8192],plan);
}
function compare(sample,occupancy,weighted,groups,plan) {
  for (const maxPositions of groups) {
    const evaluate=maxAffectedRecords=>{
      const start=performance.now();
      const review=plan({current,occupancy,maxPositions,maxAffectedRecords});
      const planMs=+(performance.now()-start).toFixed(3);
      const {runs,peak,affectedRecords,affectedPositions,maxDepth,recordCopies,fixedSplits}=review;
      const bindStart=performance.now();
      const {partition,steps}=review.bind(sample,review.boundaries.map(({rank,unitsBefore})=>({
        rank,unitsBefore,previous:key(rank-1,weighted),next:key(rank,weighted),
      })));
      const bindMs=+(performance.now()-bindStart).toFixed(3);
      const loads=review.loads.map(r=>[r.position,r.records,r.units]);
      const marks=review.boundaries.map(b=>[b.position,b.rank,b.unitsBefore,b.previousWeight,b.nextWeight]);
      const cuts=[];
      let byOrderedPosition=0;
      for (let i=0;i<loads.length;i++) {
        const [pos,count]=loads[i];
        if (i!==pos) byOrderedPosition+=count;
        if (!i) continue;
        const point=partition.boundaries[i-1];
        if (pos!==loads[i-1][0]) {
          assert.deepEqual(point,current.boundaries[pos-1]);
          continue;
        }
        cuts.push(point.subject?[point.home,point.orgId,point.subject]:[point.home]);
      }
      assert.equal(cuts.length,steps.length);
      assert.equal(cuts.length,marks.length);
      assert.equal(steps.length+deployed,loads.length);
      const price=steps.reduce((s,t)=>s+t.cut.leftRecords+t.cut.rightRecords,0);
      assert.equal(String(price),recordCopies);
      const r=review.rejected, witness=[r.reason,r.position,r.through,r.nextWeight,r.affectedRecords];
      assert.equal(r.limit,peak-1);
      const digest=hash(JSON.stringify([loads,marks,cuts,witness]));
      const summary={weighted,runs,maxPositions,maxAffectedRecords,peak,rejected:r.reason,positions:loads.length,
        affectedRecords,affectedPositions,byOrderedPosition,maxDepth,recordCopies,fixedSplits,
        internal:cuts.filter(c=>c.length>1).length,digest};
      return {summary,planMs,bindMs};
    };
    const full=evaluate(n);
    const minimum=full.summary.affectedRecords;
    const budgets=new Set([0,n/1000,n/100,n,minimum,Math.max(0,minimum-1)]);
    for (const limit of [...budgets].sort((a,b)=>a-b)) {
      const {summary,planMs,bindMs}=limit===n?full:evaluate(limit);
      assert.equal(summary.peak===full.summary.peak,limit>=minimum);
      windows.push(summary);
      timings.push([planMs,bindMs]);
    }
    console.error(weighted?"demand":"count",maxPositions,full.summary.peak,minimum);
  }
}
if (dense) disk();
else {
  solve(false);
  solve(true);
  assert.equal(sourceScans,mode==="--reuse"?2:windows.length);
}
assert.equal(observed.size,ids.size);
const inputs=dense?{weights,units}:{hotRankDigestById,hotRankDigest};
const outcomes={histogram,...inputs,recordsInDetail:selected.length/2,homesInDetail:ids.size,windows};
if (action) {
  const prior=JSON.parse(readFileSync(report,"utf8"));
  assert.equal(prior.records,n);
  assert.deepEqual(outcomes,prior.outcomes);
  console.log("Verified",windows.length,"migration windows including both neighbors of each new boundary.");
} else {
  const elapsedMs=+(performance.now()-started).toFixed(3);
  const rssKiB=process.resourceUsage().maxRSS;
  const reads=dense?{stats,readPages}:{sourceScans,runReads};
  console.log(JSON.stringify({experiment:1,mode:mode.slice(2),node:process.version,platform:process.platform,
    arch:process.arch,records:n,outcomes,observed:{elapsedMs,rssKiB,...reads,builds,planAndBindMs:timings}},null,2));
}

function activity(rank) {
  const x=Math.imul(rank,2654435761);
  return 1+2*(((x^(x>>>16))&65535)%127)+(rank&1);
}
function disk() {
  const file=openSync(join(folder,"weights.bin"),"r");
  const buffer=Buffer.alloc(1<<20);
  function read(start,count) {
    let done=0;
    while (done<count) {
      const bytes=readSync(file,buffer,done,count-done,start+done);
      assert(bytes>0,"Short read in activity input");
      done+=bytes;
    }
    return buffer.subarray(0,count);
  }
  try {
    // Establish independent totals by deployed writer. Confirm every byte
    // and its zero-based rank before timing the index.
    assert.equal(fstatSync(file).size,n);
    const occupancy=[];
    const digest=createHash("sha256");
    let prior=0;
    units=0;
    for (let i=0;i<deployed;i++) {
      const end=starts[(i+1)*width/deployed]??n;
      const records=end-prior;
      assert(records<=buffer.length);
      const bytes=read(prior,records);
      digest.update(bytes);
      let w=0;
      for (let j=0;j<records;j++) {
        if (bytes[j]!==activity(prior+j)) throw new Error("Wrong weight at rank "+(prior+j));
        w+=bytes[j];
      }
      units+=w;
      occupancy.push({records,units:w});
      prior=end;
    }
    weights=digest.digest("hex");
    const sample={appId:"demo",domain:"profiles",prefix:"",snapshot:"dense",records:n,units};
    const t=performance.now();
    const index=indexRangePages(sample,{read(start,count) {
      readPages++;
      return read(start,count);
    }});
    builds.push(+(performance.now()-t).toFixed(3));
    assert.equal(index.runs,n);
    assert.equal(index.largest,254);
    assert.equal(readPages,Math.ceil(n/4096));
    for (const k of [4096,4097]) free(sample,index,k);
    compare(sample,occupancy,true,[4096,4097,4608],input=>index.planGrowth(input));
    stats=index.stats();
    assert.equal(readPages,stats.pages+stats.rereads);
    assert(!stats.failed && stats.cachedBytes<=stats.cacheLimitBytes);
  } finally { closeSync(file); }
}
function free(sample,index,maxPositions) {
  const start=performance.now();
  const review=index.minimizePeak(maxPositions);
  const planMs=+(performance.now()-start).toFixed(3);
  const bind=performance.now();
  const partition=review.bind(sample,review.boundaries.map(({rank,unitsBefore})=>({
    rank,unitsBefore,previous:key(rank-1,true),next:key(rank,true),
  })));
  const bindMs=+(performance.now()-bind).toFixed(3);
  const loads=review.loads.map(r=>[0,r.records,r.units]);
  const marks=review.boundaries.map(b=>[0,b.rank,b.unitsBefore,b.previousWeight,b.nextWeight]);
  const cuts=partition.boundaries.map(p=>p.subject?[p.home,p.orgId,p.subject]:[p.home]);
  const r=review.rejected, witness=[r.limit,r.positions,r.covered.records,r.covered.units,r.nextWeight];
  const digest=hash(JSON.stringify([loads,marks,cuts,witness]));
  windows.push({weighted:true,runs:review.runs,maxPositions,peak:review.peak,positions:loads.length,
    internal:cuts.filter(c=>c.length>1).length,digest});
  timings.push([planMs,bindMs]);
}
