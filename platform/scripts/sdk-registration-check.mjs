// Compare first contact and last-position admissions against the same installed app.
// All actors, keys, events and storage are local fixtures. The report contains no keys.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { deliveryWorker, deliveryClient } from "./sdk-delivery-fixture.mjs";
import { compileEvents, oldSelection, localEvents, localVersions, migrate, migrations } from "./sdk-worker-sql.mjs";

const {values:{control,upgrade},positionals}=parseArgs({allowPositionals:true,options:{control:{type:"string"},upgrade:{type:"boolean"}}});
if(upgrade && !control) throw Error("Use --upgrade with the previous service");
assert.equal(positionals.length,1,"Supply a built, installed Field Notes directory");
const root=resolve(positionals[0]), req=createRequire(join(root,"package.json"));
const use=name=>import(pathToFileURL(req.resolve("@admetos/"+name)));
const {AppManifest, manifestProblems}=await use("contracts");
const {webhookInbox}=await use("sdk/inbox");
const {eventsClient,createEvent}=await use("sdk/events");
const {sqliteStore}=await use("sdk/storage");
const version=JSON.parse(readFileSync(join(root,"node_modules/@admetos/sdk/package.json"))).version;
const manifest=JSON.parse(readFileSync(join(root,"dist/admetos-app.json")));
const filter="com.admetos.notes.note.*", type="com.admetos.notes.note.created";
const endpoint="https://notes.example.org/events";
const entry={filter,endpoint},exact={filter:type,endpoint};
const quiet={after_seconds:300,match:{}};
const watched={...entry,quiet};
const origin="https://bus.example.org";
assert.equal(manifest.id,"field-notes");
manifest.events.subscribes.push(entry,exact,watched,{filter:"com.admetos.events.subscription.quiet",endpoint});
assert.deepEqual(manifestProblems(AppManifest.parse(manifest)),[]);

const baseline={
  app:"164330effdb6ce6dbefb045dfd6a0788fe270bee82152b57c53fc94e1d1c92fb",
  queue:"971e1faf34664fc2d462ae2f1dc8769b48dc819b5be4ecf120b8376638b138e7",
  installations:"fdd37f2d33aca9ef71fa288dd786da2707598bebb467584beeb1f2c8133e93de",
  forget:"509fd53d2cee24e7a7d2655ab67a1ddc794c2f67e2043fc2c026077a411505f3",
};
const digest=data=>createHash("sha256").update(data).digest("hex");
const bundle=await compileEvents(deliveryWorker,control?{plugins:[{name:"previous",setup(build){
  oldSelection(build);
  build.onLoad({filter:/\/events\/src\/(app|queue|installations|forget)\.ts$/},({path})=>{
    const name=path.split("/").at(-1).slice(0,-3);
    const contents=readFileSync(join(control,name+".ts"),"utf8");
    assert.equal(digest(contents),baseline[name]);
    return {contents,loader:"ts"};
  });
}}]}:{});
const code=Object.fromEntries(Object.keys(baseline).map(name=>
  [name,digest(readFileSync(join(control??"apps/events/src",name+".ts")))]));
const now=1_800_000_000_000;
const state=new DatabaseSync(":memory:");
const store=sqliteStore(state);
const keys=new Map(), replies=[];
let lookups=0, entered=0;
const lifetime=orgId=>({installationId:"fixture/"+orgId,revision:1});
const inbox=webhookInbox({
  manifest, endpoint, store,
  lookup({orgId}) { lookups++; return keys.get(orgId); },
  current(_tx,orgId) { entered++; return lifetime(orgId); },
  apply(tx,event) { tx.put(event.orgid,String(Number(tx.get(event.orgid)??0)+1)); },
});
const total=org=>store.transaction(tx=>Number(tx.get(org)??"0"));

