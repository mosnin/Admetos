// node scripts/sdk-growth.mjs <kit>/field-notes <inputs> [--check REPORT]
// Raw observations come from sdk-growth-recount.py. The SDK receives counts,
// hot rank by identifier and selected homes. It receives no proposed cuts.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { endianness } from "node:os";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";

const [project, folder, action, report]=process.argv.slice(2);
assert(project && folder && (!action || action==="--check" && report));
assert.equal(endianness(),"LE");
const req=createRequire(resolve(project,"package.json"));
const load=name=>import(pathToFileURL(req.resolve("@admetos/sdk/"+name)));
const {planRangeGrowth}=await load("ranges");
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
const starts=input("homes"), ranks=input("order"), selected=input("detail");
assert.equal(starts.length,width);
assert(selected.length>0 && selected.length%2===0);
const histogram=hash(starts), hotRankDigestById=hash(ranks);
let n=0;
for (let i=0;i<width;i++) {
  const count=starts[i];
  starts[i]=n;
  n+=count;
}
assert([1_000_000,1_000_000_000].includes(n) && ranks.length===n/1000);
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
assert(ranks[hot-1]<n);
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
  return {home,orgId,subject:urn+id,units:weighted && id<hot?1+extra:1};
}
function* ordered(weighted) {
  let offset=0;
  if (weighted) for (const rank of ranks) {
    if (offset<rank) yield {records:rank-offset,weight:1};
    yield {records:1,weight:extra+1};
    offset=rank+1;
  }
  if (offset<n) yield {records:n-offset,weight:1};
}

const windows=[];
const timings=[];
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
  for (const maxPositions of [4096,4097,4112,4608,8192]) {
    const evaluate=maxAffectedRecords=>{
      const start=performance.now();
      const review=planRangeGrowth(sample,{current,occupancy,maxPositions,maxAffectedRecords},ordered(weighted));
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
solve(false);
solve(true);
assert.equal(observed.size,ids.size);
const outcomes={histogram,hotRankDigestById,hotRankDigest,recordsInDetail:selected.length/2,homesInDetail:ids.size,windows};
if (action) {
  const prior=JSON.parse(readFileSync(report,"utf8"));
  assert.equal(prior.records,n);
  assert.deepEqual(outcomes,prior.outcomes);
  console.log("Verified",windows.length,"migration windows including both neighbors of each new boundary.");
} else {
  const elapsedMs=+(performance.now()-started).toFixed(3);
  const rssKiB=process.resourceUsage().maxRSS;
  console.log(JSON.stringify({experiment:1,node:process.version,platform:process.platform,arch:process.arch,records:n,
    outcomes,observed:{elapsedMs,rssKiB,planAndBindMs:timings}},null,2));
}
