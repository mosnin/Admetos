// Complete local queue-to-app replay. Use an installed Field Notes SDK and
// the actual Events Worker code, D1, signing, webhook inbox and SQLite store.
// No outbound network. The directory, actors, DNS, clock and transport are fixtures.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { compileEvents, eventOptions, localEvents, localVersions, migrate, migrations } from "./sdk-worker-sql.mjs";

const {values:{control},positionals}=parseArgs({allowPositionals:true,options:{control:{type:"string"}}});
assert.equal(positionals.length,1,"Supply a built, installed Field Notes directory");
const root=resolve(positionals[0]);
const req=createRequire(join(root,"package.json"));
const use=name=>import(pathToFileURL(req.resolve("@admetos/"+name)));
const {AppManifest, manifestProblems, parseOriginChain}=await use("contracts");
const {webhookInbox}=await use("sdk/inbox");
const {eventsClient,createEvent}=await use("sdk/events");
const {deriveEvent}=await use("sdk/safety");
const {sqliteStore,storeKey}=await use("sdk/storage");
const {address}=await use("sdk/geometry");
const version=JSON.parse(readFileSync(join(root,"node_modules/@admetos/sdk/package.json"))).version;
const manifest=JSON.parse(readFileSync(join(root,"dist/admetos-app.json")));
const filter="com.admetos.notes.note.*";
const endpoint="https://notes.example.org/events";
assert.equal(manifest.id,"field-notes");
// An extra subscription only in this test. No installed file is changed.
manifest.events.subscribes.push({filter,endpoint});
assert.deepEqual(manifestProblems(AppManifest.parse(manifest)),[]);

const source=String.raw`
import { createApp } from "./src/app.ts";
import { handleQueue } from "./src/queue.ts";
import { tickBackpressure } from "./src/backpressure.ts";
import { importSecretKey } from "./src/secrets.ts";
import { memoryProvider } from "@admetos/sdk/realtime";
// Keep the test Worker's diagnostic stream separate from the JSON report.
console.log=console.warn.bind(console);
export default {async fetch(request,env) {
  const sent=[], completed=[];
  const control=request.headers.get("test-loss");
  const org=request.headers.get("test-org");
  const now=()=>Number(request.headers.get("test-clock"));
  const queue={
    async send(m){sent.push(m);},
    async sendBatch(ms){
      if(control==="reject") throw Error("test queue refused batch");
      sent.push(...ms.map(x=>x.body));
      if(control==="queue") throw Error("test queue accepted batch and lost reply");
    },
  };
  const publisher="notes", reader="field-notes";
  const deps={
    db:env.DB, queue, now, inflightLimits:{[org]:1}, realtime:memoryProvider(),
    secretKey:()=>importSecretKey(btoa("fixture-".repeat(4))),
    resolve:async()=>["93.184.216.34"],
    async fetch(url,init) {
      if(url!=="https://notes.example.org/events") throw Error("not the test endpoint");
      const res=await env.RECEIVER.fetch(url,init);
      if(control==="http") throw Error("test HTTP response lost");
      return res;
    },
    installations:{async grant(workspace,app) {
      if(workspace!==org) throw Error("workspace mismatch");
      return app===reader ? {scopes:["events:subscribe"],subscribes:["com.admetos.notes.note.*"]} :
        app===publisher ? {scopes:["events:publish"],subscribes:[]} : null;
    }},
    async verify(token) {
      if(!["test-reader","test-person","test-delegate"].includes(token)) throw Error("fixture only");
      const reading=token==="test-reader",app=reading?reader:publisher;
      return {app,sub:reading?reader:"usr_example1",client_id:app,aud:"urn:admetos:events",
        scope:reading?"events:subscribe":"events:publish",
        org:{id:org,name:"Samples",slug:"samples",role:reading?"app":"member"},
        ...(token==="test-delegate" && {act:{sub:"agt_reviewer1"}})};
    },
  };
  const path=new URL(request.url).pathname;
  if(path==="/test-step"){
    const {body,attempts}=await request.json();
    await handleQueue({messages:[{body,attempts,ack(){completed.push("ack");},retry(o){completed.push(o.delaySeconds);}}]},deps);
    return Response.json({sent,completed});
  }
  if(path==="/test-tick"){
    const tick=await tickBackpressure(env.DB,queue,now(),()=>1);
    return Response.json({sent,tick});
  }
  const reply=await createApp(deps).fetch(request,env);
  return Response.json({sent,status:reply.status,text:await reply.text()});
}};
`;
const bundle=await compileEvents(source);
const baseline={
  app:"c97f0775daa72a36c254b8511751aac37bf3d7e75da95c77299472dc0c9cf073",
  backpressure:"56af48e75180add0f03b5ec154139a50f8ef11c2b8cbe4d6ce67790e6a9b4e6d",
  failures:"de59a3c762c9d47ef2670c4485ac07e3efbc12741705f0905f1a6375853d0bf4",
  queue:"637eac7ee550593c16a048405df33c1e8d8c9aead1e31402f0f800dbefd72fc7",
};
const prior=control && await compileEvents(source,{plugins:[{name:"previous",setup(build){
  build.onLoad({filter:/\/events\/src\/(app|backpressure|failures|queue)\.ts$/},({path})=>{
    const name=path.split("/").at(-1).slice(0,-3);
    const contents=readFileSync(join(control,name+".ts"),"utf8");
    assert.equal(createHash("sha256").update(contents).digest("hex"),baseline[name]);
    return {contents,loader:"ts"};
  });
}}]});
const code=Object.fromEntries(["app","queue","backpressure","delivery-claim","failures","webhook-replay"].map(name=>
  [name,createHash("sha256").update(readFileSync("apps/events/src/"+name+".ts")).digest("hex")]));
