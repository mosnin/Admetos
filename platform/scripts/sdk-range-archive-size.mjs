// Linux. Use --max-old-space-size=48 --max-semi-space-size=4 before this script for --wide.
// Temporary files only. Wide replay requires 512 readable SQLite files and at least 3 GiB of free space.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { closeSync, fsyncSync, mkdtempSync, openSync, readSync, rmSync, statSync, writeSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { getHeapStatistics } from "node:v8";

const [project,flag]=process.argv.slice(2);
assert(project && process.platform==="linux" && (!flag || flag==="--wide"),"Supply an installed starter directory on Linux");
const req=createRequire(resolve(project,"package.json"));
const load=name=>import(pathToFileURL(req.resolve("@admetos/sdk/"+name)));
const { defineApp, z, SDK_VERSION }=await load("app");
const { portableRecords }=await load("archive");
const { address }=await load("geometry");
const { lifecycle }=await load("lifecycle");
const { initializeOwner, openOwner, splitOwner }=await load("owners");
const { storeKey }=await load("storage");

const depth=flag?9:0, width=2**depth, total=width*8;
const kib=1024, field=192*kib;
const heapLimit=getHeapStatistics().heap_size_limit;
if (flag) assert(heapLimit<field*width,"Limit the heap before starting the wide trial");

const appId="sheets", orgId="org_original", newOrg="org_reopened", scopes=["context:read"];
const app=defineApp({
  manifest:{
    manifestVersion:1,id:appId,name:"Sheets",description:"Synthetic archive load",homepage:"https://sheets.example",
    publisher:{name:"Sheets",url:"https://sheets.example"},
    auth:{redirectUris:["https://sheets.example/cb"],scopes:["openid",...scopes]},
    mcp:{url:"https://sheets.example/mcp"},
    objects:[{kind:"page",is:"document",url:"https://sheets.example/p/{id}"}],
  },
  tools:{get:{description:"Read a page.",input:z.strictObject({}),output:z.strictObject({}),scopes,policy:{effect:"read"}}},
});
const registry=lifecycle(app), schema=z.strictObject({body:z.string().length(field)});
const port=portableRecords(app,[{kind:"page",schemaVersion:3,schema}]);
const ids=[];
let candidate=0;
// A strict alternation. Every active writer has a large first record and stays in the merge until the last pass.
for (let n=0;n<total;n++) {
  for (;;) {
    const subject="urn:admetos:sheets:page:"+String(candidate++).padStart(10,"0");
    if ((address(orgId,subject).home>>>(24-depth))===n%width) { ids.push(subject); break; }
  }
}
function value(n) {
  if (n>=7*width) return null;
  const code=String(n).padStart(8,"0");
  return {body:code+String.fromCharCode(97+n%26).repeat(field-code.length)};
}
const version=n=>2+n%31;
const measurements=[];
function observe(stage) {
  const {heapUsed,external,rss}=process.memoryUsage();
  measurements.push({stage,heapUsed,external,rss,maxRSSKiB:process.resourceUsage().maxRSS});
  console.error(stage,"peak KiB",measurements.at(-1).maxRSSKiB);
}
function confirmation() {
  let n=0;
  const review={
    current:()=>true,maxRecords:total,maxBytes:1<<30,
    allow(row) {
      assert.equal(row.subject,ids[n]);
      assert.equal(row.version,version(n));
      assert.equal(row.value?.body,value(n)?.body);
      assert.equal(row.value===null,n>=7*width);
      if (++n%512===0) observe("row-"+n);
      return true;
    },
  };
  return {review,finished:()=>assert.equal(n,total)};
}
function phase(name,action) {
  const pass=confirmation();
  const result=action(pass.review);
  pass.finished();
  observe(name);
  return result;
}

function open(file,readOnly=false) {
  const db=new DatabaseSync(file,{readOnly});
  db.exec("PRAGMA cache_size=-96; PRAGMA mmap_size=0;");
  if (!readOnly) db.exec("PRAGMA synchronous=FULL");
  return db;
}

function initialize(dir) {
  const path=join(dir,"first.db"), db=open(path);
  const root=initializeOwner(db,appId);
  const pathFor=w=>w.ownerId===root.ownerId?path:join(dir,w.ownerId+".db");
  const store=openOwner(db,root);
  const grant=store.transaction(tx=>registry.install(tx,{orgId,accountsId:"ins_trial",expectedRevision:0,scopes}));
  db.close();
  let leaves=[root];
  for (let i=0;i<depth;i++) {
    const next=[];
    for (const binding of leaves) {
      const handle=open(pathFor(binding));
      const split=splitOwner(handle,binding,{review:{reference:"make-sources",maxRows:1,maxSharedRows:1},pathFor});
      assert.equal(split.counts.shared,1);
      handle.close();
      next.push(split.left,split.right);
    }
    leaves=next;
  }
  for (const [i,binding] of leaves.entries()) {
    const handle=open(pathFor(binding));
    openOwner(handle,binding).transaction(tx=>{
      for (let n=i;n<total;n+=width) {
        tx.put(storeKey("record",orgId,ids[n],grant.installationId),
          JSON.stringify({schemaVersion:3,version:version(n),value:value(n)}));
      }
    });
    handle.close();
  }
  return {leaves,pathFor,grant};
}

