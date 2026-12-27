// Same observed 65,536 regions and load, two alternative split histories.
// node --max-old-space-size=4096 scripts/sdk-range-shrink.mjs <kit>/field-notes <growth inputs> [--chain] [--check REPORT]
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { endianness } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const chain = process.argv.includes("--chain");
const [project, source, action, report] = process.argv.slice(2).filter(a => a !== "--chain");
assert(project && source && (!action || action === "--check" && report));
assert.equal(endianness(),"LE");
const req = createRequire(resolve(project,"package.json"));
const { replayWriters } = await import(pathToFileURL(req.resolve("@admetos/sdk/owners")));
const sha = () => createHash("sha256");
const start = performance.now();
function words(name) {
  const bytes = readFileSync(resolve(source,name+".bin"));
  const hash = sha().update(bytes).digest("hex");
  return [new Uint32Array(bytes.buffer,bytes.byteOffset,bytes.byteLength / 4),hash];
}
const [homes,histogram] = words("homes"), [ranks,hotRankDigestById] = words("order");
const n = 65536, step = 256;
const unit = 192, common = 640, shared = 3, extra = 8990;
assert.equal(homes.length,n*step);
ranks.sort();
const prefix = [0], activity = [0];
let total = 0, popular = 0;
for (let i=0; i<n; i++) {
  for (let j=i*step; j<(i+1)*step; j++) total+=homes[j];
  assert(total>prefix[i]);
  while (popular<ranks.length && ranks[popular]<total) {
    assert(!popular || ranks[popular]>ranks[popular-1]);
    popular++;
  }
  prefix.push(total);
  activity.push(total+extra*popular);
}
assert([1_000_000,1_000_000_000].includes(total));
assert.equal(popular,total/1000);
assert.equal(popular,ranks.length);

const uuid = i => "b0000000-0000-4000-8000-" + String(i).padStart(12,"0");
const treeId = uuid(1);
const root = { ownerVersion:1, geometryVersion:1, appId:"demo", prefix:"", treeId, ownerId:treeId };
const recordedAt = "2026-12-01T00:00:00.000Z";
const review = { reference:"synthetic", maxRows:total+shared, maxSharedRows:shared };
const edge = i => ({home:i*step});
let branch = 2;
function child(a,b) {
  return { ...root, ownerVersion:2, ownerId:uuid(b===a+1 ? n+a : branch++), anchorId:treeId,
    lower:a===0 ? null : edge(a), upper:b===n ? null : edge(b) };
}
function directory() {
  const pending = [[0,n,root]], history = [];
  while (pending.length) {
    const [a,b,parent] = pending.pop();
    if (b===a+1) continue;
    const pivot = chain ? a+1 : (a+b)>>>1;
    const left = child(a,pivot), right = child(pivot,b);
    const leftRecords = prefix[pivot]-prefix[a], rightRecords = prefix[b]-prefix[pivot];
    history.push({splitVersion:2,parent,left,right,review,recordedAt,
      cut:{ at:edge(pivot), leftRecords,rightRecords },
      counts:{ parent:leftRecords+rightRecords+shared, left:leftRecords+shared, right:rightRecords+shared, shared }});
    pending.push([pivot,b,right],[a,pivot,left]);
  }
  assert.equal(history.length,n-1);
  assert.equal(branch,n);
  const directory = replayWriters(root,history.reverse());
  assert.equal(directory.leaves.length,n);
  assert.equal(directory.pairs.length,chain ? 1 : n/2);
  return directory;
}
const index = directory();
const replayMs = Math.round(performance.now()-start);
const snapshot = "observed";
const loads = index.leaves.map(({ownerId},i) => {
  assert.equal(ownerId,uuid(n+i));
  const records = prefix[i+1]-prefix[i];
  return { ownerId, records, rows:records+shared, sharedRows:shared, bytes:unit*records+common, sharedBytes:common,
    units:activity[i+1]-activity[i], snapshot, agreement:"fixed" };
});
const peak = loads.reduce((p,l) => Math.max(p,l.units),0);
const terms = { snapshot, loads, targetWriters:1, maxCopiedBytes:Number.MAX_SAFE_INTEGER,
  maxRows:total+2*shared, maxBytes:unit*total+2*common, maxUnits:activity[n], maxSharedRows:shared };
const runs = [ ["all",{}], ["leave4096",{targetWriters:4096}],
  ["onePass",{maxCopiedBytes:unit*total+common*n}],
  ["capacity",{maxRows:Math.ceil(total/2048)+2*shared,maxUnits:Math.max(peak,Math.ceil(activity[n]/1024))}] ];
const profiles = {};
for (const [label,overrides] of runs) {
  const result = index.planJoins({...terms,...overrides});
  const digest = sha();
  for (const {first,middle,end,units,records,counts} of result.steps) {
    assert.equal(units,activity[end]-activity[first]);
    assert.equal(records,prefix[end]-prefix[first]);
    assert.equal(counts.targetBytes,records*unit+common);
    digest.update([first,middle,end,units,records,counts.targetBytes].join(",")+"\n");
  }
  const {after,minimumWriters,reason,nextBytes,copiedBytes,copiedRows,recordCopies,savedSharedBytes,savedSharedRows} = result;
  profiles[label] = { after,minimumWriters,reason,nextBytes,copiedBytes,copiedRows,recordCopies,savedSharedBytes,
    savedSharedRows,steps:result.steps.length,digest:digest.digest("hex") };
}
assert.equal(profiles.all.after,1);
if (!chain) assert.equal(profiles.all.recordCopies,16*total);
const shape = chain ? "chain" : "balanced";
const outcomes = { histogram,hotRankDigestById,total,peak,units:activity[n],writers:n,
  firstChoices:index.pairs.length,unit,shared,common,extra,profiles };
if (action) {
  assert.deepEqual(outcomes,JSON.parse(readFileSync(report,"utf8")).outcomes[shape]);
  console.log("All cost profiles match at",total,"records in",shape,"history.");
} else console.log(JSON.stringify({experiment:1,node:process.version,platform:process.platform,arch:process.arch,
  replayMs,elapsedMs:Math.round(performance.now()-start),peakKiB:process.resourceUsage().maxRSS,shape,outcomes},null,2));