const identity={experiment:1,version,node:process.version,runtime:localVersions(),code};
const scratch=mkdtempSync(join(tmpdir(),"admetos-inbox-"));
const origin="https://bus.example.org";
const human="usr_example1", agent="agt_reviewer1";
const A="org_workspaceA", B="org_workspaceB", subject="urn:admetos:notes:note:demo", eventId="evt_samefirst";
const now=1_800_000_000_000;
const keys=new Map(), posts=[], actors=[], routes=[];
let db,store,current=true,rollback=false,restarts=0;

function reopen(){
  if(db){ db.close(); restarts++; }
  db=new DatabaseSync(join(scratch,"events.db"));
  store=sqliteStore(db);
}
reopen();
const resultKey=org=>storeKey("test","total",org,subject);
const total=org=>store.transaction(tx=>Number(tx.get(resultKey(org))??"0"));
function inbox(){
  return webhookInbox({
    manifest,endpoint,
    lookup({orgId}) { return keys.get(orgId); },
    current(_tx,orgId){ return current?{installationId:keys.get(orgId).installationId,revision:1}:null; },
    ownerFor(target){
      assert.deepEqual(target,{kind:"record",...address(target.orgId,subject)});
      routes.push([target.orgId,target.home]);
      return {store};
    },
    apply(tx,event){
      const key=resultKey(event.orgid);
      tx.put(key,String(Number(tx.get(key)??"0")+1));
      if(rollback) throw Error("test reducer failure after a write");
      actors.push([event.orgid,event.actortype,event.actorid]);
    }
  });
}
const services={RECEIVER:async request=>{
  const raw=await request.text();
  const event=JSON.parse(raw);
  assert.equal(request.headers.get("authorization"),null);
  assert(!("claim" in event) && !("delivery_claim" in event));
  assert.equal(request.url,endpoint);
  const response=await inbox().fetch(new Request(request.url,{method:request.method,headers:request.headers,body:raw}));
  posts.push([event,response.status]);
  return response;
}};
const mf=localEvents((prior || bundle).text,services);
async function local(org,path,init={},loss=""){
  const headers=new Headers(init.headers);
  headers.set("test-loss",loss);
  headers.set("test-org",org);
  headers.set("test-clock",String(now));
  const reply=await mf.dispatchFetch(origin+path,{...init,headers});
  assert.equal(reply.status,200,"Worker adapter");
  return reply.json();
}
async function api(org,method,path,expected,data,loss=""){
  const reply=await local(org,"/v1/"+path,{method,headers:{"content-type":"application/json",authorization:"Bearer test-reader"},
    ...(data!==undefined && {body:JSON.stringify(data)})},loss);
  assert.equal(reply.status,expected,"Events "+path);
  return {body:JSON.parse(reply.text),sent:reply.sent};
}
async function register(org){
  const {body, sent}=await api(org,"POST","subscriptions",201,{filter,endpoint});
  assert(body.secret && body.id && !sent.length);
  keys.set(org,{orgId:org,installationId:"fixture/"+org,filter,secret:body.secret});
  return body.id;
}
async function offer(event){
  let list;
  const client=eventsClient({baseUrl:origin,token:event.actortype==="agent"?"test-delegate":"test-person",
    fetch:async(url,init)=>{
      assert.equal(url,origin+"/v1/events");
      const res=await local(event.orgid,"/v1/events",init);
      list=res.sent;
      return new Response(res.text,{status:res.status});
    }});
  assert.deepEqual((await client.publish(event)).accepted,[event.id]);
  assert.deepEqual(list,[{kind:"fanout",orgid:event.orgid,id:event.id}]);
  return list[0];
}
async function step(body,attempts=1,loss="",settled="ack"){
  const result=await local(body.orgid,"/test-step",{method:"POST",body:JSON.stringify({body,attempts})},loss);
  assert.deepEqual(result.completed,[settled]);
  return result.sent;
}
const one=list=>{
  assert.equal(list.length,1);
  const item=list[0];
  assert(item.kind==="deliver" && item.claim && !item.probe && !item.final);
  return item;
};
const userEvent=orgid=>createEvent({orgid,id:eventId,subject,time:new Date(now).toISOString(),
  source:"adm://notes",type:"com.admetos.notes.note.created",actortype:"user",actorid:human,data:{title:"First observation"}});