function readSources(layout,action) {
  const handles=[];
  let keys=0, values=0, peakHeads=0;
  try {
    const result=action({
      grant:layout.grant,writers:layout.leaves,maxWriters:width,maxKeys:total,
      connection(binding) {
        const db=open(layout.pathFor(binding),true);
        handles.push(db);
        return {
          exec(sql) { return db.exec(sql); },
          prepare(sql) {
            assert(!/^(INSERT|UPDATE|DELETE|CREATE)/.test(sql));
            const stmt=db.prepare(sql);
            return { all(...params) {
              const records=stmt.all(...params);
              if (sql.includes("WHERE k>? AND k<?")) {
                keys+=records.length;
                peakHeads=Math.max(peakHeads,keys-values);
              }
              if (sql.includes("AS payload") && JSON.parse(params[0])[2]==="record") values+=records.length;
              return records;
            }};
          },
        };
      },
    });
    assert.deepEqual([handles.length,keys,values,peakHeads],[width,total,total,width]);
    return {result,reads:{keys,values,peakHeads}};
  } finally {
    for (const db of handles) db.close();
  }
}

function* chunks(file) {
  const fd=openSync(file,"r");
  const block=Buffer.alloc(64*kib+1);
  try {
    for (;;) {
      const n=readSync(fd,block,0,block.length,null);
      if (!n) break;
      yield block.subarray(0,n);
    }
  } finally { closeSync(fd); }
}

function trial(dir) {
  observe("start");
  const layout=initialize(dir);
  observe("seeded");
  const {result:scan,reads}=phase("inspected",review=>readSources(layout,source=>
    port.scanWriters({orgId,snapshotId:"size-1"},source,review)));
  assert.equal(scan.inventory.kinds[0].live,7*width);
  assert.equal(scan.inventory.kinds[0].deleted,width);
  const output=join(dir,"set.jsonl");
  const fd=openSync(output,"wx",0o600);
  let exported;
  try {
    exported=phase("exported",review=>readSources(layout,source=>port.exportWriters(scan,source,b=>writeSync(fd,b),review)));
    fsyncSync(fd);
  } finally { closeSync(fd); }
  const {result:archive}=exported;
  assert.deepEqual(exported.reads,reads);
  assert.equal(statSync(output).size,archive.bytes);
  const tooSmall={...confirmation().review,maxBytes:archive.bytes-1};
  assert.throws(()=>port.verify(archive,chunks(output),tooSmall),/limit/);
  phase("verified",review=>port.verify(archive,chunks(output),review));
  const target=join(dir,"result.db");
  const db=open(target);
  const owner=initializeOwner(db,appId);
  const installation={orgId:newOrg,accountsId:"ins_receiver",expectedRevision:0,scopes};
  const plan={owner,installation,archive};
  const grant=phase("committed",review=>port.importOwner(db,plan,chunks(output),review));
  db.close();
  const check=open(target,true);
  const installed=phase("reopened",review=>port.inspectImport(check,plan,review));
  assert.deepEqual(installed,grant);
  check.close();
  const independent=JSON.parse(execFileSync("python3",["-IBS",join(import.meta.dirname,"sdk-range-archive-size.py"),
    dir,String(depth)],{input:JSON.stringify(plan),encoding:"utf8"}));
  assert.deepEqual(independent,{bytes:archive.bytes,rows:total,deleted:width,values:7*width,writers:width});
  observe("confirmed");
  const outcomes={depth,firstFields:width*field,field,raw:7*width*field,rows:total,reads,
    archive,independent,passes:5,byteCeiling:true,candidates:candidate};
  const maxRSSKiB=process.resourceUsage().maxRSS;
  const report={experiment:1,node:process.version,sdk:SDK_VERSION,platform:process.platform,arch:process.arch,
    outcomes,observed:{maxRSSKiB,heapLimit,measurements}};
  if (flag) assert(archive.bytes>maxRSSKiB*kib,"Process peak exceeded the file");
  return report;
}

const dir=mkdtempSync(join(tmpdir(),"record-archive-size-"));
try { console.log(JSON.stringify(trial(dir),null,2)); }
finally { rmSync(dir,{recursive:true,force:true}); }
