// Completely local. Use synthetic grants, disposable files and a recording event bus.
// Run with npm run test:ranges on Node 22.13+ or 24.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { formatUrn, RecordReceipt } from "@admetos/contracts";
import { mockIssuer, recordingBus, TEST_AGENT, TEST_ORG } from "@admetos/conformance";
import { routeApp, serveApp } from "@admetos/sdk/app";
import { appAudience } from "@admetos/sdk/auth";
import { address, admission } from "@admetos/sdk/geometry";
import { minimizeRangePeak, rangeAdmission, rangeSurvey } from "@admetos/sdk/ranges";
import {
  initializeOwner, inspectWriter, joinWriters, openWriter, OwnerUnavailable, recoverWriters, replayWriters, splitRange, writerChange,
} from "@admetos/sdk/owners";
import { memoryStore } from "@admetos/sdk/storage";
import { notes } from "./dist/contract.js";
import { createPublisher, noteHandlers, registry } from "./dist/server.js";

const appId = notes.manifest.id;
const orgs = [TEST_ORG.id, "org_west0001"].sort();
const point = (org, i) => address(org, formatUrn(appId, "note", "sample-" + i));

// Find two records in the same placement bucket in this generated app.
// The finite sample and temporary map are only for this exercise.
function neighbors() {
  const first = new Map();
  for (let i=0; i<32_768; i++) first.set(point(orgs[0],i).home, i);
  for (let i=0; i<32_768; i++) {
    const right = point(orgs[1],i);
    if (first.has(right.home)) return [point(orgs[0],first.get(right.home)),right];
  }
  throw Error("No shared home in this sample");
}
const [a,b] = neighbors();
assert.equal(a.home,b.home);

const issuer = await mockIssuer();
const verification = { jwks: issuer.jwks, issuer: issuer.issuer };
const auth = { audience:appAudience(appId), scope:"context:read context:write" };
const tokens = await Promise.all(orgs.map(async id => ({
  person:await issuer.accessToken({ ...auth, org:{ ...TEST_ORG,id } }),
  agent:await issuer.agentToken({ ...auth, org:id }),
})));
const directory = memoryStore();
const folder = mkdtempSync(join(tmpdir(),"notes-ranges-"));
const files = new Set();
const pathFor = leaf => join(folder,leaf.ownerId+".db");
function connect(path) {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA synchronous=FULL");
  files.add(db);
  return db;
}
function close(db) {
  db.close();
  files.delete(db);
}
function enroll(tx,orgId) {
  assert(registry.enroll(tx,{orgId,userId:"usr_test0001",role:"admin"}));
  assert(registry.admitAgent(tx,orgId,TEST_AGENT.id));
}
function authorize(store) {
  return request => store.transaction(tx=>registry.authorize(tx,request));
}
function refresh(stores) {
  for (const org of orgs) {
    // Both copies receive one observation from the independent authority.
    // This cannot reconcile diverging memberships or remove an erasure.
    const current = directory.transaction(tx=>registry.snapshot(tx,org,60_000));
    assert(current);
    for (const store of stores) store.transaction(tx=>assert(registry.applySnapshot(tx,org,current)));
  }
}
function service(store,ownsRecord) {
  return serveApp(notes,{
    ...verification,ownsRecord,authorize:authorize(store),
    handlers:noteHandlers({ store, current:(tx,request)=>registry.authorize(tx,request) }),
  });
}
async function call(endpoint,token,name,args,status=200) {
  const result = await endpoint.fetch(new Request(notes.manifest.mcp.url,{
    method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},
    body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}}),
  }));
  assert.equal(result.status,status);
  if (status!==200) return;
  const {result:rpc} = await result.json();
  assert(rpc && !rpc.isError);
  return rpc.structuredContent;
}

