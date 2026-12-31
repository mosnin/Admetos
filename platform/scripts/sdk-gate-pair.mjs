// Compare an installed SDK with an independent arithmetic checker. No requests leave this process.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve, join, sep } from "node:path";
import { pathToFileURL } from "node:url";

assert(process.argv[2], "Supply an installed Field Notes directory");
const root = resolve(process.argv[2]);
const small = process.argv[3]==="--small";
assert(process.argv.length===(small?4:3));
const require = createRequire(join(root,"package.json"));
function local(path) {
  const file = require.resolve("@admetos/sdk/"+path);
  assert(file.startsWith(join(root,"node_modules")+sep),"Expected a local installation");
  return import(pathToFileURL(file));
}
const { planGatePair, verifyGateConflict, planGateBatch } = await local("fleet");
const { admission, geometry, homeOf } = await local("geometry");
const hash = data => createHash("sha256").update(data).digest("hex");
const sides = ["left","right"];
const address = n => n.toString(2).padStart(24,"0");
const layout = (depth,splits=[])=>({geometryVersion:1,revision:1,depth,splits});
const pool = (layout, total, perWorkspace, perCell, copies=1, unavailable=0) =>
  ({layout, limits:{total,perWorkspace,perCell}, copies, unavailable});
function prefix(layout,home) {
  if (home===undefined) return null;
  const bits = address(home);
  let length = layout.depth;
  while (layout.splits.includes(bits.slice(0,length))) length++;
  return bits.slice(0,length);
}
function controls(rows) {
  const c = {rows:rows.length,total:0,identified:0,placed:0,leftOnly:0,rightOnly:0,running:0};
  for (const row of rows) {
    c.total += row.count;
    if (row.orgId !== undefined) c.identified += row.count;
    if (row.home !== undefined) c.placed += row.count;
    if (row.only) c[row.only+"Only"] += row.count;
    if (row.running) c.running += row.count;
  }
  return c;
}
const free = side => side.copies - side.unavailable;
const room = (side,resource) => side.limits[resource] * free(side);

// Expand each certificate term into an inequality on the original rows.
// No flow network or solver data structures enter this second calculation.
function verifyProof(input,rows,proof) {
  assert(verifyGateConflict(input,rows,proof));
  const weight = new Int32Array(rows.length);
  function add(terms,sign) {
    let total = 0;
    for (const t of terms) {
      const item = rows[t.row];
      let left=0, right=0, n=0;
      if (t.scope==="row") {
        weight[t.row]+=sign;
        n=item.count;
        left=item.only==="right"?0:n;
        right=item.only==="left"?0:n;
      } else {
        let matches;
        if (t.scope==="total") {
          left=room(input.left,"total");
          right=room(input.right,"total");
          matches=()=>true;
        } else if (t.scope==="workspace") {
          left=room(input.left,"perWorkspace");
          right=room(input.right,"perWorkspace");
          matches=row=>row.orgId===item.orgId;
        } else {
          assert.equal(t.scope,"cell");
          const key = prefix(input[t.side].layout,item.home);
          left=key===prefix(input.left.layout,item.home) ? room(input.left,"perCell") : Infinity;
          right=key===prefix(input.right.layout,item.home) ? room(input.right,"perCell") : Infinity;
          matches=row=>row.home!==undefined && address(row.home).startsWith(key);
        }
        for (let i=0;i<rows.length;i++) if (matches(rows[i])) {
          n+=rows[i].count;
          weight[i]+=sign;
        }
      }
      total+=sign>0 ? Math.max(0,n-right) : Math.min(n,left);
    }
    return total;
  }
  assert.equal(add(proof.lower,1),proof.minimum);
  assert.equal(add(proof.upper,-1),proof.maximum);
  assert(proof.minimum>proof.maximum && weight.every(x=>x===0));
}

