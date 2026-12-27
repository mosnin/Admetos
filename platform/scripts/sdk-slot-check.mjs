// Exercise the service's real queue admission code. Only the send and the clock are fixtures.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { compileEvents, localEvents, localVersions, migrate, migrations } from "./sdk-worker-sql.mjs";

const { values } = parseArgs({ options: {
  worker:{type:"boolean"}, prior:{type:"string"}, upgrade:{type:"boolean"},
} });
const hash = x=>createHash("sha256").update(x).digest("hex");
const source = readFileSync(values.prior ?? "apps/events/src/backpressure.ts","utf8");
const before = "56af48e75180add0f03b5ec154139a50f8ef11c2b8cbe4d6ce67790e6a9b4e6d";
const original = hash(source)===before;
if (values.prior) assert(original,"Supply the reviewed original admission code");
const freshSchema = !original || !!values.upgrade;
const marker = migrations.findIndex(sql=>sql.includes("ADD COLUMN delivery_claim"));
assert(marker>=0);
const ddl = freshSchema ? migrations : migrations.slice(0,marker);
const worker = String.raw`
import { admit, hold, finish, pump, MAX_HELD } from "./src/backpressure.ts";

export async function exercise(raw, test) {
  const {kind,org,n,cap,now,fresh} = test;
  const metrics = {calls:0,statements:0,batches:0,maxBatch:0,maxBinds:0,maxText:0,
    read:0,written:0,sends:0,largest:0,bytes:0,maxBytes:0};
  function measured(response) {
    metrics.statements++;
    metrics.read += response.meta.rows_read ?? 0;
    metrics.written += response.meta.rows_written ?? 0;
    return response;
  }
  // In the old separate count/insert implementation, allow both observations
  // to return before either writer can proceed. No delay inside a transaction.
  let first, release;
  const db = {
    prepare(sql) {
      const size = new TextEncoder().encode(sql).length;
      const stmt = raw.prepare(sql);
      metrics.maxText=Math.max(metrics.maxText,size);
      return {bind(...args) {
        metrics.maxBinds=Math.max(metrics.maxBinds,args.length);
        const item=stmt.bind(...args);
        const adapter={
          item,
          async all(){ metrics.calls++; return measured(await item.all()); },
          async run(){ metrics.calls++; return measured(await item.run()); },
          async first(){
            const value = (await adapter.all()).results[0] ?? null;
            if (kind==="last" && /^SELECT count\(\*\) AS n FROM held_deliveries/.test(sql)) {
              if (!first) {
                first = new Promise(resolve=>{release=resolve;});
                await first;
              } else release();
            }
            return value;
          },
        };
        return adapter;
      }};
    },
    async batch(items) {
      metrics.calls++;
      metrics.batches++;
      metrics.maxBatch=Math.max(metrics.maxBatch,items.length);
      return (await raw.batch(items.map(s=>s.item))).map(measured);
    },
  };
  const event = (eventId,sub=0) => ({orgid:org,subscriptionId:org+"-"+sub,eventId});
  const sent=[],states=[],offers=[];
  const lengths=[],seq=[];
  let failed=0;
  const size=async()=> {
    const {results} = await raw.prepare(
      "SELECT subscription_id AS id,event_id AS eid,held_at AS at,inflight_at AS active"+
      (fresh?",delivery_claim AS claim":"")+
      " FROM held_deliveries WHERE orgid=? ORDER BY seq").bind(org).all();
    const {results:errors}=await raw.prepare(
      "SELECT subscription_id AS id,event_id AS eid,attempts,error,failed_at AS at,redelivered_at AS retry"+
      " FROM dead_letters WHERE orgid=? ORDER BY seq").bind(org).all();
    const current=results.filter(row=>row.active!==null);
    const slots=results.map(t=>[t.id,t.eid,t.at,t.active]);
    const charged=current.filter(row=>row.claim!=null).length;
    if (fresh && results.some(r=>r.active===null && r.claim!=null)) throw Error("waiting row still marked");
    states.push({active:current.length,waiting:slots.length-current.length,
      ...(fresh && {charged}),slots,errors:errors.map(e=>[e.id,e.eid,e.at,e.attempts,e.error,e.retry])});
  };
  const queue = {async sendBatch(messages) {
    const bytes = new TextEncoder().encode(JSON.stringify(messages)).length;
    metrics.sends++; metrics.bytes+=bytes;
    metrics.largest=Math.max(metrics.largest,messages.length);
    metrics.maxBytes=Math.max(metrics.maxBytes,bytes);
    lengths.push(messages.length);
    if (kind==="decline" && !failed) {failed++;throw Error("declined");}
    for (const {body:m} of messages) {
      if (m.orgid!==org || m.kind!=="deliver" || m.probe || m.final) throw Error("unexpected message");
      sent.push([m.subscriptionId,m.eventId]);
      seq.push(m);
    }
    if ((kind==="ambiguous" || kind==="reclaimed") && !failed) {
      failed++;
      if (kind==="reclaimed") {
        const t=messages[0].body;
        const set = value=>raw.prepare("UPDATE subscriptions SET paused_until=? WHERE orgid=? AND id=?")
          .bind(value,t.orgid,t.subscriptionId).run();
        await set(now+10);
        await hold(db,t,now);
        await set(null);
        await pump(db,queue,org,t.subscriptionId,cap,now);
      }
      throw Error(kind);
    }
  }};
  const offer=async (targets,at=now) => {
    try { offers.push(await admit(db,queue,targets,()=>cap,at)); }
    catch (err) {
      if (!failed || !["declined","ambiguous","reclaimed"].includes(err.message)) throw err;
      offers.push({uncertain:true});
    }
  };
  const targets = Array.from({length:n},(_,i)=>event("now",i));
  if(kind==="replay"){
    for(const [i,name] of ["A","B","A","A"].entries()){
      await offer([event(name)],now+i); await size();
    }
  } else if (kind==="last") {
    await Promise.all(["C","D"].map(name=>offer([event(name)])));
    offers.sort((a,b)=>a.shed-b.shed);
  } else if (kind==="completed") {
    await offer(targets);
    await finish(db,seq[0]);
    await offer(targets,now+1);
  } else if (kind==="many") {
    await offer(Array.from({length:100},(_,i)=>event("r"+i)));
  } else if (kind==="order") {
    await offer(["D","A","C","D","B"].map(k=>event(k)));
    await size();
    await finish(db,seq[0]);
    await pump(db,queue,org,event("A").subscriptionId,cap,now+5);
  } else if (kind==="paused") {
    await offer(targets);
    await offer(targets,now+1);
    await size();
    await raw.prepare("UPDATE subscriptions SET paused_until=NULL WHERE orgid=?").bind(org).run();
    await pump(db,queue,org,targets[0].subscriptionId,cap,now+2);
  } else if(kind==="competing") {
    await Promise.all([offer(targets),offer(targets)]);
    offers.sort((a,b)=>a.sent-b.sent);
  } else {
    await offer(targets);
    if (kind==="ambiguous" || kind==="decline") {
      await size();
      await offer(targets,now+1);
    }
  }
  if(kind!=="replay") await size();
  return {offers,states,sent,metrics,lengths,failed};
}
export default {async fetch(request,env) {
  try {return Response.json(await exercise(env.DB,await request.json()));}
  catch(error){return new Response(String(error),{status:500});}
}};
`;
const options = {plugins:[{name:"baseline",setup(build){
  build.onLoad({filter:/\/src\/backpressure\.ts$/},()=>({contents:source,loader:"ts"}));
}}]};
const bundle=await compileEvents(worker,options);
const mf=values.worker && localEvents(bundle.text);
const { exercise }=await import("data:text/javascript;base64,"+Buffer.from(bundle.contents).toString("base64"));
const sqlite=new DatabaseSync(":memory:");
function statement(sql) {
  const p=sqlite.prepare(sql);
  return {bind(...args) {
    assert(args.length<=100);
    return {
      run:()=>({results:[],meta:p.run(...args)}),
      all:()=>({results:p.all(...args),meta:{}}),
    };
  }};
}
const raw=mf ? await mf.getD1Database("DB") : {
  prepare:statement, batch(stmts){
    sqlite.exec("BEGIN");
    try{
      const out=stmts.map(s=>s.run());
      sqlite.exec("COMMIT");
      return out;
    }catch(e){sqlite.exec("ROLLBACK");throw e;}
  },
};
const now=2000000;
const cases=[
  ...[0,1,2,9,10,11,32,48,49,50,98,99,100,101,256,1024].map(n=>["broadcast",n,10]),
  ["replay",1,1],["competing",1,1],["last",1,1],["full",1,1],["order",1,2],
  ["many",1,100],["many",1,1],["paused",1,1],["completed",1,1],
  ["decline",5,10],["ambiguous",5,10],["reclaimed",2,1],
  ...[1,2,10,100].map(cap=>["mixed",32,cap]),
];
const run=(sql,...params)=>raw.prepare(sql).bind(...params).run();
async function seed(test) {
  const {kind,org,n,cap}=test;
  const serial="WITH RECURSIVE nums(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM nums WHERE i+1<?1)";
  if(n) await run(serial+
    " INSERT INTO subscriptions(id,orgid,app,filter,endpoint,secret,created_at,paused_until)"+
    " SELECT ?2||'-'||i,?2,'demo'||(i/32),'com.admetos.*','https://example.invalid','unused',1,"+
    " CASE WHEN ?3 IN ('last','paused','full') OR (?3='mixed' AND i%4=1) THEN 3000000 END FROM nums",n,org,kind);
  const add=" INSERT INTO held_deliveries(orgid,subscription_id,event_id,held_at,inflight_at)";
  if(kind==="last" || kind==="full") {
    await run(serial+add+" SELECT ?2,?2||'-0','pending'||i,1,NULL FROM nums",kind==="last"?9999:10000,org);
  }
  if(kind==="mixed") {
    await run(serial+add+" SELECT ?2,?2||'-'||(i/CAST(?3 AS INTEGER)*4+2),'f'||(i%CAST(?3 AS INTEGER)),1,2 FROM nums",n/4*cap,org,cap);
    await run(serial+add+" SELECT ?2,?2||'-'||(i/3*4+3),'w'||(i%3),1,NULL FROM nums",n/4*3,org);
    // Both SQLite adapters bind JS numbers as REAL. A suffix like '2.0'
    // silently misses '2'. Verify the actual join and every seeded group.
    const labels=await raw.prepare(
      "SELECT subscription_id AS sub,event_id AS id FROM held_deliveries WHERE orgid=? AND inflight_at IS NOT NULL"+
      " ORDER BY seq").bind(org).all();
    assert.deepEqual(labels.results.map(t=>[t.sub,t.id]),Array.from({length:n/4*cap},(_,j)=>
      [org+"-"+(Math.floor(j/cap)*4+2),"f"+(j%cap)]));
    const state=await raw.prepare(
      "SELECT s.id,s.paused_until AS paused,count(h.seq) AS total,count(h.inflight_at) AS active"+
      " FROM subscriptions s LEFT JOIN held_deliveries h ON h.subscription_id=s.id AND h.orgid=s.orgid"+
      " WHERE s.orgid=? GROUP BY s.id").bind(org).all();
    assert.equal(state.results.length,n);
    for(let j=0;j<n;j++){
      const row=state.results.find(r=>r.id===org+"-"+j);
      assert(row);
      assert.equal(row.active,j%4===2?cap:0);
      assert.equal(row.total,j%4===3?3:row.active);
      assert.equal(row.paused,j%4===1?3000000:null);
    }
  }
  await run(add+" VALUES ('org_other',?1||'-0','now',0,NULL)",org);
}

