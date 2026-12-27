// Unmodified queue handling against an isolated SQLite store and local workerd + D1.
// Run from platform with the built SDK. Uses synthetic queue and directory ports.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { compileEvents, oldSelection, localEvents, localVersions, migrate, migrations } from "./sdk-worker-sql.mjs";
import { EventEnvelope, TypeFilter, matchesFilter, accountsUrn } from "../packages/contracts/dist/index.js";

const { values } = parseArgs({ options: {
  worker: {type:"boolean"}, prior: {type:"string"}, admission: {type:"string"}, legacy: {type:"boolean"}, missingFinal: {type:"boolean"},
} });
const digest = text => createHash("sha256").update(text).digest("hex");
const control = "59bae1a1f42a6ef5c30d34100fc6564c38f3282ba1ed9f29c5cce535d59dac9c";
const entry = readFileSync(values.prior ?? "apps/events/src/queue.ts", "utf8");
const indexed = "637eac7ee550593c16a048405df33c1e8d8c9aead1e31402f0f800dbefd72fc7";
if (values.prior) assert([control,indexed].includes(digest(entry)), "Use a reviewed previous queue");
const admission = readFileSync(values.admission ?? "apps/events/src/backpressure.ts", "utf8");
if (values.admission) {
  assert(values.prior, "Use the earlier admission code with its queue");
  assert.equal(digest(admission), "56af48e75180add0f03b5ec154139a50f8ef11c2b8cbe4d6ce67790e6a9b4e6d");
}
if (values.missingFinal && values.legacy) throw Error("Choose one database layout");
const current = digest(entry)!==control;
// A retired import occurs only in the old consumer's probe path. Keep the
// original selection and new admission source intact, fail on any probe.
const adapter = values.prior && !values.admission
  ? '\nexport function settleProbe() { throw Error("Probe outside fanout comparison"); }' : "";
let selection = readFileSync("apps/events/src/webhook-selection.ts");
const options = {plugins:[{name:"review", setup(build) {
  if (values.admission) selection = oldSelection(build);
  build.onLoad({filter:/\/events\/src\/backpressure\.ts$/}, () => ({contents:admission+adapter, loader:"ts"}));
  build.onLoad({filter:/\/events\/src\/queue\.ts$/}, () => ({contents:entry, loader:"ts"}));
}}]};
const source = String.raw`
import { handleQueue } from "./src/queue.ts";
export async function exercise(raw, {org, id, now, unavailable}) {
  const selection = [];
  const output = {grants:[], finals:[], queue:[], timers:[], realtime:[], settle:[]};
  let calls = 0;
  let attempts = 0;
  const db = {
    async batch(items) {
      calls++;
      return raw.batch(items.map(t=>t.item));
    },
    prepare(sql) {
      const selecting = /^\s*SELECT\b/i.test(sql) && /\bFROM subscriptions\b/i.test(sql);
      if (selecting) attempts++;
      return {bind(...params) {
        const statement = raw.prepare(sql).bind(...params);
        return {
          item:statement,
          async all() {
            const result = await statement.all();
            calls++;
            if (selecting) {
              selection.push({ sql:sql.replace(/\s+/g," ").trim(), params,
                count:result.results.length, read:result.meta.rows_read ?? null,
                bytes:JSON.stringify(result.results).length,
                ids:result.results.map(row => row.id) });
            }
            return result;
          },
          async run() { calls++; return statement.run(); },
          async first() { return (await this.all()).results[0] ?? null; },
        };
      }};
    },
  };
  const grant = {subscribes:["com.admetos.*"]};
  const select = m => output.queue.push(m.kind === "approval" ? "approval" :
    (m.final ? "final " : "normal ") + m.subscriptionId);
  const msg = {attempts:1, body:{kind:"fanout", orgid:org, id},
    ack(){ output.settle.push("ack"); }, retry(opt){ output.settle.push("retry "+opt.delaySeconds); }};
  await handleQueue({messages:[msg]}, {
    db, now:()=>now, approvals:{}, installations:{
      async grant(owner, app) {
        if (owner !== org) throw Error("unexpected workspace");
        output.grants.push(app);
        if (unavailable && app === "outage") throw Error("fixture directory unavailable");
        if (app === "removed" || app === "missing") return null;
        return app === "narrowed" ? {subscribes:[]} : grant;
      },
      async removedGrant(owner, app, installation) {
        if (owner !== org || installation !== "inst_old") throw Error("unexpected installation");
        output.finals.push(app);
        return {...grant,removedAt:now-100};
      },
    },
    realtime:{async publish(channel){ output.realtime.push(channel); }},
    queue:{async send(m){ select(m); }, async sendBatch(batch){ for (const {body} of batch) select(body); }},
    quietTimers:{async arm(item){ output.timers.push([item.subscriptionId,item.afterSeconds,item.at]); }},
    fetch:async()=>{ throw Error("unexpected network request"); },
  });
  const disabled = await raw.prepare(
    "SELECT id,disabled_reason FROM subscriptions WHERE orgid=? AND disabled_at=? ORDER BY id"
  ).bind(org,now).all();
  output.disabled = disabled.results.map(row => [row.id,row.disabled_reason]);
  const held = await raw.prepare(
    "SELECT subscription_id AS id, inflight_at AS t FROM held_deliveries WHERE orgid=? ORDER BY subscription_id"
  ).bind(org).all();
  output.held = held.results.map(row => [row.id,row.t!==null]);
  return {output, selection, calls, attempts};
}
export default {async fetch(req,env) {
  try {return Response.json(await exercise(env.DB,await req.json()));}
  catch (err) {return new Response(String(err),{status:500});}
}};
`;
const bundle = await compileEvents(source, options);
const sqlite = new DatabaseSync(":memory:");
const mf = values.worker && localEvents(bundle.text);
const { exercise } = await import("data:text/javascript;base64," + Buffer.from(bundle.contents).toString("base64"));

