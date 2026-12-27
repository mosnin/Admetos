// Compare packed SDK plans with a separate dynamic program over prefix trees.
// node scripts/sdk-range-price.mjs <kit>/field-notes [--small] [--check REPORT]
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const small = process.argv.includes("--small");
const [project,action,file] = process.argv.slice(2).filter(s => s !== "--small");
assert(project && (!action || action==="--check" && file));
const req = createRequire(resolve(project,"package.json"));
const { replayWriters } = await import(pathToFileURL(req.resolve("@admetos/sdk/owners")));
const uuid = i => "d0000000-0000-4000-8000-" + String(i).padStart(12,"0");
const root = { ownerVersion:1, geometryVersion:1, appId:"demo", prefix:"", ownerId:uuid(1), treeId:uuid(1) };
const children = new Map();

function* cuts(size,first=0,label=1) {
  if (size===1) yield { first,end:first+1,label };
  for (let i=1; i<size; i++) {
    for (const left of cuts(i,first,label*2)) for (const right of cuts(size-i,first+i,label*2+1)) {
      yield { first, end:first+size, label, left, right };
    }
  }
}
function history(tree) {
  children.clear();
  const facts = [];
  function visit(p,parent) {
    if (!p.left) return;
    const child = (s,part) => ({ ...root,prefix:parent.prefix+s,ownerId:uuid(part.label) });
    const left = child("0",p.left), right = child("1",p.right);
    children.set(parent.ownerId,[left.ownerId,right.ownerId]);
    visit(p.left,left); visit(p.right,right);
    facts.push({ splitVersion:1, parent,left,right, recordedAt:"2026-12-01T00:00:00.000Z",
      review:{reference:"split",maxRows:0,maxSharedRows:0}, counts:{parent:0,left:0,right:0,shared:0} });
  }
  visit(tree,root);
  return replayWriters(root,facts);
}

function* weights(size,list=[]) {
  if (list.length===size) yield list;
  else for (const w of [0,1,4]) yield* weights(size,[...list,w]);
}

const priceUnit = 128;
const tuple = (base,total) => ({ base,total });
function supplies(tree,loads,settings) {
  // Cheapest cost for exactly k moves. A parent left open can divide k
  // between the two sides in any way. Closing it requires both sides shut.
  if (!tree.left) return tuple([0],1);
  const a = supplies(tree.left,loads,settings), b = supplies(tree.right,loads,settings);
  const best = Array(a.base.length+b.base.length-1).fill(Infinity);
  for (let i=0; i<a.base.length; i++) for (let j=0; j<b.base.length; j++) {
    best[i+j] = Math.min(best[i+j],a.base[i]+b.base[j]);
  }
  const slice = loads.slice(tree.first,tree.end);
  const shared = slice[0].sharedBytes;
  const cost = shared + slice.reduce((n,l) => n+l.bytes-l.sharedBytes,0);
  const units = slice.reduce((n,l) => n+l.units,0);
  const possible = slice.every(l => l.agreement===slice[0].agreement) &&
    units<=settings.maxUnits && cost+shared<=settings.maxBytes;
  if (possible) {
    assert.equal(best.length,slice.length-1);
    best.push(best.at(-1)+cost);
  }
  return tuple(best,a.total*b.total+Number(possible));
}

function check(n) {
  const tally = { n, trees:0, reviews:0, legalSets:0, targets:0, breakpoints:0,
    constrained:0, zeroStepInstances:0, checks:0, verifiedSteps:0 };
  const snapshot = "quiet";
  for (const tree of cuts(n)) {
    const historyIndex = history(tree);
    tally.trees++;
    for (const seq of weights(n)) {
      const units = seq.map((w,i) => 1+(i+w)%3);
      let tag = 1;
      const labels = seq.map((w,i) => String(i>0 && w===1 && seq[i-1]!==1 ? ++tag : tag));
      for (const [caseId,shared] of [0,3,1,2,1].entries()) {
        const loads = historyIndex.leaves.map(({ownerId},i) => ({
          snapshot, ownerId, units:units[i], agreement:caseId===4 ? labels[i] : "one",
          records:Number(seq[i]>0), rows:Number(seq[i]>0)+Number(shared>0),
          sharedRows:Number(shared>0), bytes:(seq[i]+shared)*priceUnit, sharedBytes:shared*priceUnit,
        }));
        const request = { loads, snapshot, targetWriters:1, maxCopiedBytes:100000,
          maxUnits:caseId===2 ? Math.floor(2*n/3)+2 : 3*n, maxRows:2*n, maxSharedRows:1,
          maxBytes:(caseId===3 ? 4+n : 100)*priceUnit };
        const { base:prices, total } = supplies(tree,loads,request);
        const distinct = new Set(prices);
        tally.reviews++;
        tally.legalSets+=total;
        tally.targets+=prices.length;
        tally.breakpoints+=distinct.size;
        tally.constrained+=Number(prices.length<n);
        tally.zeroStepInstances+=Number(prices.length!==distinct.size);
        const result = historyIndex.planJoins(request);
        assert.equal(result.minimumWriters,n-prices.length+1);
        assert.equal(result.after,result.minimumWriters);
        let paid = 0;
        const active = new Set(loads.map(l=>l.ownerId));
        for (const [j,step] of result.steps.entries()) {
          const pair = children.get(step.parentId);
          for (const side of pair) assert(active.delete(side));
          active.add(step.parentId);
          paid += step.counts.targetBytes;
          assert.equal(paid,prices[j+1]);
          tally.verifiedSteps++;
        }
        assert.equal(paid,prices.at(-1));
        // Every change of the affordable count, with its nearest lower budget.
        for (const cost of distinct) for (const maxCopiedBytes of cost ? [cost-1,cost] : [0]) {
          const plan = historyIndex.planJoins({ ...request,maxCopiedBytes });
          const k = prices.findLastIndex(price => price<=maxCopiedBytes);
          assert.equal(plan.after,n-k);
          assert.equal(plan.copiedBytes,prices[k]);
          assert.equal(plan.nextBytes,k+1<prices.length ? prices[k+1]-prices[k] : null);
          assert.equal(plan.reason,k===n-1 ? "target" : k+1===prices.length ? "constraints" : "budget");
          tally.checks++;
        }
      }
    }
  }
  return tally;
}
const grid = Array.from({length:small ? 3 : 5},(_,i) => check(i+2));
const totals = Object.fromEntries(Object.keys(grid[0]).slice(1).map(k => [k,grid.reduce((s,item)=>s+item[k],0)]));
if (!small) assert.deepEqual([totals.trees,totals.reviews,totals.targets,totals.legalSets],[64,172440,773648,983662]);
if (action) {
  assert.deepEqual(grid,JSON.parse(readFileSync(file,"utf8")).grid.slice(0,grid.length));
  console.log("Verified",totals.reviews,"writer cost reviews and",totals.checks,"budget thresholds.");
} else console.log(JSON.stringify({experiment:1,node:process.version,grid,totals},null,2));