async function throughUpgrade(d1) {
  const boundary=migrations.findIndex(sql=>sql.includes("ADD COLUMN delivery_claim"));
  assert(boundary>0);
  await migrate(d1,migrations.slice(0,boundary));
  const first=await register(A);
  const paused=await register(B);
  const [legacy]=await step(await offer(userEvent(A)));
  assert(legacy.kind==="deliver" && !legacy.claim && !legacy.probe);
  const next={...userEvent(A),id:"evt_next00001"};
  assert.deepEqual(await step(await offer(next)),[]);
  await d1.prepare("UPDATE subscriptions SET paused_until=?,pause_count=1 WHERE id=?").bind(now,paused).run();
  assert.deepEqual(await step(await offer(userEvent(B))),[]);
  const tick=await local(B,"/test-tick");
  assert.equal(tick.tick.probes,1);
  const [probe]=tick.sent;
  assert(probe.probe && !probe.claim);
  assert.equal(posts.length,0);

  await migrate(d1,migrations.slice(boundary));
  await mf.setOptions(eventOptions(bundle.text,services));
  d1=await mf.getD1Database("DB");
  const {results}=await d1.prepare(
    "SELECT inflight_at,delivery_claim FROM held_deliveries ORDER BY seq").all();
  assert.deepEqual(results.map(r=>[r.inflight_at,r.delivery_claim]),[[now,null],[null,null],[null,null]]);
  const counts=async()=>(await d1.prepare(
    "SELECT delivery_waiting AS n FROM subscriptions ORDER BY orgid").all()).results.map(s=>s.n);
  assert.deepEqual(await counts(),[null,null]);
  const tagged=one(await step(legacy));
  assert.equal(tagged.subscriptionId,first);
  assert.equal(tagged.eventId,next.id);
  assert.deepEqual(await counts(),[0,null]);
  reopen();
  assert.deepEqual(await step(legacy),[]);
  assert.deepEqual(await step(tagged),[]);
  const [resumeNotice]=await step(probe);
  assert.equal(resumeNotice?.kind,"fanout");
  assert.deepEqual(await step(resumeNotice),[]);
  assert.deepEqual(await step(probe),[]);
  assert.deepEqual(await counts(),[0,0]);
  assert.equal((await d1.prepare("SELECT count(*) AS n FROM held_deliveries").first()).n,0);
  assert.equal((await d1.prepare("SELECT count(*) AS n FROM subscriptions WHERE paused_until IS NOT NULL").first()).n,0);
  const replies=posts.map(([,status])=>status);
  assert.deepEqual(replies,[204,204,204]);
  assert.deepEqual([total(A),total(B)],[2,1]);
  console.log(JSON.stringify({...identity,baseline,restarts,replies,legacy:2,newClaims:1,retiredIgnored:2,
    measured:await counts(),routes,committed:[total(A),total(B)]},null,2));
}

