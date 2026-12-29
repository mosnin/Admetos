// Rebuild the two synthetic demand windows in the installed TypeScript SDK.
// The input table contains only little-endian public experiment counts.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { canonicalJson } from "@admetos/contracts";
import { homeOf } from "@admetos/sdk/geometry";
import { workloadSurvey } from "@admetos/sdk/layouts";

const sha = b => createHash("sha256").update(b).digest("hex");
function read(name, limit) {
  const path = "/population/" + name;
  const entry = statSync(path);
  assert(entry.isFile() && entry.size > 0 && entry.size <= limit);
  return readFileSync(path);
}
const resultBytes = read("result.json", 512*1024);
const result = JSON.parse(resultBytes);
assert.equal(canonicalJson(result) + "\n", resultBytes.toString());
const { users } = result;
assert.equal(result.version, 1);
assert([1_000_000, 1_000_000_000].includes(users));
const full = users === 1_000_000_000;
const depth = 12, width = 2 ** 12, cells = 2 ** depth, space = cells * width;
const data = read("homes.le32", space*4);
assert.equal(data.length, space*4);
assert.equal(sha(data), result.homesSha256);
const fixture = JSON.parse(readFileSync("/geometry.json"));
if (full) assert.equal(result.homesSha256, fixture.matches.billionHomes);
const groups = Buffer.alloc(cells*4);
let homes = 0, records = 0;
for (let g=0; g<cells; g++) {
  let n = 0;
  for (let i=g*width; i<(g+1)*width; i++) {
    const q = data.readUInt32LE(i*4);
    if (q) homes++;
    n += q;
  }
  groups.writeUInt32LE(n,g*4);
  records += n;
}
assert.equal(records, users);
assert.equal(sha(groups), fixture.matches[full ? "billionGroups" : "millionGroups"]);
const hot = homeOf("org_example1","urn:admetos:demo:profile:0");
assert(data.readUInt32LE(hot*4)>0);
const capacity = full ? 550000 : 550;
const count = full ? 245000 : 260;
const verified = {};
for (const mode of ["multi_cell","single_home"]) {
  const extra = mode === "single_home" ? 2*capacity : 0;
  const window = { windowVersion:1, appId:"demo", domain:"profile",
    snapshot: "capacity-"+users+"-"+mode, start:0,end:60000,
    layout:{geometryVersion:1,revision:9,depth,splits:[]},
    expectedHomes:homes,maxNewSplits:4096,metrics:[
      {name:"records",capacity:count,expectedUnits:users},
      {name:"reads",capacity,expectedUnits:users+3*groups.readUInt32LE(0)+extra},
      {name:"writes",capacity,expectedUnits:users+7*groups.readUInt32LE((cells-1)*4)}
    ]};
  const stored = result[mode];
  assert.deepEqual(stored.window,window);
  const reports = read(mode+".ndjson",16*1024*1024);
  assert.equal(sha(reports),stored.reportSha256);
  const lines = reports.toString().split("\n");
  assert.equal(lines.pop(),"");
  assert.equal(lines.length,cells);
  assert.equal(stored.reports,cells);
  const survey = await workloadSurvey(window);
  const all = survey.partition();
  const fromRust = survey.collect();
  const load = [0,0,0];
  for (let g=0; g<cells; g++) {
    const part = survey.partition(g.toString(2).padStart(depth,"0"));
    for (let h=g*width; h<(g+1)*width; h++) {
      const q = data.readUInt32LE(h*4);
      if (!q) continue;
      load[0]=q;
      load[1]=(h<width ? 4*q : q)+(h===hot ? extra : 0);
      load[2]=h>=space-width ? 8*q : q;
      part.add(h,load);
      all.add(h,load);
    }
    assert.equal(canonicalJson(part.finish()),lines[g]);
    fromRust.add(JSON.parse(lines[g]));
  }
  const root=all.finish();
  assert.equal(sha(canonicalJson(root)),stored.rootSha256);
  for (const plan of [fromRust.finish(),survey.review([root])]) {
    const summary=plan.kind==="review"?{...plan,proposed:plan.proposed.layout}:plan;
    assert.deepEqual(summary, stored.plan);
  }
  assert.equal(stored.plan.kind,extra?"hold":"review");
  if (extra) {
    assert.equal(stored.plan.reason,"overloaded_home");
    assert.deepEqual(stored.plan.stats.examples,[hot]);
  }
  verified[mode] = { outcome:stored.plan.reason ?? stored.plan.kind,
    required:root.requiredSplits, before:root.peakBefore, after:root.peakAfter };
}
console.log(JSON.stringify({users,homes,reports:2*cells,result:sha(resultBytes),verified}));
