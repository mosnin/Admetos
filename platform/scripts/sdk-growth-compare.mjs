// node sdk-growth-compare.mjs <kit>/field-notes <inputs> <independent JSON>
// node sdk-growth-compare.mjs --from <independent JSON> <four previously saved reports>
//
// Two fresh processes for each mode. Ask the same questions in the same
// order within each process. Never assert that a timing must improve.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const [project,folder,name,...extra]=process.argv.slice(2);
const saved=project==="--from"?[name,...extra]:undefined;
assert(name && (saved?saved.length===4:extra.length===0));
const read=path=>JSON.parse(readFileSync(path,"utf8"));
const reference=read(saved?folder:name);
const {records,outcomes}=reference;
const {windows,histogram}=outcomes;
assert.equal(reference.method,"cpp17-python-heap");
const digest=createHash("sha256").update(JSON.stringify(outcomes)).digest("hex");
let node,platform,arch;
const sum=values=>+values.reduce((x,y)=>x+y,0).toFixed(3);
const script=fileURLToPath(new URL("./sdk-growth.mjs",import.meta.url));

function run(mode) {
  const args=[script,project,folder];
  if (mode==="reuse") args.push("--reuse");
  const result=spawnSync(process.execPath,args,{encoding:"utf8",stdio:["ignore","pipe","inherit"]});
  if (result.error) throw result.error;
  assert.equal(result.status,0);
  return JSON.parse(result.stdout);
}
const trials=["single","reuse","reuse","single"].map((mode,i)=>{
  const report=saved?read(saved[i]):run(mode);
  if (!i) ({node,platform,arch}=report);
  for (const [key,value] of Object.entries({mode,node,platform,arch,records})) {
    assert.equal(report[key],value);
  }
  assert.deepEqual(report.outcomes,outcomes);
  const {elapsedMs,rssKiB,sourceScans,runReads,builds,planAndBindMs}=report.observed;
  assert.equal(sourceScans,mode==="reuse"?2:windows.length);
  assert.equal(builds.length,mode==="reuse"?2:0);
  assert.equal(planAndBindMs.length,windows.length);
  // In the single mode, plan time includes building the index.
  return {mode,sourceScans,runReads,elapsedMs,rssKiB,buildMs:builds.length?sum(builds):null,
    planMs:sum(planAndBindMs.map(t=>t[0])),bindMs:sum(planAndBindMs.map(t=>t[1]))};
});
console.log(JSON.stringify({experiment:1,node,platform,arch,records,histogram,
  decisions:windows.length,digest,trials},null,2));