async function run(){
  const d1=await mf.getD1Database("DB");
  if(prior) return throughUpgrade(d1);
  await migrate(d1);
  const sub=await register(A);
  await register(B);
  assert(keys.get(A).secret!==keys.get(B).secret);
  const rows=async sql=>(await d1.prepare(sql).all()).results;
  assert.equal((await rows("SELECT count(*) AS n FROM subscriptions WHERE secret LIKE 'v1:%'"))[0].n,2);
  const fan=await offer(userEvent(A));

  // The first transport send was accepted, while its answer went missing.
  const lost=one(await step(fan,1,"queue",30));
  const live=one(await step(fan,2));
  assert.notEqual(lost.claim,live.claim);
  assert.deepEqual(await step(lost),[]);
  assert.deepEqual(await step(fan),[]);
  assert.equal(posts.length,0);

  // The endpoint committed and returned a 204. Simulate loss on the return path.
  assert.deepEqual(await step(live,1,"http",30),[]);
  assert.equal(total(A),1);
  reopen();
  assert.deepEqual(await step(live,2),[]);
  assert.deepEqual(await step(live,3),[]);
  assert.equal(posts.length,2);
  const repeated=one(await step(fan));
  assert.notEqual(repeated.claim,live.claim);
  assert.deepEqual(await step(repeated),[]);
  assert.equal(total(A),1);
  assert.equal(posts.length,3);
  assert.deepEqual(posts[0],posts[2]);

  // A new event has the same record owner and an agent reacting to the user.
  const follow=deriveEvent(posts[0][0],{subject,id:"evt_review001",time:new Date(now+1).toISOString(),
    source:"adm://notes",type:"com.admetos.notes.note.reviewed",actortype:"agent",actorid:agent,data:{review:"done"}});
  assert(follow.ok);
  const incoming=one(await step(await offer(follow.event)));
  current=false;
  assert.deepEqual(await step(incoming),[]);
  assert.equal(posts.at(-1)[1],403);
  assert.equal(total(A),1);
  const failures=(await api(A,"GET","failed-deliveries",200)).body.failures;
  assert.equal(failures.length,1);
  assert.equal(failures[0].eventId,follow.event.id);
  assert.equal(failures[0].status,403);
  current=true;
  const path="subscriptions/"+sub+"/redeliver";
  const replay=await api(A,"POST",path,202,{},"reject");
  assert.deepEqual(replay.body.redelivered,[failures[0].id]);
  assert.deepEqual(replay.sent,[]);
  assert.deepEqual((await api(A,"POST",path,202,{})).body.redelivered,[]);
  const tick=await local(A,"/test-tick");
  assert.equal(tick.tick.released,1);
  const retry=one(tick.sent);
  assert.notEqual(retry.claim,incoming.claim);
  rollback=true;
  assert.deepEqual(await step(retry,1,"",30),[]);
  assert.equal(posts.at(-1)[1],503);
  reopen();
  assert.equal(total(A),1);
  rollback=false;
  assert.deepEqual(await step(retry,2),[]);
  assert.equal(total(A),2);
  const delivered=posts.at(-1)[0];
  assert.equal(delivered.causationid,eventId);
  assert.equal(delivered.hopcount,1);
  const chain=parseOriginChain(delivered.originchain).map(x=>[x.actortype,x.actorid]);
  assert.deepEqual(chain,[["user",human]]);
  assert.deepEqual((await api(A,"GET","failed-deliveries",200)).body.failures,[]);
  const audit=await rows("SELECT orgid,app,target_id,dead_letters FROM redelivery_audit");
  assert.equal(audit.length,1);
  assert.equal(audit[0].target_id,sub);
  assert.equal(audit[0].app,manifest.id);
  assert.deepEqual(JSON.parse(audit[0].dead_letters),[failures[0].id]);

  // Same ID, same subject, independent workspace and installation.
  assert.deepEqual(await step(one(await step(await offer(userEvent(B))))),[]);
  reopen();
  assert.deepEqual([total(A),total(B)],[2,1]);
  assert.deepEqual(actors,[[A,"user",human],[A,"agent",agent],[B,"user",human]]);
  assert.equal(routes.length,7);
  for(const [org,home] of routes) assert.equal(home,address(org,subject).home);
  const replies=posts.map(([,code])=>code);
  assert.deepEqual(replies,[204,204,204,403,503,204,204]);
  const attempts=(await rows("SELECT status FROM deliveries ORDER BY rowid")).map(r=>r.status);
  assert.deepEqual(attempts,[null,204,204,403,503,204,204]);
  assert.deepEqual(await rows("SELECT event_id FROM held_deliveries"),[]);
  assert.deepEqual(await rows("SELECT id FROM subscriptions WHERE delivery_waiting>0"),[]);
  const receipts=(await rows("SELECT count(*) AS n FROM receipts"))[0].n;
  assert.equal(receipts,3);
  console.log(JSON.stringify({...identity,
    workspaces:2,events:3,staleDiscarded:2,duplicateOffers:1,ambiguousQueueSends:1,lostReplies:1,restarts,
    replies,attempts,audits:audit.length,receipts,chain,actors,routes,committed:[total(A),total(B)]},null,2));
}

try {
  await run();
} finally {
  db.close();
  await mf.dispose();
  rmSync(scratch,{recursive:true,force:true});
}
