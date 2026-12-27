// Complete small concurrency trial using a packed application.
// node scripts/sdk-range-pressure.mjs <kit>/field-notes [--check report.json]
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [project,action,file] = process.argv.slice(2);
assert(project && (!action || (action==="--check" && file)));
const req=createRequire(resolve(project,"package.json"));
const sdk=name=>import(pathToFileURL(req.resolve("@admetos/sdk/"+name)));
const { address,admission } = await sdk("geometry");
const { rangeAdmission } = await sdk("ranges");
const at=(n,org="org_example1")=>address(org,"urn:admetos:demo:profile:"+n);
const records=[at(195558),at(200003,"org_水"),at(136335),at(165658),at(29029)];
assert.deepEqual(records.map(r=>r.home),[7701496,7701496,8010548,8010548,8010548]);
assert(records[0].orgId<records[1].orgId && records[2].subject<records[3].subject &&
       records[3].subject<records[4].subject);
function budget(revision,pivot,left=2,right=2) {
  return {revision,partition:{rangeVersion:1,appId:"demo",prefix:"",boundaries:[records[pivot]]},limits:[left,right]};
}
function* all(seq=[]) {
  yield seq;
  if (seq.length<3) for (let i=0;i<5;i++) yield* all([...seq,i]);
}
const grid={ initial:0,workspaceRefusal:0,exceedsOldWithoutRange:0,legal:0,changes:0,
  adopt:0,hold:0,reassigned:0,changedPosition:0,falseAdoptOldCounts:0,falseHoldOldCounts:0,releaseChecks:0 };
function load(seq,pivot) {
  const count=[0,0];
  for (const i of seq) count[Number(i>=pivot)]++;
  return count;
}
function issue(gate,i) {
  const row=records[i], slot=gate.prepare();
  if (!slot || !slot.identify(row.orgId)) return null;
  const out=slot.enter(row.subject);
  return out.ok ? out : null;
}
for (const seq of all()) for (let w=1;w<=3;w++) for (let old=1;old<=4;old++) {
  const settings={total:3,perWorkspace:w,perCell:3};
  const control=admission(settings);
  const onlyHome=seq.map(i=>issue(control,i));
  const workspace=seq.filter(i=>i===1).length;
  const within=Math.max(workspace,seq.length-workspace)<=w;
  assert.equal(onlyHome.every(Boolean),within);
  for (const ticket of onlyHome) ticket?.release();
  assert.equal(control.stats().active,0);
  const original=load(seq,old);
  const permits=within && Math.max(...original)<=2;
  const base=admission(settings);
  const gate=rangeAdmission(base,budget(1,old));
  const first=seq.map(i=>issue(gate,i));
  assert.equal(first.every(Boolean),permits);
  for (const ticket of first) ticket?.release();
  assert.equal(base.stats().active,0);
  grid.initial++;
  if (!within) { grid.workspaceRefusal++; continue; }
  if (!permits) { grid.exceedsOldWithoutRange++; continue; }
  grid.legal++;
  for (let next=1;next<=4;next++) for (let l=0;l<4;l++) for (let r=0;r<4;r++) {
    const live=rangeAdmission(base,budget(1,old));
    const tickets=seq.map(i=>issue(live,i));
    assert(tickets.every(Boolean));
    assert.deepEqual(live.stats().byPosition,original);
    const projected=load(seq,next);
    const fits=projected[0]<=l && projected[1]<=r;
    const stale=original[0]<=l && original[1]<=r;
    grid.changes++;
    if (stale && !fits) grid.falseAdoptOldCounts++;
    if (!stale && fits) grid.falseHoldOldCounts++;
    const result=live.regroup(1,budget(2,next,l,r));
    if (fits) {
      assert.deepEqual(result,{kind:"applied",revision:2,charged:seq.length});
      grid.adopt++;
      const moves=seq.filter(i=>(i>=old)!==(i>=next)).length;
      grid.reassigned+=moves;
      if (moves) grid.changedPosition++;
    } else {
      assert.deepEqual(result,{kind:"hold",revision:1,reason:"capacity"});
      grid.hold++;
    }
    const pivot=fits?next:old;
    const pending=seq.slice();
    assert.deepEqual(live.stats().byPosition,load(pending,pivot));
    while (tickets.length) {
      const j=(old+next+l+2*r)%tickets.length;
      const ticket=tickets.splice(j,1)[0];
      pending.splice(j,1);
      ticket.release();
      ticket.release();
      grid.releaseChecks++;
      assert.deepEqual(live.stats().byPosition,load(pending,pivot));
      assert.equal(base.stats().active,pending.length);
    }
    assert.equal(live.stats().active,0);
    assert.equal(base.stats().workspaces,0);
  }
}
if (action) {
  assert.deepEqual(JSON.parse(readFileSync(file,"utf8")).grid,grid);
  console.log("Verified all interval changes and releases against the stored grid.");
} else {
  console.log(JSON.stringify({experiment:1,node:process.version,grid},null,2));
}
