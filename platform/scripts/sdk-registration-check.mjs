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
import { compileEvents, localEvents, localVersions, migrate, migrations } from "./sdk-worker-sql.mjs";

const {values:{control},positionals}=parseArgs({allowPositionals:true,options:{control:{type:"string"}}});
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

async function race(db,kinds){
  const org="org_limit_"+kinds.join("_");
  const operations=[];
  for(const kind of kinds){
    if(kind==="register") operations.push(()=>post(org,"subscriptions",watched,"arm"));
    else if(kind==="enable"){
      const {body:{id}}=await api(org,"POST","subscriptions",201,watched);
      await db.prepare("UPDATE subscriptions SET disabled_at=?,disabled_reason='failing' WHERE id=?").bind(now,id).run();
      operations.push(()=>post(org,"subscriptions/"+id+"/enable",{},"arm"));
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
    return {kinds,ok:statuses.filter(s=>s<300).length,conflict:statuses.filter(s=>s===409).length,count};
  } finally{
    clearTimeout(guard);
    barrier=undefined;
  }
}

try{
  const db=await mf.getD1Database("DB");
  const boundary=migrations.findIndex(sql=>sql.includes("CREATE TABLE pending_webhooks"));
  await migrate(db,control && boundary>0?migrations.slice(0,boundary):migrations);
  const legacy=await immediate(db), limits=[];
  for(const pair of [["register","register"],["register","enable"],["enable","enable"]]) limits.push(await race(db,pair));
  console.log(JSON.stringify({experiment:1,version,node:process.version,runtime:localVersions(),code,legacy,limits},null,2));
} finally{
  state.close();
  await mf.dispose();
}
