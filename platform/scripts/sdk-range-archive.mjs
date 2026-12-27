// Optional installed-package trial for sdk-range-move.mjs. Synthetic data and temporary files only.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const policy = {
  maxRecords:104, maxBytes:32768, current:()=>true,
  allow:row=>row.subject.startsWith("urn:admetos:demo:profile:") && /^Profile \d+$/.test(row.value?.title),
};
const put = (path,bytes)=>writeFileSync(path,bytes,{flag:"wx",mode:0o600});

function open(path) {
  const db=new DatabaseSync(path);
  db.exec("PRAGMA synchronous=FULL; PRAGMA cache_size=2; PRAGMA cache_spill=ON");
  return db;
}

// This branch runs only in a disposable test process. Kill the process itself at a selected SQLite boundary.
export function interrupt(phase,port) {
  assert(["copy","before","after"].includes(phase));
  const dir=readFileSync(0,"utf8");
  const bytes=readFileSync(join(dir,"independent.jsonl"));
  const plan=JSON.parse(readFileSync(join(dir,"plan.json")));
  const db=open(join(dir,"destination.db"));
  let copied=0;
  function stop() {
    writeSync(1,JSON.stringify({phase,copied}));
    process.kill(process.pid,"SIGKILL");
  }
  const connection={
    prepare(sql) {
      const query=db.prepare(sql);
      return {
        all:(...args)=>query.all(...args),
        run(...args) {
          const done=query.run(...args);
          if (sql.startsWith("INSERT INTO admetos_sdk_v1") && JSON.parse(args[0])[2]==="record") {
            if (++copied===51 && phase==="copy") stop();
          }
          return done;
        },
      };
    },
    exec(sql) {
      if (sql==="COMMIT" && phase==="before") stop();
      db.exec(sql);
      if (sql==="COMMIT" && phase==="after") stop();
    },
  };
  port.importOwner(connection,plan,[bytes],policy);
  throw Error("Did not reach the selected import boundary");
}

function checkExit(phase,run,port,plan) {
  const {project,script,dir}=run;
  const result=spawnSync(process.execPath,["--no-warnings",script,project,"--archive-stop",phase],{
    input:dir,encoding:"utf8",timeout:45000,
  });
  if (result.error) throw result.error;
  assert.equal(result.signal,"SIGKILL",result.stderr);
  const stopped=JSON.parse(result.stdout);
  assert.deepEqual(stopped,{phase,copied:phase==="copy"?51:104});
  // Give SQLite a writable connection for rollback journal recovery first.
  const target=join(dir,"destination.db");
  const reopened=open(target);
  assert.equal(reopened.prepare("PRAGMA integrity_check").get().integrity_check,"ok");
  const rows=reopened.prepare("SELECT COUNT(*) AS n FROM admetos_sdk_v1").get().n;
  reopened.close();
  const readOnly=new DatabaseSync(target,{readOnly:true});
  const grant=port.inspectImport(readOnly,plan,policy);
  readOnly.close();
  assert.equal(rows,phase==="after"?107:1);
  assert.equal(!!grant,phase==="after");
  return {...stopped,rows,committed:!!grant};
}

function capture(port,scan,source) {
  // This experiment holds at most 32 KiB. The separate large-file replay uses a bounded file stream.
  const chunks=[];
  const archive=port.exportWriters(scan,source,bytes=>{chunks.push(bytes);return bytes.length;},policy);
  return {archive,bytes:Buffer.concat(chunks)};
}

export function start(port,orgId,grant,root,db) {
  const source={writers:[root],connection:()=>db,grant,maxWriters:8,maxKeys:104};
  const id={orgId,snapshotId:"population-104"};
  const scan=port.scanWriters(id,source,policy);
  const first=capture(port,scan,source);
  return {
    async complete(run) {
      const {dir,load,writers,connections,appId,writes,issuer,auth,TEST_ORG,TEST_AGENT,serve,call,registry,
        person,agent,address}=run;
      const {initializeOwner,openOwner}=await load("sdk/owners");
      const {storeKey}=await load("sdk/storage");
      const lookup=new Map(writers.map((w,i)=>[w.ownerId,connections[i]]));
      const cut={...source,writers,connection:w=>lookup.get(w.ownerId)};
      const next=capture(port,scan,cut);
      assert.deepEqual(first,next);
      assert.equal(writers.length,8);
      put(join(dir,"one.jsonl"),first.bytes);
      put(join(dir,"eight.jsonl"),next.bytes);
      const destination=join(dir,"destination.db");
      const initial=open(destination);
      const owner=initializeOwner(initial,appId);
      const target="org_example2";
      const installation={orgId:target,accountsId:"ins_destination",expectedRevision:0,scopes:["context:read"]};
      const plan={archive:first.archive,owner,installation};
      assert.equal(port.inspectImport(initial,plan,policy),null);
      initial.close();
      put(join(dir,"plan.json"),JSON.stringify(plan));
      const independent=phase=>execFileSync("python3",["-IBS",join(import.meta.dirname,"sdk-range-archive.py"),dir,phase],
        {encoding:"utf8"});
      independent("encode");
      const stops=["copy","before","after"].map(phase=>checkExit(phase,run,port,plan));
      const checked=JSON.parse(independent("check"));
      const db=open(destination);
      const created=port.inspectImport(db,plan,policy);
      assert.notEqual(created.installationId,grant.installationId);
      assert.throws(()=>port.importOwner(db,plan,[first.bytes],policy),/destination/);
      const store=openOwner(db,owner);
      const again=port.scanWriters({...id,orgId:target},{...source,grant:created,writers:[owner],connection:()=>db},policy);
      assert.equal(again.recordsDigest,scan.recordsDigest);
      const endpoint=serve(store);
      const access={...auth,scope:"context:read"};
      const human=await issuer.accessToken({...access,org:{...TEST_ORG,id:target}});
      const worker=await issuer.agentToken({...access,org:target});
      const sample={urn:writes[0].input.urn};
      for (const token of [human,worker]) await call(endpoint,token,"prepare",sample,403);
      // Deliberate separate admission only after observing the committed origin and reconciling access.
      store.transaction(tx=>{
        assert(registry.enroll(tx,{orgId:target,userId:"usr_test0001",role:"admin"}));
        assert(registry.admitAgent(tx,target,TEST_AGENT.id));
      });
      for (const token of [person,agent]) await call(endpoint,token,"prepare",sample,403);
      const homes=new Set(), groups=new Set();
      let reads=0,absent=0;
      for (const [i,{input}] of writes.entries()) {
        const token=i%2?worker:human;
        const {urn,requestId,title}=input;
        const point=address(target,urn);
        homes.add(point.home);
        groups.add(point.home>>>12);
        const saved=await call(endpoint,token,"prepare",{urn});
        assert.equal(saved.version,1);
        assert.deepEqual(saved.value,{title});
        reads++;
        assert.equal((await call(endpoint,token,"proof",{urn,requestId})).receipt,null);
        absent++;
      }
      const rows=db.prepare("SELECT k FROM admetos_sdk_v1").all().map(r=>JSON.parse(r.k));
      assert(rows.every(key=>!["operation","event","view"].includes(key[2])));
      assert.equal(rows.length,109);
      const witness=JSON.parse(store.transaction(tx=>tx.get(storeKey("record-import",appId,target))));
      assert.equal(witness.importVersion,1);
      db.close();
      return {archive:first.archive,writers:[1,8],stops,checked,reads,absent,unadmitted:2,oldWorkspace:2,
        homeCount:homes.size,prefixCount:groups.size};
    },
  };
}
