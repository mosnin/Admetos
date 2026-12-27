// Installed API, synthetic decisions only. This deliberately unbalanced chain
// stresses recovery depth. It does not move records or measure service load.
// node --max-old-space-size=4096 scripts/sdk-range-depth.mjs <kit>/field-notes [--max] [--check REPORT]
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const maximum = process.argv.includes("--max");
const [project, action, report] = process.argv.slice(2).filter(arg => arg !== "--max");
assert(project && (!action || action === "--check" && report));
const req = createRequire(resolve(project, "package.json"));
const sdk = name => import(pathToFileURL(req.resolve("@admetos/sdk/" + name)));
const { address } = await sdk("geometry");
const { recoverWriters, replayWriters } = await sdk("owners");
const started = performance.now();
const n = maximum ? 65536 : 512, width = (1 << 24) / n;
let serial = 0;
const next = () => "e0000000-0000-4000-8000-" + String(++serial).padStart(12,"0");
const treeId = next();
const root = { ownerVersion: 1, geometryVersion: 1, prefix: "", appId: "demo", treeId, ownerId: treeId };
const recordedAt = "2026-12-01T00:00:00.000Z";
const review = { reference: "geometry", maxRows: n, maxSharedRows: 0 };
const joins = { ...review, maxBytes: n * 128 };
const history = [], expected = [];
let current = root, low = null;
function range(lower,upper) {
  return { ...root, ownerVersion: 2, ownerId: next(), anchorId: treeId, lower, upper };
}
for (let i=1; i<n; i++) {
  const at = { home: i * width };
  const left = range(low, at), right = range(at, null);
  history.push({ splitVersion: 2, parent: current, left, right, recordedAt, review,
    cut: { at, leftRecords: 1, rightRecords: n-i },
    counts: { parent: n-i+1, left: 1, right: n-i, shared: 0 } });
  expected.push(left.ownerId);
  current = right;
  low = at;
}
expected.push(current.ownerId);

function census(label, facts, size, select) {
  const t = performance.now();
  const active = replayWriters(root,facts);
  const disk = new Map();
  for (const fact of facts) {
    if ("splitVersion" in fact) disk.set(fact.parent.ownerId, fact);
    else {
      disk.set(fact.pair.left.ownerId, fact);
      disk.set(fact.pair.right.ownerId, fact);
    }
  }
  const maxFiles = facts.length + size;
  let opened = 0;
  const scanned = recoverWriters(root,{maxFiles, read(w) {
    opened++;
    return disk.get(w.ownerId) ?? null;
  }});
  assert.equal(opened,maxFiles);
  assert.deepEqual(scanned.leaves,active.leaves);
  assert.deepEqual(scanned.pairs,active.pairs);
  assert.equal(active.leaves.length,size);
  assert.equal(active.pairs.length,Number(size>1));
  assert.equal(active.partition.boundaries.length,size-1);
  if (size>1) {
    assert.deepEqual(active.leaves.map(w=>w.ownerId),expected);
    assert.equal(active.pairs[0].left.ownerId,expected[n-2]);
    assert.equal(active.pairs[0].right.ownerId,expected[n-1]);
  }
  for (let i=0; i<n; i++) {
    const point = address("org_example1","urn:admetos:demo:profile:"+i);
    assert.equal(active.locate(point).ownerId,select(point));
    assert.equal(scanned.locate(point).ownerId,select(point));
  }
  console.error(label,"reports",facts.length,"leaves",size,"elapsedMs",Math.round(performance.now()-t));
}
census("split", [...history].reverse(), n, p => expected[Math.floor(p.home/width)]);
for (let i=n-2; i>=0; i--) {
  const {parent,left} = history[i];
  const ownerId = next(), target = { ...parent, ownerId, ...(i ? {} : {treeId:ownerId}) };
  const count = n-i, bytes = count * 128;
  const fact = { joinVersion: 1, recordedAt, review: joins, pair: { parent, left, right: current }, target,
    counts: { left: 1, right: count-1, target: count, shared: 0, sourceBytes: bytes, targetBytes: bytes, sharedBytes: 0 } };
  history.push(fact,fact);
  current = target;
}
assert.equal(serial, 3*n-2);
census("joined", history.reverse(), 1, () => current.ownerId);
assert.equal(current.treeId,current.ownerId);
assert.notEqual(current.treeId,treeId);
assert.throws(()=>replayWriters(root,[history[0],...history]),/Conflicting/);
const outcomes = { positions:n, depth:n-1, decisions:2*(n-1), reports:history.length,
  identities:serial, before:n, available:1, after:1, checked:4*n, bindingsRead:(2*n-1)+serial };
if (action) {
  assert.deepEqual(outcomes,JSON.parse(readFileSync(report,"utf8")).outcomes);
  console.log("Recovered",outcomes.depth,"nested decisions in both directions.");
} else {
  console.log(JSON.stringify({experiment:1,node:process.version,platform:process.platform,arch:process.arch,
    elapsedMs:Math.round(performance.now()-started),peakKiB:process.resourceUsage().maxRSS,outcomes},null,2));
}