function checkPlan(input,rows,plan,target,expanded=false,leftByRow=null) {
  const pair = plan.at(target);
  const counts = new Float64Array(rows.length);
  let gates = 0, entries = 0;
  const maxima = [];
  for (const side of sides) {
    const labels = rows.map(row=>prefix(input[side].layout,row.home));
    const cap = input[side].limits;
    const share = pair[side];
    assert.equal(share.available,free(input[side]));
    const high = [0,0,0];
    let sum=0, previous=-1;
    for (const assignment of share.assignments()) {
      assert(assignment.index>previous && assignment.index<share.available);
      previous=assignment.index;
      const orgs = new Map(), cells = new Map();
      function charge(map,key,n,limit,index) {
        if (key==null) return;
        const used = (map.get(key)??0)+n;
        map.set(key,used);
        assert(used<=limit);
        high[index]=Math.max(high[index],used);
      }
      let units=0;
      for (const {row,count} of assignment.rows) {
        const item=rows[row];
        assert(item && (!item.only || item.only===side));
        assert(Number.isSafeInteger(count) && count>0);
        counts[row]+=count;
        if (side==="left" && leftByRow) leftByRow[row]+=count;
        charge(orgs,item.orgId,count,cap.perWorkspace,1);
        charge(cells,labels[row],count,cap.perCell,2);
        units+=count;
        entries++;
      }
      high[0]=Math.max(high[0],units);
      assert(units>0 && units<=cap.total && assignment.total===units);
      if (expanded && (assignment.index===0 || assignment.index===share.available-1))
        assert.deepEqual(share.gate(assignment.index),assignment);
      sum+=units;
      gates++;
    }
    assert.equal(sum,share.total);
    assert.equal(sum,side==="left"?target:input.expected.total-target);
    maxima.push(high);
  }
  for (let i=0;i<rows.length;i++) assert.equal(counts[i],rows[i].count);
  return {gates,entries,maxima};
}

const kinds = ["?","A","B",...["A","B"].flatMap(org=>[0,1,2,3].map(i=>org+i))];
const units = kinds.flatMap(job=>[undefined,"left","right"].map(only=>({
  count:1, ...(job!=="?" && {orgId:"org_trial_"+job[0]}),
  ...(job.length>1 && {home:Number(job[1])<<22}), ...(only && {only}),
})));
const x = pool(layout(1,["0"]),2,1,1), y = pool(layout(1,["1"]),2,1,1);
const wide = pool(layout(2),3,2,1), narrow = pool(layout(1),3,1,2);
const configs = [[x,y],[y,x],[narrow,wide],[{...x,copies:2},y],
  [wide,{...narrow,copies:2}],[pool(layout(0),2,1,2),x],[{...y,unavailable:1},{...x,copies:2}]];

function inspect([left,right]) {
  const samples=[], bucket=Array(6).fill(0), rows=[];
  let accepted=0, refused=0, splits=0;
  function visit() {
    const input={left,right,expected:controls(rows)};
    const trial=planGatePair(input,rows);
    let mask=0;
    if (trial.kind==="shortfall") {
      verifyProof(input,rows,trial.conflict);
      refused++;
      bucket[0]++;
    } else {
      accepted++;
      const { minLeft:low,maxLeft:high }=trial;
      assert(0<=low && low<=high && high<=rows.length);
      for (let n=low;n<=high;n++) {
        checkPlan(input,rows,trial,n);
        mask|=1<<n;
        splits++;
      }
      bucket[high-low+1]++;
    }
    samples.push(mask);
  }
  function step(first,left) {
    if (!left) return visit();
    for (let i=first;i<units.length;i++) {
      rows.push(units[i]);
      step(i,left-1);
      rows.pop();
    }
  }
  for (let n=0;n<=(small?3:4);n++) step(0,n);
  return {accepted,refused,splits,bucket,mask:hash(Uint8Array.from(samples))};
}


