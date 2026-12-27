// Exercise the exact guide listings using the trusted SDK kit and the compiler installed with Field Notes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

assert(process.argv[2], "Provide an installed Field Notes project");
const project = resolve(process.argv[2]);
const require = createRequire(join(project, "package.json"));
const fromProject = name => {
  const path = require.resolve(name);
  assert(path.startsWith(project+sep), "Use the project installation");
  return path;
};
const { openWriter, initializeOwner, writerChange, recoverWriters } =
  await import(pathToFileURL(fromProject("@admetos/sdk/owners")));
const { storeKey } = await import(pathToFileURL(fromProject("@admetos/sdk/storage")));
const { address } = await import(pathToFileURL(fromProject("@admetos/sdk/geometry")));
const workspace = mkdtempSync(join(tmpdir(), "admetos-transfer-guide-"));
const handles = [];

function database(name) {
  const db = new DatabaseSync(join(workspace,name+".sqlite"));
  handles.push(db);
  db.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL");
  return db;
}

async function compile() {
  const source = new URL("../docs/sdk/v1/transfer.md", import.meta.url);
  const local = new URL("../architecture/transfer.md", import.meta.url);
  const text = readFileSync(existsSync(source) ? source : local, "utf8");
  const blocks = Array.from(text.matchAll(/^\x60{3}ts\r?\n([\s\S]+?)^\x60{3}\r?$/gm), m => m[1]);
  assert.equal(blocks.length, 3);
  mkdirSync(join(workspace,"src"));
  writeFileSync(join(workspace,"src/guide.ts"),blocks.join("\n"));
  writeFileSync(join(workspace,"package.json"),'{"private":true,"type":"module"}');
  copyFileSync(join(project,"tsconfig.json"),join(workspace,"tsconfig.json"));
  symlinkSync(join(project,"node_modules"),join(workspace,"node_modules"),"dir");
  execFileSync(process.execPath,[fromProject("typescript/bin/tsc"),"-p","."], { cwd:workspace, stdio:"inherit" });
  return import(pathToFileURL(join(workspace,"dist/guide.js")));
}

async function check(guide, total, range) {
  const source = database(total+"-source");
  const root = initializeOwner(source, "demo");
  const product = openWriter(source,root);
  const subjects = Array.from({ length:total }, (_,i) => "urn:admetos:demo:profile:"+i);
  const points = subjects.map(subject => address("org_example1",subject));
  const keys = points.map(p => storeKey("record",p.orgId,p.subject,"lifetime-1"));
  const value = (i,version) => JSON.stringify({schemaVersion:1,version,value:{ i }});
  product.transaction(tx => keys.forEach((k,i) => tx.put(k,value(i,1))));
  const firstRight = 2**23;
  const leftRecords = points.filter(p => p.home<firstRight).length;
  const cut = range ? { at:{home:firstRight},leftRecords,rightRecords:total-leftRecords } : undefined;
  const sides = ["left","right"];
  function attempt(n) {
    const files = new Map();
    function reserve(side) {
      const file = database([total,n,side].join("-"));
      const slot = guide.reserve(file);
      assert.equal(guide.reserve(file),slot);
      files.set(slot,file);
      return slot;
    }
    const plan = guide.prepare(root,reserve("left"),reserve("right"),"move-"+n,cut);
    function pin(session) {
      const routes = new Map([...files].map(([slot,db]) => [slot,guide.destination(db,slot,session)]));
      return async (slot,request) => structuredClone(routes.get(slot)(structuredClone(request)));
    }
    return {files,plan,pin};
  }
  const before = attempt(1);
  const old = guide.pause(source,before.plan);
  guide.cancel(source,old);
  assert.equal(guide.inspect(source,root).state,"active");
  const { plan,files,pin } = attempt(2);
  let turns = 0;
  async function both(session) {
    const send = pin(session);
    for (const side of sides) {
      let report;
      do {
        assert(++turns<=12);
        report = await guide.copySome(source,session,side,send);
      } while (!report.complete);
      assert.equal(report.scanned,total);
    }
    return send;
  }
  await both(plan);
  product.transaction(tx => tx.put(keys[0],value(0,2)));
  const stop = guide.pause(source,plan);
  assert.throws(() => guide.cancel(source,old));
  assert.equal(guide.inspect(source,root).state,"stopped");
  const send = await both(stop);
  const decision = await guide.retire(source,stop,send);
  assert.equal(decision.splitVersion,range?2:1);
  assert.throws(() => product.transaction(() => {}));
  const read = async expected => guide.inspect(source, expected);
  const down = async () => { throw Error("source offline"); };
  for (const side of sides) {
    const slot = plan[side], db = files.get(slot);
    await assert.rejects(guide.accept(db,slot,stop,down),/source offline/);
    assert.throws(() => openWriter(db,decision[side]).transaction(() => {}));
    const binding = await guide.accept(db,slot,stop,read);
    assert.deepEqual(binding,decision[side]);
  }
  files.set(root.ownerId,source);
  const history = recoverWriters(root,{maxFiles:3, read: b => writerChange(files.get(b.ownerId),b)});
  for (const leaf of history.leaves) {
    const db = files.get(leaf.ownerId);
    const stored = new Set(db.prepare("SELECT k FROM admetos_sdk_v1 WHERE k<>?")
      .all(storeKey("physical-owner")).map(row => row.k));
    assert.equal(stored.size, leaf.ownerId===plan.left ? leftRecords : total-leftRecords);
    openWriter(db,leaf).transaction(tx => {
      for (const [i,key] of keys.entries()) {
        const local = history.locate(points[i]).ownerId===leaf.ownerId;
        assert.equal(stored.has(key),local);
        if (local) assert.equal(tx.get(key),value(i,i===0?2:1));
        else assert.throws(() => tx.get(key),/another physical owner/);
      }
    });
  }
  assert.equal(turns, range?8:4);
  console.log("Guide split",decision.splitVersion,"verified",total,"records in",turns,"copy calls");
}

try {
  const guide = await compile();
  await check(guide,5,false);
  await check(guide,4100,true);
} finally {
  for (const db of handles) db.close();
  rmSync(workspace,{recursive:true,force:true});
}
