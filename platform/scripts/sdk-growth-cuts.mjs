// Exhaustive independent comparison. Preserve every original cut and enumerate
// every further subset of gaps for each request. No service or database.
// node scripts/sdk-growth-cuts.mjs <kit>/field-notes [--pages] [--check REPORT]
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const pages = process.argv.includes("--pages");
const [project, action, report] = process.argv.slice(2).filter(arg => arg!=="--pages");
assert(project && (!action || action==="--check" && report));
const req=createRequire(resolve(project,"package.json"));
const load=name=>import(pathToFileURL(req.resolve("@admetos/sdk/"+name)));
const {address}=await load("geometry");
const {rangeDirectory,planRangeGrowth}=await load("ranges");
const {indexRangePages}=pages?await load("range-pages"):{};
const at=(i,org="org_example1")=>address(org,"urn:admetos:demo:profile:"+i);
const keys=[at(195558),at(200003,"org_水"),at(136335),at(165658),at(29029)];

function* cases(seq=[]) {
  if (seq.length) yield seq;
  if (seq.length<keys.length) for (let i=1;i<=3;i++) yield* cases([...seq,i]);
}
function cuts(n,mask) {
  const a=[0];
  for (let i=1;i<n;i++) if (mask & (1 << (i-1))) a.push(i);
  a.push(n);
  return a;
}
function loads(seq,starts) {
  return starts.slice(1).map((end,i)=>({
    records:end-starts[i],units:seq.slice(starts[i],end).reduce((a,b)=>a+b),
  }));
}

function options(seq,prior,mask) {
  const choices=[];
  for (let extra=0;extra<2**(seq.length-1);extra++) {
    if ((mask & extra)!==mask) continue;
    const starts=cuts(seq.length,extra);
    const parts=loads(seq,starts);
    const peak=Math.max(...parts.map(p=>p.units));
    let affected=0, writers=0, depth=0;
    for (let i=1;i<prior.length;i++) {
      const bins=starts.filter(r=>r>prior[i-1] && r<=prior[i]).length;
      if (bins>1) {
        affected+=prior[i]-prior[i-1];
        writers++;
        depth=Math.max(depth,Math.ceil(Math.log2(bins)));
      }
    }
    choices.push({peak,affected,writers,depth,starts,parts});
  }
  return choices.sort((a,b)=>{
    const diff=a.peak-b.peak || a.affected-b.affected || a.parts.length-b.parts.length;
    if (diff) return diff;
    for (let i=0;i<a.starts.length;i++) if (a.starts[i]!==b.starts[i]) return b.starts[i]-a.starts[i];
    return 0;
  });
}

function* schedules(parts) {
  if (parts.length===1) { yield {depth:0,copies:0}; return; }
  const weight=parts.reduce((a,b)=>a+b,0);
  for (let i=1;i<parts.length;i++) {
    for (const x of schedules(parts.slice(0,i))) for (const y of schedules(parts.slice(i))) {
      yield {depth:1+Math.max(x.depth,y.depth), copies:weight+x.copies+y.copies};
    }
  }
}
function medianCopies(parts) {
  if (parts.length<=1) return 0;
  const at=Math.floor(parts.length/2);
  return parts.reduce((a,b)=>a+b)+medianCopies(parts.slice(0,at))+medianCopies(parts.slice(at));
}
function checkSteps(old,best,result,decision,rows) {
  const dir=rangeDirectory(decision.partition);
  assert.equal(dir.size,best.parts.length);
  for (let j=1;j<best.starts.length;j++) for (let k=best.starts[j-1];k<best.starts[j];k++) {
    assert.equal(dir.locate(rows[k]),j-1);
  }
  // Reconstruct every parent interval from earlier steps. Each parent can
  // be retired only once and must be replaced by two nonempty intervals.
  const live=new Map();
  for (let j=1;j<old.length;j++) live.set("p"+(j-1),[old[j-1],old[j],0]);
  let copies=0;
  for (const [i,task] of decision.steps.entries()) {
    const {position,parent,cut}=task;
    const id=parent ? parent.step+parent.side : "p"+position;
    const [from,end,depth]=live.get(id);
    assert(live.delete(id));
    const at=from+cut.leftRecords;
    assert(old[position]<=from && end<=old[position+1] && from<at && at<end && at+cut.rightRecords===end);
    const bound=rows[at-1].home===rows[at].home ? keys[at] : {home:rows[at].home};
    assert.deepEqual(cut.at,bound);
    live.set(i+"left",[from,at,depth+1]);
    live.set(i+"right",[at,end,depth+1]);
    copies+=end-from;
  }
  assert.equal(result.recordCopies,String(copies));
  assert.equal(result.maxDepth,Math.max(...Array.from(live.values(),p=>p[2])));
  assert.equal(result.maxDepth,best.depth);
  // Independent enumeration of the order of every binary subdivision of
  // each writer. The first experiment used the median of the remaining gaps.
  let lower=0,median=0;
  for (let p=1;p<old.length;p++) {
    const edges=best.starts.filter(x=>old[p-1]<=x && x<=old[p]);
    const parts=edges.slice(1).map((x,i)=>x-edges[i]);
    const options=[...schedules(parts)];
    const depth=Math.min(...options.map(o=>o.depth));
    const cheapest=Math.min(...options.filter(o=>o.depth===depth).map(o=>o.copies));
    const original=medianCopies(parts);
    assert(cheapest<=original);
    lower+=cheapest;
    median+=original;
    order.intervalImprovements+=Number(cheapest<original);
    order.unrestrictedCheaper+=Number(cheapest>Math.min(...options.map(o=>o.copies)));
  }
  assert.equal(result.fixedSplits,0);
  assert.equal(copies,lower);
  order.fewerCopies+=Number(copies<median);
  order.medianCopies+=median;
  order.chosenCopies+=copies;
  assert.deepEqual(Array.from(live.values(),p=>p[1]).sort((a,b)=>a-b),best.starts.slice(1));
}

