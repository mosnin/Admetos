// Linux, Node 22.13+ or 24, Python 3. Synthetic, temporary files only.
// node scripts/sdk-range-move.mjs <kit>/field-notes [ranges-billion-independent.json]
// Or pass --join for a fixed return, --plan for a priced return or --archive for a new workspace.
// Stop only disposable child
// processes in this temporary fixture. Reopen from the retained
// parent and check the files independently before authorizing new work.
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const [project, source, phase] = process.argv.slice(2);
const returning = source==="--join" || source==="--plan";
const transferring = source==="--archive" || source==="--archive-stop";
assert(project && process.platform==="linux","Use an installed application on Linux");
const req = createRequire(resolve(project,"package.json"));
const load = name => import(pathToFileURL(req.resolve("@admetos/"+name)));
const { initializeOwner, openWriter, OwnerUnavailable, splitRange, writerDecision, writerIndex } = await load("sdk/owners");

function database(path,fresh=false) {
  assert.equal(existsSync(path),!fresh,"Expected the original private file");
  const db = new DatabaseSync(path);
  db.exec("PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; PRAGMA cache_size=16");
  return db;
}
const label = (dir,w) => join(dir,w.ownerId===w.treeId?"root.db":w.ownerId+".db");
const image = db => db.prepare("SELECT k,v,queue,at FROM admetos_sdk_v1 ORDER BY k").all();
const reviewFor = (first,end) => ({reference:"trial-"+first+"-"+end,maxRows:400,maxSharedRows:3});

function interrupt() {
  const {dir,root,cut} = JSON.parse(readFileSync(0,"utf8"));
  const db = database(label(dir,root));
  const children = [];
  let copied=0;
  function stop() {
    assert.equal(children.length,2);
    writeSync(1,JSON.stringify({phase,copied,children}));
    process.kill(process.pid,"SIGKILL");
    throw Error("expected child termination");
  }
  const adapter = {
    prepare(sql) {
      const statement = db.prepare(sql);
      if (!/^INSERT INTO adm_(left|right)\.admetos_sdk_v1 SELECT /.test(sql)) return statement;
      return { run(...args) {
        const result = statement.run(...args);
        if (++copied===110 && phase==="copy") stop();
        return result;
      }};
    },
    exec(sql) {
      if (sql==="COMMIT") {
        assert.equal(image(db).length,1);
        assert.equal(copied,370);
        if (phase==="after") db.exec(sql);
        stop();
      }
      db.exec(sql);
    },
  };
  splitRange(adapter,root,{
    review:reviewFor(0,104),cut,pathFor(child) { children.push(child); return label(dir,child); },
  });
  throw Error("interruption missed");
}

function stopAndInspect(where,dir,root,cut,before) {
  const child = spawnSync(process.execPath,["--no-warnings",import.meta.filename,project,"--interrupt",where],{
    input:JSON.stringify({dir,root,cut}),encoding:"utf8",timeout:30_000,
  });
  assert(!child.error,child.error?.message);
  assert.equal(child.signal,"SIGKILL",child.stderr);
  const {phase,copied,children} = JSON.parse(child.stdout);
  assert.equal(phase,where);
  const db=database(label(dir,root));
  const decision=writerDecision(db,root);
  const committed=where==="after";
  assert.equal(!!decision,committed);
  assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check,"ok");
  if (!committed) assert.deepEqual(image(db),before);
  const parentRows=image(db).length-1;
  db.close();
  const sizes=[];
  for (const [i,w] of children.entries()) {
    const file=database(label(dir,w));
    assert.equal(file.prepare("PRAGMA integrity_check").get().integrity_check,"ok");
    if (committed) {
      assert.deepEqual(w,i ? decision.right : decision.left);
      assert.equal(writerDecision(file,w),null);
      sizes.push(image(file).length-1);
    } else {
      assert.equal(file.prepare("SELECT COUNT(*) AS n FROM sqlite_schema").get().n,0);
      sizes.push(0);
    }
    file.close();
  }
  return {phase,copied,committed,parentRows,sizes};
}