// Two simultaneous admissions. A watch can be delayed outside the database.
// Stop both inside the real handler after its reads and before its write.
let receive=req=>inbox.fetch(req), barrier;
const mf=localEvents(bundle.text,{
  RECEIVER:async request=>{
    assert.equal(request.url,endpoint);
    assert.equal(request.headers.get("authorization"),null);
    const response=await receive(request);
    replies.push(response.status);
    return response;
  },
  GATE:async()=>{
    assert(barrier);
    if(++barrier.count===2) barrier.resolve();
    await barrier.promise;
    return new Response(null,{status:204});
  },
});
const {api,local,step,offer,one,userEvent}=deliveryClient({
  mf,origin,now,eventsClient,createEvent,human:"usr_example1",
  eventId:"evt_first0001",subject:"urn:admetos:notes:note:demo",
});
const post=(org,path,data,loss)=>local(org,"/v1/"+path,{
  method:"POST",headers:{authorization:"Bearer test-reader","content-type":"application/json"},
  body:JSON.stringify(data),
},loss);
const active=async(db,org)=>(await db.prepare(
  "SELECT count(*) AS n FROM subscriptions WHERE orgid=? AND app=? AND disabled_at IS NULL"
).bind(org,manifest.id).first()).n;
const send=async event=>step(one(await step(await offer(event))));

async function immediate(db){
  const results=[];
  for(const timing of ["before","lost","after"]){
    const org="org_registration_"+timing, event=userEvent(org);
    const start=lookups, prior=entered, offset=replies.length;
    const {body}=await api(org,"POST","subscriptions",201,entry);
    assert(body.id && body.secret);
    const retain=()=>keys.set(org,{orgId:org,...lifetime(org),filter,secret:body.secret});
    if(timing==="after") retain();
    // The adapter has the response. It is not available to the app yet.
    assert.deepEqual(await send(event),[]);
    const {body:{subscriptions}}=await api(org,"GET","subscriptions",200);
    assert.equal(subscriptions.length,1);
    assert.equal(subscriptions[0].status,"active");
    assert(!("secret" in subscriptions[0]));
    const failures=(await api(org,"GET","failed-deliveries",200)).body.failures;
    assert.equal(failures.length,timing==="after"?0:1);
    if(failures.length) assert.equal(failures[0].status,401);
    if(timing==="before"){
      retain();
      const retry=await api(org,"POST","subscriptions/"+body.id+"/redeliver",202,{});
      assert.deepEqual(retry.body.redelivered,[failures[0].id]);
      assert.deepEqual(await step(one(retry.sent)),[]);
    }
    assert.equal(total(org),timing==="lost"?0:1);
    const answers=replies.slice(offset);
    assert.deepEqual(answers,timing==="lost"?[401]:timing==="before"?[401,204]:[204]);
    results.push({timing,active:await active(db,org),answers,initialFailures:failures.length,
      lookups:lookups-start,entered:entered-prior,committed:total(org)});
  }
  return results;
}

const client=control?null:await use("sdk/subscriptions");
const pending=async(db,org,at=now)=>(await db.prepare(
  "SELECT count(*) AS n FROM pending_webhooks WHERE orgid=? AND app=? AND expires_at>?"
).bind(org,manifest.id,at).first()).n;
const preparation=org=>({webhookVersion:1,orgId:org,appId:manifest.id,...entry});