function summary(result) {
  const {states,sent,metrics,lengths}=result;
  for (const state of states) {
    const count=state.slots.length;
    if(count>10){
      // Only subscription-local order matters. Sequence across subscriptions
      // can vary between two correct implementations.
      state.digest=hash(JSON.stringify(state.slots.sort(([x],[y])=>x<y?-1:x>y?1:0)));
      delete state.slots;
    }
  }
  if (sent.length>10) {
    sent.sort(([x],[y])=>x<y?-1:x>y?1:0);
    result.sent={length:sent.length,digest:hash(JSON.stringify(sent))};
  }
  if(lengths.length>10) result.lengths=Object.fromEntries([...new Set(lengths)].map(v=>[v,lengths.filter(x=>x===v).length]));
  assert(metrics.maxBinds<=100 && metrics.maxText<=100000 && metrics.largest<=100 && metrics.maxBytes<=256*1024);
  if(!mf) metrics.read=metrics.written=null;
  return result;
}

try {
  if(mf) await migrate(raw,ddl);
  else for(const sql of ddl) sqlite.exec(sql);
  const rows=[];
  for(const [i,[kind,n,cap]] of cases.entries()) {
    const test={kind,n,cap,org:"org_trial"+i,now,fresh:freshSchema};
    await seed(test);
    const started=performance.now();
    let result;
    try {
      if(mf) {
        const res=await mf.dispatchFetch("https://worker.invalid/",{method:"POST",body:JSON.stringify(test)});
        if(!res.ok) throw Error(await res.text());
        result=await res.json();
      } else result=await exercise(raw,test);
    } catch (error) { console.error(test,String(error)); throw error; }
    const elapsed=performance.now()-started;
    const check=await raw.prepare("SELECT count(*) AS n FROM held_deliveries WHERE orgid='org_other' AND inflight_at IS NULL").bind().all();
    assert.equal(check.results[0].n,i+1);
    rows.push({kind,n,cap,...summary(result),elapsed});
  }
  const migration=freshSchema && hash(readFileSync("apps/events/migrations/0019_delivery_claim.sql"));
  const claims=!original && hash(readFileSync("apps/events/src/delivery-claim.ts"));
  console.log(JSON.stringify({experiment:2,node:process.version,implementation:hash(source),upgrade:freshSchema,
    ...(migration && {migration}),...(claims && {claims}),
    runtime:mf?localVersions():null,sqlite:mf?null:sqlite.prepare("SELECT sqlite_version() AS v").get().v,rows},null,2));
}finally{
  sqlite.close();
  if(mf) await mf.dispose();
}