function local(sql) {
  const statement = sqlite.prepare(sql);
  function bind(...params) {
    assert(params.length <= 100);
    return {bind,
      all:()=>({results:statement.all(...params),meta:{}}),
      run:()=>({results:[],meta:statement.run(...params)}),
    };
  }
  return bind();
}
const raw = mf ? await mf.getD1Database("DB") : {
  prepare:local,
  batch(statements) {
    sqlite.exec("BEGIN");
    try {
      const results=statements.map(s=>s.run());
      sqlite.exec("COMMIT");
      return results;
    } catch (error) {
      sqlite.exec("ROLLBACK");
      throw error;
    }
  },
};
const now = 2_000_000;
const type = "com.admetos.notes.note.changed";
const removal = "com.admetos.accounts.installation.removed";
const restricted = "com.admetos.drive.memory.file_removed";
const approval = "com.admetos.govern.call_approval.requested";
const all = "com.admetos.*";
const run = (sql,...params)=>raw.prepare(sql).bind(...params).run();
const watch = {after_seconds:120,match:{}};
const claims = migrations.findIndex(s=>s.includes("ADD COLUMN delivery_claim"));
assert(claims>=0);
const schema = values.admission ? migrations.slice(0,claims) : migrations;
const ddl = schema.filter(sql => (!values.legacy || !sql.includes("subscription_filter")) &&
  (!values.missingFinal || !sql.includes("subscription_filter_final")));
const ids = new Map();
const choices = [
  ["exact", "desk", type, {quiet:watch}],
  ["duplicate", "desk", type],
  ["prefix", "usage", "com.admetos.notes.note.*", {paused:true}],
  ["app", "owner", "com.admetos.notes.*", {quiet:{...watch,match:{subject:"another"}}}],
  ["global", "reader", all],
  ["cross", "alert", "com.admetos.*.note.changed"],
  ["cross-all", "feed", "com.admetos.*.note.*"],
  ["inactive", "owner", type, {off:"failing"}],
  ["deeper", "audit", type+".*"],
  ["wrong", "usage", "com.admetos.notes.item.*"],
  ["narrowed", "narrowed", type],
  ["missing", "missing", type],
];
const single = choices.slice(0,1);
const jobs = [
  ["empty",0,[]], ["only other",1,[]], ["only target",0,single],
  ["dozens",32,single], ["none",4096,[]], ["sparse",4096,single],
  ["mixed",4096,choices],
  ["unavailable",32,[...single, ["denied","outage",type]],type],
  ["gone",32,single],
  ["broadcast",0,Array.from({length:32},(_,i)=>["all-"+i,"group-"+Math.floor(i/8),all])],
  ["private",4096,[["neighbour","other",all],["permitted","stored","com.admetos.*.memory.*"]],restricted],
  ["final",4096,[
    ["current","removed",all],["recent","removed",removal,{off:"uninstalled",age:95}],
    ["earlier","removed",all,{off:"uninstalled",age:101}],
    ["failed","removed",all,{off:"failing"}], ["another","elsewhere",all,{off:"uninstalled"}],
    ["control","console",all],["disabled-unrelated","removed",type,{off:"uninstalled"}],
  ],removal],
  ["other history",4096,[["control","console",all]],removal],
  ["unrelated history",4096,[["current","removed",all]],removal],
  ["matching history",4096,[["current","removed",all]],removal],
  ["approval",32,[["accepted","review","com.admetos.*.call_approval.requested"]],approval],
  // Persisted history outside today's five-part grammar must keep the original behavior.
  ["old shape",32,[["prefix","reader","com.admetos.notes.*"],["global","viewer",all]],"com.admetos.notes.changed"],
];