// With one workspace, aligned pairs of fine leaves, fixed left total,
// and a spare on the chosen side, find two assignments with the smallest
// possible side change between the two single-loss observations.
function minimumChanges(larger,rows,selected) {
  const x=free(larger.left)-1, y=free(larger.right)-1;
  const a=larger.left.limits.perCell, b=larger.right.limits.perCell;
  const afterRight=rows.map(r=>Math.max(0,r.count-b*y));
  const afterLeft=afterRight.slice();
  let forced=0;
  for (let i=0;i<rows.length;i+=2) {
    let missing=Math.max(0,afterRight[i]+afterRight[i+1]-x*a);
    assert(missing<=a);
    forced+=missing;
    for (const j of [i,i+1]) {
      const change=Math.min(b,afterLeft[j],missing);
      afterLeft[j]-=change;
      missing-=change;
    }
    assert.equal(missing,0);
  }
  // Fill the same slack in both plans. Use the remaining common slack
  // on just the left-loss plan to restore its exact total.
  function fill(extra,both) {
    for (let i=0;i<rows.length && extra>0;i+=2) {
      let free=Math.max(0,x*a-afterRight[i]-afterRight[i+1]);
      for (const j of [i,i+1]) {
        const n=Math.min(free,extra,rows[j].count-afterRight[j]);
        if (both) afterRight[j]+=n;
        afterLeft[j]+=n;
        free-=n;
        extra-=n;
      }
    }
    assert.equal(extra,0);
  }
  fill(selected-afterRight.reduce((s,n)=>s+n,0),true);
  fill(forced,false);
  // Insist on those exact row counts in the two observations. The SDK
  // must still distribute them on surviving gates with physical limits.
  const attempts=[];
  for (const [loss,counts] of [["left",afterLeft],["right",afterRight]]) {
    const fixed=rows.flatMap((r,i)=>[
      {...r,count:counts[i],only:"left"}, {...r,count:r.count-counts[i],only:"right"},
    ].filter(r=>r.count));
    const input={...larger,[loss]:{...larger[loss],unavailable:1},expected:controls(fixed)};
    const trial=planGatePair(input,fixed);
    assert.equal(trial.kind,"fits");
    assert.equal(trial.minLeft,selected);
    assert.equal(trial.maxLeft,selected);
    const checked=checkPlan(input,fixed,trial,selected,true);
    attempts.push({loss,rows:fixed.length,hash:hash(JSON.stringify(counts)),...checked});
  }
  const changed=afterLeft.reduce((s,n,i)=>s+Math.abs(n-afterRight[i]),0);
  assert.equal(changed,2*forced);
  return {forced,changed,attempts};
}

// Use the same 13-bit population observation as the geometry review. Every
// record in a row has the same two leaves, so lower bits cannot change feasibility.
function census() {
  const bundled=new URL("../architecture/evidence/workload-ranges.json",import.meta.url);
  const path=existsSync(bundled) ? bundled : new URL("../docs/sdk/v1/evidence/workload-ranges.json",import.meta.url);
  const {population}=JSON.parse(readFileSync(path,"utf8"));
  const rows=population.map((count,i)=>({orgId:"org_example1",home:i<<11,count}));
  const left=pool(layout(12),1e6,1e6,240,500);
  const right=pool(layout(13),1e6,1e6,121,520);
  const review={left,right,expected:controls(rows)};
  const start=performance.now();
  const result=planGatePair(review,rows);
  assert.equal(result.kind,"fits");
  const { minLeft, maxLeft }=result;
  const selected=Math.floor((minLeft+maxLeft)/2);
  const planned=performance.now();
  const checked=checkPlan(review,rows,result,selected,true);
  const allocated=performance.now();
  const trials=[];
  for (const side of sides) {
    const changed={...review,[side]:{...review[side],unavailable:1}};
    const failed=planGatePair(changed,rows);
    assert.equal(failed.kind,"shortfall");
    verifyProof(changed,rows,failed.conflict);
    trials.push(failed.conflict);
  }
  // Require the same aggregate split after either loss. A common split need
  // not mean the same allocation of original rows to each side.
  const headroom=[];
  for (const spare of sides) {
    const larger={...review,[spare]:{...review[spare],copies:review[spare].copies+1}};
    const candidates=[];
    const rowSums=[];
    for (const loss of [null,...sides]) {
      const state=loss ? {...larger,[loss]:{...larger[loss],unavailable:1}} : larger;
      const trial=planGatePair(state,rows);
      assert.equal(trial.kind,"fits");
      const toLeft=new Float64Array(rows.length);
      const observation=checkPlan(state,rows,trial,selected,true,toLeft);
      rowSums.push(toLeft);
      candidates.push({loss,minLeft:trial.minLeft,maxLeft:trial.maxLeft,...observation});
    }
    const low=Math.max(...candidates.map(o=>o.minLeft)), high=Math.min(...candidates.map(o=>o.maxLeft));
    assert(low<=selected && selected<=high);
    const difference=rowSums[1].reduce((d,x,i)=>d+Math.abs(x-rowSums[2][i]),0);
    // Fixed row totals must simultaneously meet the strictest constraints
    // on each side. With no physical pins, this equals losing one of each.
    const envelope={...larger,left:{...larger.left,unavailable:1},right:{...larger.right,unavailable:1}};
    const fixed=planGatePair(envelope,rows);
    assert.equal(fixed.kind,"shortfall");
    verifyProof(envelope,rows,fixed.conflict);
    assert(difference>0);
    const stable=minimumChanges(larger,rows,selected);
    assert(difference>=stable.changed);
    headroom.push({spare,candidates,low,high,difference,fixed:fixed.conflict,stable});
  }
  return {minLeft,maxLeft,selected,...checked,loss:trials,headroom,
    planningMs:planned-start,allocationAndReviewMs:allocated-planned};
}