async function trial(dir,fixture) {
  const { ObjectUrn, OperationKey, PreparedOperationKey, RecordReceipt } = await load("contracts");
  const { mockIssuer, TEST_ORG, TEST_AGENT, recordingBus } = await load("conformance");
  const { SDK_VERSION, defineApp, routeApp, serveApp, z } = await load("sdk/app");
  const { appAudience } = await load("sdk/auth");
  const { address } = await load("sdk/geometry");
  const { lifecycle } = await load("sdk/lifecycle");
  const { outbox } = await load("sdk/outbox");
  const { minimizeRangePeak, planRangeGrowth, rangeSurvey } = await load("sdk/ranges");
  const { records, retireReceipts } = await load("sdk/records");
  const { memoryStore } = await load("sdk/storage");

  const orgId="org_example1", appId="demo", scopes=["openid","context:read","context:write","events:publish"];
  const target={argument:"urn"};
  const read={agents:true,policy:{effect:"read",target},scopes:["context:read"]};
  const value=z.strictObject({title:z.string()});
  const app=defineApp({
    manifest:{
      manifestVersion:1,id:appId,name:"Demo",description:"Synthetic range trial",
      homepage:"https://demo.example",publisher:{name:"Demo",url:"https://demo.example"},
      auth:{redirectUris:["https://demo.example/cb"],scopes,agents:{scopes:["context:read","context:write"]}},
      mcp:{url:"https://demo.example/mcp"},
      objects:[{kind:"profile",is:"document",url:"https://demo.example/profiles/{id}"}],
      events:{publishes:[{type:"com.admetos.demo.profile.changed"}],subscribes:[]},
    },
    tools:{
      prepare:{...read,description:"Prepare a change.",input:z.strictObject({urn:ObjectUrn}),
        output:z.strictObject({operationKey:PreparedOperationKey,...(transferring?{version:z.number().int(),value:value.nullable()}:{})})},
      save:{agents:true,description:"Change a profile.",scopes:["context:write"],
        policy:{effect:"write",target},keyArgument:"requestId",
        input:z.strictObject({urn:ObjectUrn,requestId:OperationKey,title:z.string()}),output:RecordReceipt},
      proof:{...read,description:"Check a receipt.",input:z.strictObject({urn:ObjectUrn,requestId:OperationKey}),
        output:z.strictObject({receipt:RecordReceipt.nullable()})},
    },
  });
  const transfer=transferring ? await import("./sdk-range-archive.mjs") : undefined;
  const port=transfer && (await load("sdk/archive")).portableRecords(app,[{kind:"profile",schema:value,schemaVersion:1}]);
  if (source==="--archive-stop") transfer.interrupt(phase,port);
  const issuer=await mockIssuer();
  const verification={issuer:issuer.issuer,jwks:issuer.jwks};
  const auth={audience:appAudience(appId),scope:"context:read context:write"};
  const person=await issuer.accessToken({...auth,org:{...TEST_ORG,id:orgId}});
  const agent=await issuer.agentToken({...auth,org:orgId});
  const denied=await issuer.agentToken({...auth,org:orgId,agent:{id:"agt_other0002",name:"Other"}});
  const registry=lifecycle(app);
  const authority=memoryStore();
  function enroll(tx) {
    assert(registry.enroll(tx,{orgId,userId:"usr_test0001",role:"admin"}));
    assert(registry.admitAgent(tx,orgId,TEST_AGENT.id));
  }
  authority.transaction(tx=>{
    registry.install(tx,{orgId,accountsId:"ins_demo",scopes,expectedRevision:0});
    enroll(tx);
  });
  function refresh(store,first=false) {
    const snapshot=authority.transaction(tx=>registry.snapshot(tx,orgId,60_000));
    store.transaction(tx=>{
      assert(registry.applySnapshot(tx,orgId,snapshot));
      if (first) enroll(tx);
    });
  }
  const time=Date.now();
  const current = (tx,r) => registry.authorize(tx,r);
  const authorize = store => r=>store.transaction(tx=>current(tx,r));
  function serve(store,ownsRecord) {
    const items=records({app,kind:"profile",schema:value,schemaVersion:1,current,store,event:"changed",
      retainPreparedForMs:60_000,now:()=>time});
    const handlers={
      async prepare(ctx) {
        const {operationKey,version,value}=await items.prepare(ctx);
        return transferring ? {operationKey,version,value} : {operationKey};
      },
      save(ctx,args) { return items.change(ctx,0,{title:args.title}); },
      proof(ctx,args) { return {receipt:items.receipt(ctx,args.requestId)}; },
    };
    return serveApp(app,{...verification,ownsRecord,authorize:authorize(store),handlers});
  }
  async function call(endpoint,token,name,input,expected=200) {
    const response=await endpoint.fetch(new Request(app.manifest.mcp.url,{
      method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},
      body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:input}}),
    }));
    assert.equal(response.status,expected);
    if (expected!==200) return;
    const {result}=await response.json();
    assert(result && !result.isError,JSON.stringify(result?.content));
    return result.structuredContent;
  }

  assert.equal(fixture.records,1_000_000_000);
  const {home,ids}=fixture.outcomes.mostPopulated;
  assert.equal(ids.length,104);
  const points=ids.map(id=>address(orgId,"urn:admetos:demo:profile:"+id));
  for (const [j,p] of points.entries()) {
    assert.equal(p.home,home);
    if (j) assert(points[j-1].subject<p.subject);
  }

  const primary=database(join(dir,"root.db"),true);
  const root=initializeOwner(primary,appId);
  const initial=openWriter(primary,root);
  refresh(initial,true);
  const before=serve(initial);
  const receipts=[],writes=[];
  for (const [i,p] of points.entries()) {
    const token = i%2 ? agent : person;
    const urn = p.subject;
    const {operationKey} = await call(before,token,"prepare",{urn});
    const input={urn,requestId:operationKey,title:"Profile "+i};
    const receipt=RecordReceipt.parse(await call(before,token,"save",input));
    assert.equal(receipt.subject,urn);
    assert.equal(receipt.principal.kind,i%2 ? "agent" : "person");
    if (transferring) {
      const seen=await call(before,token,"prepare",{urn});
      assert.deepEqual(seen.value,{title:input.title});
      assert.equal(seen.version,1);
    }
    writes.push({token,input});
    receipts.push(receipt);
  }
  assert.equal(new Set(receipts.map(r=>r.id)).size,104);
  const evidence=transfer?.start(port,orgId,authority.transaction(tx=>registry.grant(tx,orgId)),root,primary);
  const oldRows=image(primary);
  assert.equal(oldRows.length,368);
  writeFileSync(join(dir,"source.json"),JSON.stringify(oldRows));
  primary.close();
  const sample={appId,domain:"profiles",prefix:"",snapshot:"trial-1",records:104,units:104};
  const scan=rangeSurvey(sample,8,[{home,records:104,units:104}]);
  const plan=scan.refine(sample,points.map(p=>({...p,units:1})));
  const optimum=minimizeRangePeak(sample,8,[{weight:1,records:104}]);
  assert.equal(scan.whole.peak,104);
  assert.equal(plan.peak,13);
  assert.equal(optimum.peak,plan.peak);
  const resolveReview=choice=>choice.bind(sample,choice.boundaries.map(({rank,unitsBefore})=>({
    rank,unitsBefore,previous:{...points[rank-1],units:1},next:{...points[rank],units:1},
  })));
  assert.deepEqual(plan.partition,resolveReview(optimum));
  const window={current:{rangeVersion:1,appId,prefix:"",boundaries:[]},occupancy:[{records:104,units:104}],
    maxAffectedRecords:104,maxPositions:8};
  const weights=[{records:104,weight:1}];
  const hold=planRangeGrowth(sample,{...window,maxAffectedRecords:103},weights);
  assert.deepEqual(resolveReview(hold),{partition:window.current,steps:[]});
  const proposal=planRangeGrowth(sample,window,weights);
  const schedule=resolveReview(proposal);
  assert.deepEqual(schedule.partition,plan.partition);
  assert.equal(proposal.affectedRecords,104);
  assert.equal(proposal.recordCopies,"312");
  assert.equal(proposal.fixedSplits,0);
  assert.equal(proposal.maxDepth,3);
  // The SDK plan supplies the exact cut. Independently check it against
  // the original ordering before resolving any new file names.
  const options=(i,first,end)=>{
    const {cut,position}=schedule.steps[i];
    assert.equal(position,0);
    const mid=(first+end)/2;
    assert.deepEqual(cut,{at:points[mid],leftRecords:mid-first,rightRecords:end-mid});
    return {cut,review:reviewFor(first,end),pathFor:w=>label(dir,w)};
  };

  assert.equal(schedule.steps[0].parent,null);
  const split=options(0,0,104);
  const stops=["copy","before"].map(when=>stopAndInspect(when,dir,root,split.cut,oldRows));
  const watcher=database(label(dir,root));
  const cached=openWriter(watcher,root);
  stops.push(stopAndInspect("after",dir,root,split.cut,oldRows));
  assert.throws(()=>cached.transaction(()=>{}),OwnerUnavailable);
  const first=writerDecision(watcher,root);
  assert.deepEqual(splitRange(watcher,root,split),first);
  assert.throws(()=>splitRange(watcher,root,{...split,cut:{...split.cut,at:points[51]}}),/another review/);
  watcher.close();

  const history=[first];
  const bounds=[[0,104]];
  let unchanged=0;
  for (let i=1; i<schedule.steps.length; i++) {
    const {step,side}=schedule.steps[i].parent;
    const ancestor=history[step];
    const parent=ancestor[side];
    const [a,b]=bounds[step];
    const mid=a+ancestor.cut.leftRecords;
    const [start,end]=side==="left" ? [a,mid] : [mid,b];
    const db=database(label(dir,parent));
    const decision=splitRange(db,parent,options(i,start,end));
    assert.deepEqual(writerDecision(db,parent),decision);
    assert.equal(image(db).length,1);
    history.push(decision);
    bounds.push([start,end]);
    db.close();
    // Reopen the whole partial directory from durable decisions every time.
    const restored=history.map(({parent})=>{
      const db=database(label(dir,parent));
      try { return writerDecision(db,parent); } finally { db.close(); }
    });
    const partial=writerIndex(root,restored.reverse());
    assert.equal(partial.leaves.length,i+2);
    const previous=writerIndex(root,history.slice(0,-1));
    for (const [rank,point] of points.entries()) {
      const w=partial.locate(point);
      if (start<=rank && rank<end) {
        assert.deepEqual(w,rank-start<decision.cut.leftRecords?decision.left:decision.right);
      } else {
        assert.deepEqual(w,previous.locate(point));
        unchanged++;
      }
    }
  }
  assert.equal(bounds.reduce((n,[a,b])=>n+b-a,0),Number(proposal.recordCopies));
  const index=writerIndex(root,[...history].reverse());
  assert.equal(index.leaves.length,8);
  assert.equal(readdirSync(dir).filter(p=>p.endsWith(".db")).length,19);

  // Read-only reconstruction from files and original source rows before any
  // post-move refresh, receipt retirement, or delivery. No SDK in the verifier.
  const files=JSON.parse(execFileSync("python3",["-IBS",join(import.meta.dirname,"sdk-range-files.py"),dir],{
    encoding:"utf8",
  }));
  assert.equal(unchanged,416);
  const committedCopies=history.reduce((s,d)=>s+d.counts.left+d.counts.right,0);
  assert.equal(files.committedRows,committedCopies);
  assert.equal(files.committedRecords,Number(proposal.recordCopies));
  const growth={heldAt:103,steps:schedule.steps.length,maxDepth:proposal.maxDepth,
    affectedRecords:proposal.affectedRecords,recordCopies:proposal.recordCopies,unchanged,committedCopies};
  const contraction=returning
    ? (await import("./sdk-range-join.mjs")).reunite(dir,root,points,oldRows) : undefined;
  const active=contraction?.index??index;
  const connections=[],stores=[],owners=new Map();
  for (const w of active.leaves) {
    const db=database(contraction?contraction.path(w):label(dir,w));
    connections.push(db);
    const store=openWriter(db,w);
    stores.push(store);
    refresh(store);
    owners.set(w.ownerId,serve(store,p=>active.locate(p).ownerId===w.ownerId));
  }
  const archive=evidence && await evidence.complete({
    dir,project,script:import.meta.filename,load,writers:index.leaves,connections,writes,
    scopes,appId,issuer,auth,TEST_ORG,TEST_AGENT,registry,serve,call,person,agent,address,
  });
  const at = p=>owners.get(active.locate(p).ownerId);
  let sends=0;
  const router=ownerFor=>routeApp(app,{...verification,authorize:authorize(authority),ownerFor});
  const ingress=router(p=>{ sends++; return at(p); });
  await call(ingress,denied,"save",writes[0].input,403);
  assert.equal(sends,0);
  if (active.leaves.length>1) {
    const wrong=router(()=>at(points.at(-1)));
    await call(wrong,person,"save",writes[0].input,403);
  }
  const served=Array(active.leaves.length).fill(0);
  for (const [i,{token,input}] of writes.entries()) {
    const proof = {urn:input.urn,requestId:input.requestId};
    assert.deepEqual((await call(ingress,token,"proof",proof)).receipt,receipts[i]);
    assert.equal((await call(ingress,i%2 ? person : agent,"proof",proof)).receipt,null);
    assert.deepEqual(await call(ingress,token,"save",input),receipts[i]);
    const j=active.leaves.indexOf(active.locate(points[i]));
    assert.equal(j,Math.floor(i/(104/active.leaves.length)));
    served[j]++;
  }
  assert.equal(sends,312);
  let retired=0;
  for (const store of stores) {
    const cleanup=step=>retireReceipts({appId,store,limit:4,now:()=>time+step});
    assert.equal(cleanup(59_999).deleted,0);
    let page;
    do { page=cleanup(60_000); retired+=page.deleted; } while (page.more);
  }
  assert.equal(retired,104);
  const bus=recordingBus({app:appId});
  for (const store of stores) {
    const drain=outbox({app,store,onRequest(){},eventsUrl:bus.eventsUrl,fetch:bus.fetch,clientId:appId,
      clientSecret:"fixture",current:(tx,target)=>registry.grant(tx,target.orgId,"events:publish")});
    for (let i=0;i<8/stores.length;++i) await drain.drain({batchSize:13});
    assert.equal(drain.nextAttemptAt(),undefined);
  }
  assert.equal(bus.sent.length,104);
  assert.deepEqual(bus.stored.map(r=>r.id).sort(),receipts.map(r=>r.eventId).sort());
  const all=connections.flatMap(image);
  assert.equal(all.filter(r=>r.queue!==null).length,0);
  assert.equal(all.length,104+4*stores.length);
  for (const db of connections) db.close();
  const outcomes={home,records:points.length,whole:scan.whole.peak,rangePeak:plan.peak,...(archive?{archive}:{}),
    principal:{person:52,agent:52},stops,decisions:history.length,growth,files,...(contraction?{contraction:contraction.data}:{}),served,sends,
    verified:receipts.length,otherActorMisses:writes.length,replayed:writes.length,
    retired,delivered:bus.stored.length,remaining:all.length};
  return {experiment:archive?5:source==="--plan"?4:contraction?3:2,node:process.version,sdk:SDK_VERSION,platform:process.platform,arch:process.arch,outcomes};
}

if (source==="--interrupt") {
  assert(["before","after","copy"].includes(phase));
  interrupt();
} else {
  const local=join(import.meta.dirname,"../docs/sdk/v1/evidence/ranges-billion-independent.json");
  const file=(returning||transferring?undefined:source)??(existsSync(local)?local:join(import.meta.dirname,"../architecture/evidence/ranges-billion-independent.json"));
  const fixture=JSON.parse(readFileSync(file,"utf8"));
  const dir=mkdtempSync(join(tmpdir(),"admetos-intervals-"));
  try { console.log(JSON.stringify(await trial(dir,fixture),null,2)); }
  finally { rmSync(dir,{recursive:true,force:true}); }
}