const fixtures = [];
async function seed([name,n,rows,eventType=type], rank) {
  const org = "org_sample"+String(rank).padStart(3,"0");
  const id = "fixture-event-"+rank;
  const source = eventType.split(".")[2];
  const event = {id, orgid:org, type:eventType, specversion:"1.0", source:"adm://"+source,
    actorid:source, actortype:"system", time:"2026-01-01T00:00:00Z", datacontenttype:"application/json",
    ...(eventType===removal && {subject:accountsUrn("installation","inst_old"),
      data:{org,by:"usr_owner0001",appId:"removed",installationId:"inst_old"}})};
  assert.equal(EventEnvelope.safeParse(event).success,name!=="old shape");
  if (name!=="gone") await run(
    "INSERT INTO events(orgid,id,type,source,publisher_org,publisher_app,envelope,received_at) VALUES (?,?,?,?,?,?,?,?)",
    org,id,event.type,event.source,org,source,JSON.stringify(event),now-200);
  const cols = "(id,orgid,app,filter,endpoint,secret,created_at,paused_until,disabled_at,disabled_reason,quiet)";
  const history = name.endsWith("history");
  if (n) {
    const app = history && name!=="other history" ? "'removed'" : "'observer-' || CAST(n/50 AS INTEGER)";
    const filter = history && name!=="unrelated history" ? "'com.admetos.*'" : "'com.admetos.supply.item.v' || n";
    const old = history ? "2, 'uninstalled'" : "NULL, NULL";
    await run(`WITH RECURSIVE numbers(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM numbers WHERE n+1 < ?1)
      INSERT INTO subscriptions ${cols} SELECT ?2 || '-other-' || n, ?2,
      ${app},${filter},'https://fixture.invalid', 'unused', 1, NULL, ${old}, NULL FROM numbers`, n,org);
  }
  const fixture = {name,n,rows:[],org,id,eventType,now,unavailable:name==="unavailable"};
  for (const [key,app,filter,options={}] of [...rows,["foreign","reader",all,{foreign:true}]]) {
    TypeFilter.parse(filter);
    const sub = org+"-"+key;
    const off = options.off ?? null;
    const params = [sub,options.foreign ? "org_other000" : org,app,filter,"https://fixture.invalid","unused",1,
      options.paused ? now+1 : null,off ? now-(options.age ?? 1) : null,off,
      options.quiet ? JSON.stringify(options.quiet) : null];
    await run("INSERT INTO subscriptions "+cols+" VALUES (?,?,?,?,?,?,?,?,?,?,?)", ...params);
    if (!options.foreign) {
      fixture.rows.push(params);
      ids.set(sub,key);
    }
  }
  fixtures.push(fixture);
}
const outcomes = {
  empty:[], "only other":[], "only target":["exact"], dozens:["exact"], none:[], sparse:["exact"],
  mixed:["exact","duplicate","app","global","cross","cross-all"],
  unavailable:[], gone:[], broadcast:jobs.find(job=>job[0]==="broadcast")[2].map(r=>r[0]),
  "other history":["control"],"unrelated history":[], "matching history":[],
  private:["permitted"], final:["control"], approval:["accepted"], "old shape":["prefix","global"],
};

