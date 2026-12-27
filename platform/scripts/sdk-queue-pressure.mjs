// Compare physical layouts for exactly the same admission and completion program.
// Count only service SQL, excluding seeding, assertion reads and rebuilding indexes.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { compileEvents, localEvents, localVersions, migrate, migrations } from "./sdk-worker-sql.mjs";

const worker = String.raw`
import { admit, finish, pump } from "./src/backpressure.ts";

export default {async fetch(request, {DB:raw}) {
  const {cap,depth} = await request.json();
  const org="org_pressure", id="sub_pressure", now=2000000;
  const stats={};
  let stage;
  function phase(name) {
    stage=stats[name]={calls:0,statements:0,read:0,written:0};
  }
  function count(item) {
    stage.statements++;
    stage.read+=item.meta.rows_read;
    stage.written+=item.meta.rows_written;
    return item;
  }
  const db={
    prepare(sql) {
      const stmt=raw.prepare(sql);
      return {bind(...args) {
        const item=stmt.bind(...args);
        return {item,
          async run(){ stage.calls++;return count(await item.run()); },
          async all(){ stage.calls++;return count(await item.all()); },
        };
      }};
    },
    async batch(items) {
      stage.calls++;
      return (await raw.batch(items.map(s=>s.item))).map(count);
    }
  };
  const received=[];
  const queue={async sendBatch(batch){
    for(const {body:m} of batch) {
      if (m.orgid!==org || m.subscriptionId!==id || !m.claim) throw Error("wrong delivery");
      received.push(m);
    }
  }};
  const run=(sql,...args)=>raw.prepare(sql).bind(...args).run();
  const offer=eventId=>admit(db,queue,[{orgid:org,subscriptionId:id,eventId}],()=>cap,now);
  await run("DELETE FROM held_deliveries");
  await run("DELETE FROM dead_letters");
  await run("DELETE FROM subscriptions");
  await run("INSERT INTO subscriptions(id,orgid,app,filter,endpoint,secret,created_at)"+
    " VALUES(?,?,'notes','com.admetos.*','https://test.invalid','unused',1)",id,org);
  phase("cold");
  await offer("first");
  if(cap>1) {
    await run("WITH RECURSIVE rows(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM rows WHERE i+1<?1)"+
      " INSERT INTO held_deliveries(orgid,subscription_id,event_id,held_at) SELECT ?2,?3,'f'||i,1 FROM rows",cap,org,id);
    await pump(raw,queue,org,id,cap,now);
  }
  if(depth) await run("WITH RECURSIVE rows(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM rows WHERE i+1<?1)"+
    " INSERT INTO held_deliveries(orgid,subscription_id,event_id,held_at) SELECT ?2,?3,'w'||i,1 FROM rows",depth,org,id);
  phase("arrival");
  const result=await offer("last");
  phase("drain");
  const steps = Math.min(32,depth+1);
  for(let i=0;i<steps;i++) {
    await finish(db,received[i]);
    await pump(db,queue,org,id,cap,now+i+1);
  }
  const expected=["first",...Array.from({length:cap-1},(_,i)=>"f"+(i+1)),
    ...Array.from({length:steps},(_,i)=>i<depth?"w"+i:"last")];
  if(JSON.stringify(expected)!==JSON.stringify(received.map(m=>m.eventId))) throw Error("wrong order");
  const state=await raw.prepare("SELECT count(*) AS total,count(inflight_at) AS active,"+
    "count(delivery_claim) AS tagged,(SELECT count(*) FROM dead_letters) AS overflow,"+
    "(SELECT delivery_waiting FROM subscriptions LIMIT 1) AS counted FROM held_deliveries").first();
  return Response.json({depth,cap,steps,stats,result,state});
}};
`;

const seq = "CREATE INDEX held_deliveries_subscription ON held_deliveries (orgid, subscription_id, seq)";
const active = "CREATE INDEX held_delivery_claims ON held_deliveries (orgid, subscription_id, inflight_at) WHERE inflight_at IS NOT NULL";
const byStatus = "CREATE INDEX held_delivery_order ON held_deliveries (orgid, subscription_id, inflight_at)";
const layouts={sequence:[seq], separate:[seq,active], combined:[byStatus], both:[seq,byStatus],
  registered:[byStatus], compatible:[seq,byStatus]};
const mf=localEvents((await compileEvents(worker)).text);
try {
  const db=await mf.getD1Database("DB");
  await migrate(db,migrations);
  const live=async()=> (await db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='held_deliveries' AND sql IS NOT NULL ORDER BY name").all()).results
    .map(x=>x.sql.replace(/\s+/g," ")).filter(sql=>!sql.includes("held_deliveries_inflight"));
  const selected=await live();
  assert.deepEqual(selected, layouts.compatible);
  const triggers=migrations.filter(sql=>sql.startsWith("CREATE TRIGGER delivery_waiting_"));
  assert.equal(triggers.length,3);
  for(const trigger of triggers) await db.prepare("DROP TRIGGER "+trigger.split(" ")[2]).run();
  const rows=[];
  for(const [layout,indexes] of Object.entries(layouts)) {
    for(const sql of await live()) {
      const [,name]=sql.match(/^CREATE INDEX (held_deliver(?:y|ies)_\w+) /);
      await db.prepare("DROP INDEX "+name).run();
    }
    await migrate(db,indexes);
    if(layout==="registered") await migrate(db,triggers);
    for(const depth of [0,1,64,1024,10000]) for(const cap of [1,10,100]) {
      const response = await mf.dispatchFetch("https://worker.invalid/",{
        method:"POST",body:JSON.stringify({depth,cap}),
      });
      assert(response.ok, "workerd pressure check failed");
      const row=await response.json();
      const overflow=Number(depth===10000);
      assert.deepEqual(row.result,{sent:0,shed:overflow});
      const waiting=depth+1-row.steps-overflow;
      const measured=layout==="registered" || layout==="compatible";
      assert.deepEqual(row.state,{total:cap+waiting,active:cap,tagged:cap,overflow,counted:measured?waiting:null});
      rows.push({layout,...row});
    }
  }
  const implementation=createHash("sha256").update(readFileSync("apps/events/src/backpressure.ts")).digest("hex");
  const migration=createHash("sha256").update(readFileSync("apps/events/migrations/0019_delivery_claim.sql")).digest("hex");
  console.log(JSON.stringify({experiment:1,node:process.version,runtime:localVersions(),implementation,migration,
    selected,layouts,rows},null,2));
}finally{await mf.dispose();}
