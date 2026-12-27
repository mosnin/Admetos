// Uniform extreme. Validate the price independently using binary code lengths.
// node scripts/sdk-growth-size.mjs <kit>/field-notes [--check REPORT]
// Each position count runs in a fresh process. Timings are observations only.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [project, action, arg] = process.argv.slice(2);
const sizes=[1,3,513,32_769,65_279,65_280,65_536];
assert(project && (!action||arg && ["--case","--check"].includes(action)));
const records=Number.MAX_SAFE_INTEGER;

async function run(k) {
  assert(sizes.includes(k));
  const req=createRequire(resolve(project,"package.json"));
  const {planRangeGrowth}=await import(pathToFileURL(req.resolve("@admetos/sdk/ranges")));
  const sample={appId:"demo",domain:"records",prefix:"",snapshot:"integer-bound",records,units:records};
  const window={current:{rangeVersion:1,appId:"demo",prefix:"",boundaries:[]},
    occupancy:[{records,units:records}],maxPositions:k,maxAffectedRecords:records};
  const start=performance.now();
  const result=planRangeGrowth(sample,window,[{records,weight:1}]);
  const ms=+(performance.now()-start).toFixed(3);
  const rssKiB=process.resourceUsage().maxRSS;
  const {peak,affectedRecords,recordCopies,maxDepth,fixedSplits,loads,boundaries}=result;
  const p=BigInt(k),n=BigInt(records),cap=(n+p-1n)/p;
  const h=k===1?0n:BigInt((k-1).toString(2).length);
  // For p equally weighted leaves the minimum sum of depths is
  // p*h - (2^h-p). Only the last interval may be smaller than cap.
  // Its discount is largest if it is placed at depth h.
  const price=cap*(p*h-((1n<<h)-p))-(cap*p-n)*h;
  assert.equal(peak,Number(cap));
  assert.equal(maxDepth,Number(h));
  assert.equal(affectedRecords,k===1?0:records);
  assert.equal(recordCopies,price.toString());
  assert.equal(fixedSplits===0,(1n<<h)-p<=256n);
  assert.equal(loads.length,k);
  assert.equal(boundaries.length,k-1);
  for (let i=0;i<k;i++) {
    assert.equal(loads[i].records,i===k-1?Number(n-(p-1n)*cap):peak);
    if (i) assert.equal(boundaries[i-1].rank,i*peak);
  }
  return {outcome:{k,peak,maxDepth,recordCopies,fixedSplits},ms,rssKiB};
}

if (action==="--case") {
  console.log(JSON.stringify(await run(Number(arg))));
} else {
  const cases=sizes.map(k=>JSON.parse(execFileSync(process.execPath,
    [import.meta.filename,project,"--case",String(k)],{encoding:"utf8"})));
  const outcomes=cases.map(t=>t.outcome);
  if (action) {
    const prior=JSON.parse(readFileSync(arg,"utf8"));
    assert.deepEqual(outcomes,prior.outcomes);
    console.log("Confirmed exact prices up to 65,536 positions.");
  } else {
    console.log(JSON.stringify({experiment:1,node:process.version,platform:process.platform,arch:process.arch,
      records,outcomes,observed:cases.map(({outcome:{k},ms,rssKiB})=>({k,ms,rssKiB}))},null,2));
  }
}