function verify(fixture, {output, selection, calls, attempts}) {
  const {name, org, eventType} = fixture;
  const gone = name==="gone";
  const extra = name==="matching history" ? fixture.n : 0;
  const subjectHistory = extra > 0 || name==="unrelated history";
  const tracked = name==="other history" ? 0 : fixture.n;
  const expected = outcomes[name].map(k=>"normal "+org+"-"+k);
  if (subjectHistory) expected.push("final "+org+"-current");
  if (name==="approval") expected.push("approval");
  if (name==="final") expected.push(...["current","recent"].map(k=>"final "+org+"-"+k));
  assert.deepEqual(output.queue.sort(),expected.sort(),name);
  assert.deepEqual(output.settle,[fixture.unavailable ? "retry 30" : "ack"]);
  assert.deepEqual(output.finals,(name==="final" || subjectHistory)?["removed"]:[]);
  assert.deepEqual(output.disabled,name==="mixed" ? [[org+"-missing","uninstalled"],[org+"-narrowed","not_granted"]] : []);
  assert.deepEqual(output.timers,outcomes[name].includes("exact") ? [[org+"-exact",120,now-200]] : []);
  assert.equal(output.realtime.length,gone||name==="private"||fixture.unavailable ? 0 : 2);
  const flow = outcomes[name].map(k=>[org+"-"+k,true]);
  if (name==="mixed") flow.push([org+"-prefix",false]);
  assert.deepEqual(output.held,flow.sort((a,b)=>a[0]<b[0]?-1:1));
  assert.equal(selection.length,gone ? 0 : 1);
  const relevant = fixture.rows.filter(row=> !gone && matchesFilter(row[3],eventType) &&
    (row[8]===null || (name==="final" && row[2]==="removed" && row[9]==="uninstalled")));
  const candidates = selection.flatMap(item=>item.ids);
  assert.equal(new Set(candidates).size, candidates.length);
  assert(candidates.every(key=>key.startsWith(org+"-")));
  assert.deepEqual(candidates.filter(key=>ids.has(key) && relevant.some(row=>row[0]===key)).sort(),
    relevant.map(row=>row[0]).sort());
  if (extra) {
    assert.equal(candidates.filter(id=>id.startsWith(org+"-other-")).length,extra);
  }
  const granted = relevant.filter(row=>name!=="private" || row[2]==="stored").map(row=>row[2]);
  assert.deepEqual(output.grants.sort(),[...new Set(granted)].sort());
  assert(calls > 0);
  const sql = selection[0]?.sql;
  const params = selection[0]?.params ?? [];
  const retry = current && name!=="old shape" && (values.legacy || (values.missingFinal && eventType===removal));
  assert.equal(attempts, gone ? 0 : retry ? 2 : 1, name);
  if (!gone) {
    const planned = sqlite.prepare("EXPLAIN QUERY PLAN "+sql).all(...params).map(p=>p.detail);
    const label = eventType===removal ? "final" : name==="old shape" ? "legacy" : "normal";
    const signature = {sql,plan:planned,bind:params.length};
    if (statements[label]) assert.deepEqual(statements[label],signature);
    else statements[label]=signature;
  }
  const active = tracked + fixture.rows.filter(row=>row[8]===null ||
    (name==="final" && row[2]==="removed" && row[9]==="uninstalled")).length;
  assert.equal(candidates.length,gone ? 0 : !current || name==="old shape" ? active : relevant.length + extra);
  return {name, subscriptions:fixture.n+fixture.rows.length, candidates:candidates.length, relevant:relevant.length + extra,
    ...(current && {attempts}), bytes:selection[0]?.bytes ?? 0, rowsRead:selection[0]?.read ?? null, calls, granted:output.grants.length,
    queued:output.queue.length, held:output.held.length, timers:output.timers.length, result:output.settle[0],
    signature:digest(JSON.stringify(output))};
}
const statements = {};
try {
  for (const sql of ddl) sqlite.exec(sql);
  if (mf) await migrate(raw,ddl);
  for (const [i,job] of jobs.entries()) await seed(job,i);
  const rows = [];
  for (const fixture of fixtures) {
    const msg = {org:fixture.org,id:fixture.id,now,unavailable:fixture.unavailable};
    let detail;
    if (mf) {
      const response = await mf.dispatchFetch("https://worker.invalid/",{method:"POST",body:JSON.stringify(msg)});
      if (!response.ok) throw Error(await response.text());
      detail=await response.json();
    } else {
      detail=await exercise(raw,msg);
    }
    rows.push(verify(fixture,detail));
  }
  console.log(JSON.stringify({experiment:1, node:process.version, sqlite:sqlite.prepare("SELECT sqlite_version() AS v").get().v,
    runtime:mf?localVersions():null, implementation:digest(entry),
    ...(!values.admission && { admission:digest(admission) }), index:ddl.some(s=>s.includes("subscription_filter")),
    ...(current && {
      finalIndex:ddl.some(s=>s.includes("subscription_filter_final")),
      selection:digest(selection),
      contract:digest(readFileSync("packages/contracts/src/events.ts")),
    }),
    statements, rows},null,2));
} finally {
  sqlite.close();
  if (mf) await mf.dispose();
}
