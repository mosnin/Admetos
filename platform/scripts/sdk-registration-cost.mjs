// Local D1 statement accounting. No live keys, external traffic or timing claims.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { compileEvents, localEvents, localVersions, migrate, migrations } from "./sdk-worker-sql.mjs";

const source=String.raw`
import { activateWebhook, inspectWebhook, liveRoom, prepareWebhook, pruneWebhooks, retireWebhook } from "./src/webhook-store.ts";
import { WEBHOOK_LIMITS } from "@admetos/contracts";

export default {async fetch(request,{DB:raw}){
  const {after,history,other,foreign,expired,open,replacing}=await request.json();
  const org="org_limits01", app="notes", now=2_000_000;
  const results={};
  let stage;
  const start=name=>{ stage=results[name]={calls:0,statements:0,read:0,written:0}; };
  function count(reply){
    stage.statements++;
    stage.read+=reply.meta.rows_read;
    stage.written+=reply.meta.rows_written;
    return reply;
  }
  const db={
    prepare(sql){return {bind(...args){
      const item=raw.prepare(sql).bind(...args);
      return {item,
        async first(){stage.calls++;return count(await item.all()).results[0]??null;},
        async run(){stage.calls++;return count(await item.run());},
      };
    }};},
    async batch(list){stage.calls++;return (await raw.batch(list.map(x=>x.item))).map(count);},
  };
  const run=(sql,...args)=>raw.prepare(sql).bind(...args).run();
  await raw.prepare("DELETE FROM subscriptions").run();
  const rows="WITH RECURSIVE items(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM items WHERE n<?1) ";
  async function subscribers(n,prefix,tenant,retired,distinct){
    if(n===0) return;
    await run(rows+"INSERT INTO subscriptions(id,orgid,app,filter,endpoint,secret,created_at,disabled_at) "+
      "SELECT ?2||n, ?3, "+(distinct?"'app-'||n":"?4")+", 'com.admetos.*', 'https://example.org/events', 'unused', 1, "+
      (retired?"2":"NULL")+" FROM items",n,prefix,tenant,...(distinct?[]:[app]));
  }
  if(replacing!==undefined){
    await subscribers(history,"past",org,true,false);
    await subscribers(50-replacing,"current",org,false,false);
    await subscribers(replacing,"past-live",org,false,false);
    await run("UPDATE subscriptions SET webhook_installation=CASE WHEN id LIKE 'current%' THEN ? ELSE ? END "+
      "WHERE disabled_at IS NULL",JSON.stringify({id:"demo",generation:2}),JSON.stringify({id:"demo",generation:1}));
    await raw.prepare("DELETE FROM pending_webhooks").run();
    const binding={webhookVersion:1,orgId:org,appId:app,id:"sub_"+"1".repeat(32),createdAt:now,
      filter:"com.admetos.*",endpoint:"https://example.org/events",installation:{id:"demo",generation:2}};
    if(!await prepareWebhook(raw,binding,"unused")) throw Error("no replacement");
    start("promotion");
    const result=await activateWebhook(db,binding,now);
    const count=async sql=>(await raw.prepare("SELECT count(*) n FROM "+sql).first()).n;
    return Response.json({...results,state:result.state,live:await count("subscriptions WHERE disabled_at IS NULL"),
      erased:await count("subscriptions WHERE disabled_at IS NOT NULL AND secret=''"),
      pending:await count("pending_webhooks")});
  }
  await subscribers(49,"live",org,false,false);
  await subscribers(history,"past",org,true,false);
  await subscribers(other,"sibling",org,false,true);
  await subscribers(foreign,"outside","org_other001",false,true);

  start("count");
  const prior="SELECT count(*) AS n FROM subscriptions";
  const row=await db.prepare(prior+(after?" INDEXED BY live_app_subscriptions":"")+
    " WHERE orgid = ? AND app = ? AND disabled_at IS NULL").bind(org,app).first();
  if(row.n!==49) throw Error("wrong count");
  start("register");
  const insert="INSERT INTO subscriptions(orgid,app,id,filter,endpoint,secret,created_at,quiet) ";
  const mutation=after?"SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8 WHERE "+liveRoom:"VALUES (?, ?, ?, ?, ?, ?, ?, ?)";
  const added=await db.prepare(insert+mutation).bind(org,app,"test","com.admetos.*","https://example.org/events","unused",now,null).run();
  if(!added.meta.changes) throw Error("no insertion");
  start("retire");
  await db.prepare("UPDATE subscriptions SET disabled_at=COALESCE(disabled_at,?),disabled_reason='unsubscribed'"+
    (after?",secret=''":"")+" WHERE id=? AND orgid=? AND app=? AND disabled_at IS NULL").bind(now,"test",org,app).run();

  if(after){
    await raw.prepare("DELETE FROM pending_webhooks").run();
    for(const [n,live] of [[expired,false],[open,true]]){
      if(n===0) continue;
      await run(rows+"INSERT INTO pending_webhooks(id,orgid,app,webhook_installation,filter,endpoint,secret,created_at,expires_at) "+
        "SELECT ?2||n,?3,?4,'{}','com.admetos.*','https://example.org/events','unused',?5,?6 FROM items",
        n,live?"ok":"late",org,app,live?now:now-WEBHOOK_LIMITS.preparationMs,live?now+WEBHOOK_LIMITS.preparationMs:now);
    }
    const binding={webhookVersion:1,orgId:org,appId:app,id:"sub_"+"8".repeat(32),createdAt:now,
      filter:"com.admetos.*",endpoint:"https://example.org/events",installation:{id:"demo",generation:1}};
    start("prepare");
    if(!await prepareWebhook(db,binding,"unused")) throw Error("no preparation");
    start("prepared");
    const get=()=>inspectWebhook(db,org,app,binding.id,now);
    if((await get()).state!=="prepared") throw Error("not prepared");
    start("activate");
    if((await activateWebhook(db,binding,now)).state!=="active") throw Error("not active");
    start("active");
    if((await get()).state!=="active") throw Error("not promoted");
    start("retireStaged");
    if(!await retireWebhook(db,binding,now)) throw Error("no retirement");
    start("prune");
    if(await pruneWebhooks(db,now)!==Math.min(expired,500)) throw Error("wrong sweep");
  }
  return Response.json(results);
}};
`;
const cases=[{history:0,other:0,foreign:0,expired:0,open:0}];
for(const n of [100,1000,10000,50000]){
  for(const values of [{history:n},{other:n},{foreign:n},{other:n,history:n},{expired:n},{expired:n,open:49}]){
    cases.push({...cases[0],...values});
  }
}
const at=migrations.findIndex(sql=>sql.includes("CREATE TABLE pending_webhooks"));
assert(at>0);
const mf=localEvents((await compileEvents(source)).text);
try{
  const db=await mf.getD1Database("DB");
  for(const after of [false,true]){
    await migrate(db,after?migrations.slice(at):migrations.slice(0,at));
    for(const item of cases){
      const {history,other,foreign,expired,open}=item;
      const response=await mf.dispatchFetch("https://fixture.example.org/",{
        method:"POST",body:JSON.stringify({after,history,other,foreign,expired,open}),
      });
      assert.equal(response.status,200,"D1 comparison");
      item[after?"after":"before"]=await response.json();
    }
  }
  const replacements=[];
  for(const history of [0,50_000]){
    for(const replacing of [0,1,2,8,25,49,50]){
      const response=await mf.dispatchFetch("https://fixture.example.org/",{
        method:"POST",body:JSON.stringify({history,replacing}),
      });
      assert.equal(response.status,200,"D1 replacement");
      const row=await response.json();
      assert.equal(row.erased,replacing);
      assert.equal(row.live,50-replacing+Number(replacing>0));
      assert.equal(row.pending,Number(replacing===0));
      assert.equal(row.state,replacing?"active":"prepared");
      replacements.push({history,replacing,...row});
    }
  }
  const digest=path=>createHash("sha256").update(readFileSync("apps/events/"+path)).digest("hex");
  console.log(JSON.stringify({
    experiment:2,node:process.version,runtime:localVersions(),store:digest("src/webhook-store.ts"),
    schema:digest("migrations/0020_webhook_registration.sql"),cases,replacements,
  },null,2));
} finally { await mf.dispose(); }