try {
  const original = join(folder,"original.db");
  const primary = connect(original);
  const root = initializeOwner(primary,appId);
  const single = openWriter(primary,root);
  for (const orgId of orgs) {
    const copy = directory.transaction(tx=>{
      registry.install(tx,{orgId,accountsId:"ins_local",scopes:notes.manifest.auth.scopes,expectedRevision:0});
      enroll(tx,orgId);
      return registry.snapshot(tx,orgId,60_000);
    });
    // A private transfer in this one process. Production needs authenticated
    // observations, independent withdrawal processing and current authorization.
    single.transaction(tx=>{
      assert(registry.applySnapshot(tx,orgId,copy));
      enroll(tx,orgId);
    });
  }
  const before = service(single);
  const work = [];
  for (const [i,p] of [a,b].entries()) {
    const bearer = i ? tokens[i].agent : tokens[i].person;
    const alternate = i ? tokens[i].person : tokens[i].agent;
    const args = { urn:p.subject,version:0,requestId:"same-key",value:{text:"Note "+i} };
    work.push({p,bearer,alternate,args,receipt:RecordReceipt.parse(await call(before,bearer,"save",args))});
  }

  // Publisher and writes are idle. Compare two choices using one closed sample.
  const sample = { appId,domain:"notes",prefix:"",snapshot:"local-1",records:2,units:2 };
  const survey = rangeSurvey(sample,2,[{home:a.home,records:2,units:2}]);
  const rows = [a,b].map(p=>({...p,units:1}));
  const exact = survey.refine(sample,rows);
  assert.equal(survey.whole.peak,2);
  assert.equal(exact.peak,1);
  const optimum = minimizeRangePeak(sample,2,[{records:2,weight:1}]);
  const bound = optimum.bind(sample,[{rank:1,unitsBefore:1,previous:rows[0],next:rows[1]}]);
  assert.deepEqual(bound,exact.partition);

  // This step is a separate operator decision. In production it also needs
  // a backup, a private path mapping, reliable storage and drained workers.
  const cut = { at:bound.boundaries[0],leftRecords:1,rightRecords:1 };
  const review = { reference:"local-1",maxRows:16,maxSharedRows:6 };
  const maintenance = connect(original);
  splitRange(maintenance,root,{review,cut,pathFor});
  close(maintenance);
  assert.throws(()=>single.transaction(()=>{}),OwnerUnavailable);
  close(primary);
  const change = writerChange(connect(original),root);
  assert.equal(change?.splitVersion,2);
  assert.equal(change.counts.shared,6);
  const index = replayWriters(root,[change]);
  const services = new Map(), stores = [];
  for (const leaf of index.leaves) {
    const store = openWriter(connect(pathFor(leaf)),leaf);
    stores.push(store);
    services.set(leaf.ownerId,service(store,p=>index.locate(p).ownerId===leaf.ownerId));
  }
  refresh(stores);
  assert.notEqual(index.locate(a).ownerId,index.locate(b).ownerId);
  // Independent local limits. A reviewed budget never moves storage.
  const base = admission({ total:8, perWorkspace:4, perCell:8 });
  const pressure = rangeAdmission(base,{ revision:1, partition:bound, limits:[4,4] });
  let sent=0;
  const after = routeApp(notes,{
    ...verification,admission:pressure,authorize:authorize(directory),
    ownerFor(p) { sent++; return services.get(index.locate(p).ownerId); },
  });
  const denied = await issuer.agentToken({...auth,org:orgs[0],agent:{id:"agt_other0002",name:"Other"}});
  await call(after,denied,"save",work[0].args,403);
  assert.equal(sent,0);
  for (const {bearer,alternate,args,receipt} of work) {
    const {urn,requestId} = args;
    assert.deepEqual(await call(after,bearer,"save",args),receipt);
    assert.deepEqual((await call(after,bearer,"receipt",{urn,requestId})).receipt,receipt);
    assert.equal((await call(after,alternate,"receipt",{urn,requestId})).receipt,null);
    assert.deepEqual((await call(after,alternate,"get",{urn})).value,args.value);
  }
  // This record did not exist during the sample.
  const fresh = {urn:formatUrn(appId,"note","added-later"),version:0,requestId:"same-key",value:{text:"New"}};
  const added = RecordReceipt.parse(await call(after,tokens[0].agent,"save",fresh));
  const bus=recordingBus({app:appId});
  for (const store of stores) {
    const publisher=createPublisher({
      store,eventsUrl:bus.eventsUrl,fetch:bus.fetch,clientId:"demo",clientSecret:"fixture",onRequest(){},
    });
    await publisher.drain({batchSize:5});
    assert.equal(publisher.nextAttemptAt(),undefined);
  }
  assert.equal(bus.sent.length,3);
  assert.equal(pressure.stats().active,0);
  assert.equal(base.stats().active,0);
  assert.deepEqual(bus.stored.map(e=>e.id).sort(),[added.eventId,...work.map(w=>w.receipt.eventId)].sort());
  // The workspace is quiet again. Pause both writers and publishers. A
  // separate decision replaces both files, leaving the original root retired.
  assert.equal(index.pairs.length,1);
  const pair = index.pairs[0];
  const resolve = w => w.ownerId === root.ownerId ? original : pathFor(w);
  const left = connect(resolve(pair.left)), right = connect(resolve(pair.right));
  const limits = {maxRows:32,maxSharedRows:6,maxBytes:1<<20};
  const snapshot = "local-2";
  // Both writers came from the same grant image and received the same
  // observations. The join verifies that image in the actual transaction.
  const loads = index.leaves.map((w,i)=>{
    const sample = inspectWriter(i===0?left:right,w,limits);
    return {...sample,snapshot,units:sample.records,agreement:"reviewed"};
  });
  const quote = maxCopiedBytes => index.planJoins({
    ...limits,snapshot,loads,maxUnits:3,maxCopiedBytes,targetWriters:1,
  });
  assert.equal(quote(0).reason,"budget");
  const proposal = quote(1<<20);
  assert.equal(proposal.after,1);
  assert.equal(proposal.steps[0].parentId,pair.parent.ownerId);
  const committed = joinWriters(left,pair,{
    review:{reference:"approved-return",...limits},expectedCounts:proposal.steps[0].counts,pathFor:resolve,
  });
  assert.deepEqual(committed.counts,proposal.steps[0].counts);
  for (const store of stores) assert.throws(()=>store.transaction(()=>{}),OwnerUnavailable);
  // Simulate a restart. Require the two immutable decisions to agree.
  const x = writerChange(left,pair.left), y = writerChange(right,pair.right);
  assert.deepEqual(x,committed);
  assert.deepEqual(y,x);
  const current = recoverWriters(root,{maxFiles:4,read(w) {
    const path = resolve(w);
    assert(existsSync(path));
    const db = connect(path);
    try { return writerChange(db,w); } finally { close(db); }
  }});
  assert.equal(current.leaves.length,1);
  const target = current.leaves[0];
  assert.notEqual(target.ownerId,root.ownerId);
  const final = openWriter(connect(resolve(target)),target);
  refresh([final]);
  const endpoint = service(final,p=>current.locate(p).ownerId===target.ownerId);
  const reunited = routeApp(notes,{
    ...verification,admission:base,authorize:authorize(directory),ownerFor:()=>endpoint,
  });
  await call(reunited,denied,"save",work[0].args,403);
  for (const {bearer,args,receipt} of [...work,{bearer:tokens[0].agent,args:fresh,receipt:added}]) {
    const {urn,requestId} = args;
    assert.deepEqual((await call(reunited,bearer,"receipt",{urn,requestId})).receipt,receipt);
    assert.deepEqual(await call(reunited,bearer,"save",args),receipt);
  }
  assert.equal(createPublisher({
    store:final,eventsUrl:bus.eventsUrl,fetch:bus.fetch,clientId:"demo",clientSecret:"fixture",onRequest(){},
  }).nextAttemptAt(),undefined);
  console.log("One shared home, two workspaces. Split and returned to one fresh writer. All three receipts and events verified.");
} finally {
  for (const db of files) db.close();
  rmSync(folder,{recursive:true,force:true});
}