const order={medianCopies:0,chosenCopies:0,fewerCopies:0,intervalImprovements:0,unrestrictedCheaper:0};
const grid={vectors:0,initial:0,windows:0,unchanged:0,constrained:0,steps:0,
  affected:0,copies:0,record:0,movement:0,positions:0,maxDepth:0};
for (const seq of cases()) {
  grid.vectors++;
  const n=seq.length, units=seq.reduce((a,b)=>a+b);
  const sample={appId:"demo",domain:"ordered",prefix:"",snapshot:"controls",records:n,units};
  const index=pages?indexRangePages(sample,{
    pageSize:2,cachePages:1,read:(i,length)=>seq.slice(i,i+length),
  }):null;
  const rows=seq.map((units,i)=>({...keys[i],units}));
  const runs=seq.map(weight=>({records:1,weight}));
  for (let mask=0;mask<2**(n-1);mask++) {
    grid.initial++;
    const prior=cuts(n,mask),choices=options(seq,prior,mask);
    const current={rangeVersion:1,appId:"demo",prefix:"",boundaries:prior.slice(1,-1).map(i=>keys[i])};
    const occupancy=loads(seq,prior);
    for (let k=occupancy.length;k<=n+1;k++) for (let m=0;m<=n;m++) {
      const best=choices.find(a=>a.affected<=m && a.parts.length<=k);
      const config={current,occupancy,maxPositions:k,maxAffectedRecords:m};
      const result=pages?index.planGrowth(config):planRangeGrowth(sample,config,runs);
      assert.equal(result.peak,best.peak);
      assert.equal(result.affectedRecords,best.affected);
      assert.equal(result.affectedPositions,best.writers);
      assert.deepEqual(result.loads.map(({records,units})=>({records,units})),best.parts);
      const bad=result.rejected;
      assert.equal(bad.limit,best.peak-1);
      assert.equal(bad.nextWeight,seq[bad.through]);
      const forced=occupancy.filter((r,i)=>i<=bad.position && r.units>bad.limit);
      assert.equal(bad.affectedRecords,forced.reduce((s,r)=>s+r.records,0));
      if (bad.reason==="record") assert(bad.nextWeight>bad.limit);
      if (bad.reason==="movement") assert(bad.affectedRecords>m);
      if (bad.reason==="positions") assert(!choices.some(c=>c.parts.length<=k && c.peak<=bad.limit));
      const decision=result.bind(sample,result.boundaries.map(({rank,unitsBefore})=>{
        assert.equal(unitsBefore,seq.slice(0,rank).reduce((a,b)=>a+b));
        return {rank,unitsBefore,previous:rows[rank-1],next:rows[rank]};
      }));
      checkSteps(prior,best,result,decision,rows);
      grid.windows++;
      grid[bad.reason]++;
      grid.unchanged+=Number(decision.steps.length===0);
      grid.constrained+=Number(choices.find(a=>a.parts.length<=k).peak<best.peak);
      grid.steps+=decision.steps.length;
      grid.affected+=result.affectedRecords;
      grid.copies+=Number(result.recordCopies);
      grid.maxDepth=Math.max(grid.maxDepth,result.maxDepth);
    }
  }
}
assert.equal(grid.windows,106095);
if (action) {
  const prior=JSON.parse(readFileSync(report,"utf8"));
  assert.deepEqual(grid,prior.grid);
  assert.deepEqual(order,prior.order);
  console.log("Checked all retained cuts, movement limits, thresholds and installation orders.");
} else {
  console.log(JSON.stringify({experiment:2,node:process.version,grid,order},null,2));
}