// With the first n-1 pairs in diagonal order, the last job at cell 0
// forces an alternating reassignment along the entire connected chain.
function chain(k) {
  const left=pool(layout(24),k,1,1), right=pool(layout(24),k,1,1);
  const rows=[];
  for (let i=0;i<k;i++) {
    const orgId="org_chain_"+i;
    rows.push({orgId,home:i===k-1?0:i,count:1});
    if (i+1<k) rows.push({orgId,home:i+1,count:1});
  }
  rows.push({count:1,only:"right"});
  const input={left,right,expected:controls(rows)};
  const start=performance.now();
  const trial=planGatePair(input,rows);
  assert.equal(trial.kind,"fits");
  assert.equal(trial.minLeft,k);
  assert.equal(trial.maxLeft,k);
  const checked=checkPlan(input,rows,trial,k,true);
  const chosen=trial.at(k).left.gate(0).rows;
  assert.equal(chosen.length,k);
  assert(chosen.every(({row})=>row%2===1 || row===2*k-2));
  return {rows:rows.length,left:k,...checked,ms:performance.now()-start};
}

// Slots with exact records. Hold the two running requests first, complete
// the plan at each permitted total, then release the very same reservations.
function localGates() {
  const count=101;
  const left=pool(layout(4, ["0000"]),70,11,10,3,2);
  const right=pool(layout(4, ["1111"]),69,15,11,2,1);
  const subjects=Array.from({length:count},(_,i)=>"urn:admetos:demo:job:"+i);
  const rows=subjects.map((name,i)=>{
    const orgId="org_example"+i%8;
    return {orgId,home:homeOf(orgId,name),count:1,...(i<2 && {only:sides[i],running:true})};
  });
  rows.push({count:1,only:"left"},{orgId:"org_example7",count:1});
  const input={left,right,expected:controls(rows)};
  const trial=planGatePair(input,rows);
  assert.equal(trial.kind,"fits");
  let entered=0;
  for (let k=trial.minLeft; k<=trial.maxLeft;k++) {
    const slots=[], gates={};
    const assigned=trial.at(k);
    for (const side of sides) {
      const gate=admission(input[side].limits,geometry(input[side].layout));
      gates[side]=gate;
      const order=assigned[side].gate(0).rows.map(r=>r.row).sort((i,j)=>Number(!!rows[j].running)-Number(!!rows[i].running));
      for (const index of order) {
        const {orgId,home,only}=rows[index];
        if (only) assert.equal(side,only);
        const ticket=gate.prepare();
        assert(ticket);
        if (orgId) assert(ticket.identify(orgId));
        if (home!==undefined) {
          const taken=ticket.enter(subjects[index]);
          assert(taken.ok && taken.route.home===home);
        }
        slots.push(ticket);
        entered++;
      }
      assert.equal(gate.stats().active,side==="left"?k:rows.length-k);
    }
    assert.equal(slots.length,rows.length);
    const released=slots.pop();
    released.release();
    released.release();
    assert.equal(gates.left.stats().active+gates.right.stats().active,rows.length-1);
    for (const s of slots.reverse()) s.release();
    for (const gate of Object.values(gates)) assert.deepEqual(gate.stats(),{active:0,workspaces:0,cells:0,revision:1});
  }
  const fresh=rows.map(({running,only,...r})=>r);
  const controlsOnly=controls(fresh);
  const equal=planGatePair({left,right:left,expected:controlsOnly},fresh);
  const {placed,identified,total}=controlsOnly;
  const original=planGateBatch({...left,copies:2,unavailable:0,expected:{rows:rows.length,total,identified,placed}},fresh);
  assert.equal(equal.kind,original.kind);
  return {minLeft:trial.minLeft,maxLeft:trial.maxLeft,entered,running:2,positions:rows.length,released:entered,equal:equal.kind};
}

const start=performance.now();
const live=localGates();
const trials=configs.map(inspect);
const observed=performance.now();
const path=chain(small?97:32768);
const population=small?null:census();
console.log(JSON.stringify({experiment:1,node:process.version,small,live,trials,chain:path,population,
  trialsMs:observed-start, rssKiB:process.resourceUsage().maxRSS}, null, 2));