function host(orgId) {
  const saved=new Map(), observations=[], attempted=[];
  const session={
    mode:"", stop:null, time:now, loss:"", keyReads:0, writes:0, admissions:0, transactions:0,
    live:{installation:{id:"inst_"+orgId,generation:1},grant:lifetime(orgId)},
  };
  const vault={
    save(row) {
      assert.equal(row.binding.orgId,orgId);
      assert(!saved.has(row.binding.id));
      saved.set(row.binding.id,structuredClone(row));
    },
    read(ref) {
      session.keyReads++;
      if(ref.orgId!==orgId || ref.appId!==manifest.id) return null;
      return saved.get(ref.id)??null;
    },
  };
  const registry=()=>client.webhookRegistry({
    manifest,orgId,store,vault,baseUrl:origin,token:"test-reader",
    current:()=>session.live,
    onRequest:metric=>observations.push(metric),
    fetch:async(url,init)=>{
      const path=url.slice(origin.length);
      assert(url.startsWith(origin+"/v1/webhooks/"));
      assert.equal(init.cache,"no-store");
      assert.equal(init.redirect,"manual");
      assert.equal(init.credentials,"omit");
      const headers=new Headers(init.headers);
      headers.set("test-clock",String(session.time));
      attempted.push(init.method);
      if(session.loss==="request") throw Error("fixture request lost before arrival");
      const res=await local(orgId,path,{...init,headers},session.mode);
      assert.equal(res.cache,"no-store");
      if(!path.endsWith("/prepare")) assert(!res.text.includes("whsec_"));
      if(session.stop) {
        const work=session.stop;
        session.stop=null;
        await work();
      }
      if(session.loss==="reply") throw Error("fixture reply lost after dispatch");
      return new Response(res.text,{status:res.status,headers:{"content-type":"application/json","cache-control":res.cache}});
    },
  });
  const live=webhookInbox({
    manifest,endpoint,lookup:client.webhookLookup({manifest,endpoint,vault}),
    store:{transaction(work){ session.transactions++; return store.transaction(work); }},
    current(){ session.admissions++; return session.live?.grant??null; },
    apply(tx,event){
      assert.equal(event.orgid,orgId);
      tx.put(orgId,String(Number(tx.get(orgId)??0)+1));
      session.writes++;
    },
  });
  const start=replies.length;
  receive=req=>live.fetch(req);
  const check=()=>{
    assert(!JSON.stringify(observations).match(/whsec_|test-reader|sub_|fixture\//));
    return {attempts:attempted.length,replies:replies.slice(start),committed:total(orgId)};
  };
  return { registry,session,saved,live,check };
}

async function phase(db,kind){
  const org="org_stage_"+kind;
  const {registry,session,saved,check}=host(org);
  let contact=0;
  async function before(){
    const event={...userEvent(org),id:"evt_before0"+(++contact)};
    const outgoing=await step(await offer(event));
    assert.deepEqual(outgoing,[]);
    assert.equal(total(org),0);
  }
  session.stop=before;
  if(kind==="lost_initial"){
    session.loss="reply";
    await assert.rejects(registry().prepare(entry),{code:"unavailable",sent:true});
    assert.equal(saved.size,0);
    await before();
    assert.equal(await active(db,org),0);
    assert.equal(await pending(db,org),1);
    assert.deepEqual((await api(org,"GET","subscriptions",200)).body.subscriptions,[]);
    return {kind,contact,active:0,pending:1,...check()};
  }
  const offerStatus=await registry().prepare(entry);
  assert.equal(saved.size,1);
  assert(!JSON.stringify(offerStatus).includes("whsec_"));
  const {binding}=offerStatus, again=registry();
  await before();
  assert.equal(await pending(db,org),1);
  assert.equal(await active(db,org),0);
  let observed;
  if(kind==="retired" || kind==="expired"){
    if(kind==="retired") await again.retire(binding);
    else session.time=offerStatus.expiresAt;
    await assert.rejects(again.activate(binding),{code:"not_found",sent:true});
    await assert.rejects(again.inspect(binding),{code:"not_found",sent:true});
  } else if(kind==="local"){
    session.live.grant={installationId:"replacement",revision:1};
    await assert.rejects(again.activate(binding),{code:"forbidden",sent:false});
    await again.retire(binding);
  } else if(kind==="narrow" || kind==="reinstall"){
    session.mode=kind;
    await assert.rejects(again.activate(binding),{code:"forbidden",sent:true});
    await again.retire(binding);
  } else {
    if(kind==="request" || kind==="reply"){
      session.loss=kind;
      if(kind==="reply") session.stop=async()=>{ await send(userEvent(org)); };
      await assert.rejects(again.activate(binding),{code:"unavailable",sent:true});
      session.loss="";
      observed=(await registry().inspect(binding)).state;
      assert.equal(observed,kind==="request"?"prepared":"active");
    }
    assert.equal((await again.activate(binding)).state,"active");
    assert.equal((await again.activate(binding)).state,"active");
    if(kind!=="reply") await send(userEvent(org));
    assert.equal(await active(db,org),1);
    assert.equal(await pending(db,org),0);
    assert.deepEqual(check().replies,[204]);
    assert.equal(total(org),1);
    await again.retire(binding);
    await assert.rejects(again.activate(binding),{code:"not_found",sent:true});
  }
  assert.equal(await active(db,org),0);
  assert.deepEqual((await api(org,"GET","failed-deliveries",200)).body.failures,[]);
  return {kind,contact,observed,active:await active(db,org),
    pending:await pending(db,org,session.time),...check()};
}

async function overlap(db,n){
  const org="org_overlap_"+n;
  const {registry,session,saved,check,live}=host(org);
  // The clock advances between registrations. Manage quotas are not measured.
  for(let i=0;i<n;i++){
    session.time+=2500;
    const prepared=await registry().prepare(i%2?exact:entry);
    await registry().activate(prepared.binding);
  }
  const before=session.keyReads;
  const ids=new Set(), fallback=[];
  const first=saved.values().next().value;
  const old=webhookInbox({
    manifest,endpoint,store,consumer:"legacy",
    lookup(){return {orgId:org,filter,installationId:lifetime(org).installationId,secret:first.secret};},
    current(){return lifetime(org);},apply(){},
  });
  receive=async req=>{
    const hint=req.headers.get("admetos-subscription");
    assert(hint && saved.has(hint));
    ids.add(hint);
    fallback.push((await old.fetch(req.clone())).status);
    return live.fetch(req);
  };
  const deliveries=await step(await offer(userEvent(org)));
  assert.equal(deliveries.length,n);
  for(const delivery of deliveries) assert.deepEqual(await step(delivery),[]);
  assert.equal(await active(db,org),n);
  const {replies,committed}=check();
  assert.deepEqual(replies,Array(n).fill(204));
  assert.deepEqual(fallback.sort(),[204,...Array(n-1).fill(401)]);
  const reads=session.keyReads-before;
  assert.deepEqual([ids.size,reads,session.transactions,session.admissions,session.writes,committed],[n,n,n,1,1,1]);
  return {n,selectors:ids.size,reads,verified:replies.length,legacyVerified:fallback.filter(x=>x===204).length,
    transactions:session.transactions,newWork:session.admissions,committed};
}

async function competingPreparations(db){
  const org="org_prepare_slot";
  await api(org,"POST","webhooks/prepare",201,preparation(org));
  await db.prepare(`WITH RECURSIVE i(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM i WHERE n<48)
    INSERT INTO pending_webhooks
      SELECT ?1||n,orgid,app,webhook_installation,filter,endpoint,quiet,secret,created_at,expires_at
      FROM pending_webhooks,i WHERE orgid=?1`).bind(org).run();
  assert.equal(await pending(db,org),49);
  barrier={count:0,...Promise.withResolvers()};
  const guard=setTimeout(()=>barrier.reject(Error("Missing second prepare")),5000);
  try{
    const statuses=(await Promise.all([1,2].map(()=>post(org,"webhooks/prepare",preparation(org),"seal")))).map(x=>x.status).sort();
    assert.deepEqual(statuses,[201,409]);
    assert.equal(await pending(db,org),50);
    assert.equal(await active(db,org),0);
    return {statuses,pending:50,active:0};
  } finally{
    clearTimeout(guard);
    barrier=undefined;
  }
}

async function race(db,kinds){
  const org="org_limit_"+kinds.join("_");
  const operations=[], candidates=[];
  const machine=control?null:host(org);
  for(const kind of kinds){
    if(kind==="register") operations.push(()=>post(org,"subscriptions",watched,"arm"));
    else if(kind==="enable"){
      const {body:{id}}=await api(org,"POST","subscriptions",201,watched);
      await db.prepare("UPDATE subscriptions SET disabled_at=?,disabled_reason='failing' WHERE id=?").bind(now,id).run();
      operations.push(()=>post(org,"subscriptions/"+id+"/enable",{},"arm"));
    } else if(kind==="activate"){
      const prepared=await machine.registry().prepare(watched);
      candidates.push(prepared.binding);
      operations.push(async()=>{
        machine.session.mode="arm";
        try { await machine.registry().activate(prepared.binding); return {status:200}; }
        catch(error){ if(error.status===409) return {status:409}; throw error; }
      });
    } else throw Error("Unknown contender");
  }
  await db.prepare(`WITH RECURSIVE i(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM i WHERE n<49)
    INSERT INTO subscriptions(id,orgid,app,filter,endpoint,secret,created_at)
    SELECT ?1||n, ?1, ?2, ?3, ?4, 'unused', ?5 FROM i`)
    .bind(org,manifest.id,filter,endpoint,now).run();
  assert.equal(await active(db,org),49);
  barrier={count:0,...Promise.withResolvers()};
  const guard=setTimeout(()=>barrier.reject(Error("Missing second contender")),5000);
  try{
    const statuses=(await Promise.all(operations.map(f=>f()))).map(r=>r.status).sort();
    const count=await active(db,org);
    assert.equal(barrier.count,2);
    assert.equal(count,control?51:50);
    assert.equal(statuses.filter(s=>s===409).length,control?0:1);
    assert(statuses.every(s=>[200,201,409].includes(s)));
    const result={kinds,ok:statuses.filter(s=>s<300).length,conflict:statuses.filter(s=>s===409).length,count};
    if(kinds.every(k=>k==="activate")){
      machine.session.mode="";
      assert.equal(await pending(db,org),1);
      const states=await Promise.all(candidates.map(b=>machine.registry().inspect(b)));
      const loser=states.find(s=>s.state==="prepared").binding;
      const winner=states.find(s=>s.state==="active").binding;
      await machine.registry().retire(winner);
      assert.equal((await machine.registry().activate(loser)).state,"active");
      assert.equal(await pending(db,org),0);
      assert.equal(await active(db,org),50);
      result.recovered=true;
    }
    return result;
  } finally{
    clearTimeout(guard);
    barrier=undefined;
  }
}

try{
  const db=await mf.getD1Database("DB");
  const boundary=migrations.findIndex(sql=>sql.includes("CREATE TABLE pending_webhooks"));
  assert(boundary>0);
  await migrate(db,control && !upgrade?migrations.slice(0,boundary):migrations);
  const legacy=await immediate(db), limits=[];
  for(const pair of [["register","register"],["register","enable"],["enable","enable"]]) limits.push(await race(db,pair));
  const report={experiment:1,version,node:process.version,runtime:localVersions(),code,legacy,limits};
  if(upgrade) report.schema=digest(readFileSync("apps/events/migrations/0020_webhook_registration.sql"));
  if(!control){
    report.experiment=2;
    for(const name of ["webhook-registration","webhook-store","webhook-selection","quiet","secrets"]) {
      code[name]=digest(readFileSync("apps/events/src/"+name+".ts"));
    }
    code.schema=digest(readFileSync("apps/events/migrations/0020_webhook_registration.sql"));
    for(const pair of [["activate","register"],["activate","enable"],["activate","activate"]]) limits.push(await race(db,pair));
    report.preparations=await competingPreparations(db);
    report.staged=[];
    for(const kind of ["lost_initial","normal","request","reply","retired","expired","local","reinstall","narrow"]) {
      report.staged.push(await phase(db,kind));
    }
    report.overlap=[];
    for(const n of [1,2,8,32,50]) report.overlap.push(await overlap(db,n));
  }
  const result=JSON.stringify(report,null,2);
  assert(!result.match(/whsec_|test-reader|sub_|fixture\//));
  console.log(result);
} finally{
  state.close();
  await mf.dispose();
}
