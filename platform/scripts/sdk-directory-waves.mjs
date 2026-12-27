// Lower bound on envelopes when all releases in a wave are known at once.
// Use only installed public SDK exports, validate the synthetic directory identifiers.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(process.argv[2]);
const local = createRequire(join(root, "package.json"));
async function load(spec) {
  const file = local.resolve(spec);
  assert(file.startsWith(root + sep));
  return import(pathToFileURL(file).href);
}
const { principalHome } = await load("@admetos/sdk/lifecycle");
const { geometry } = await load("@admetos/sdk/geometry");
const { UserId, AgentId, OrgId } = await load("@admetos/contracts");

const capacity = 32;
const depths = [0, 6, 12, 24];
const rows = [];
for (const count of [5, 4096]) {
  for (const [actors, workspaces] of [["agent",1],["people",1],["people",Math.min(128,count)],["people",count]]) {
    if (rows.some(x => x.count === count && x.actors === actors && x.workspaces === workspaces)) continue;
    const questions = Array.from({length: count}, (_,i) => {
      const org = OrgId.parse("org_" + String(i % workspaces).padStart(8,"0"));
      const actor = actors === "agent" ? { kind:"agent", id:AgentId.parse("agt_0000000000000000") }
        : { kind:"person", id:UserId.parse("usr_" + String(i).padStart(9,"0")) };
      return { org, home:parseInt(principalHome("demo",org,actor).slice(3),16) };
    });
    for (const width of count===5 ? [5] : [16,256]) {
      const costs = [];
      for (const depth of depths) {
        const cut = geometry({ geometryVersion:1, revision:1, depth, splits:[] });
        let calls = 0, singletons = 0, largest = 0;
        for (let start=0; start<count; start+=width) {
          const partitions = new Map();
          for (const {org,home} of questions.slice(start,start+width)) {
            const key = org+"/"+cut.cell(home);
            partitions.set(key,(partitions.get(key)??0)+1);
          }
          for (const n of partitions.values()) {
            calls += Math.ceil(n/capacity);
            singletons += Number(n%capacity === 1);
            largest = Math.max(largest,Math.min(n,capacity));
          }
        }
        if (workspaces === count) assert.equal(calls,count);
        if (actors==="agent") assert.equal(calls,count/width * Math.ceil(width/capacity));
        costs.push({depth,calls,singletons,largest});
      }
      rows.push({count,actors,workspaces,width,costs});
    }
  }
}
console.log(JSON.stringify({experiment:1,node:process.version,capacity,rows},null,2));
