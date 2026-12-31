// Compile and run both server examples against the private kit's installed declarations.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(process.argv[2]);
const resolveLocal = createRequire(join(root,"package.json")).resolve;
function module(name) {
  const path = resolveLocal(name);
  assert(path.startsWith(root+sep));
  return path;
}
const imported = file => import(pathToFileURL(file));
const { mockIssuer, TEST_AGENT, TEST_ORG } = await imported(module("@admetos/conformance"));
const { appAudience } = await imported(module("@admetos/sdk/auth"));
const { serveApp } = await imported(module("@admetos/sdk/app"));
const { memoryStore } = await imported(module("@admetos/sdk/storage"));
const { IDEMPOTENCY_META } = await imported(module("@admetos/contracts"));
const temporary = mkdtempSync(join(tmpdir(),"group-read-guide-"));

try {
  const layout = ["../docs/sdk/v1/reads.md","../architecture/reads.md"].map(s => new URL(s,import.meta.url));
  const source = readFileSync(layout.find(u => existsSync(u)),"utf8");
  const modules = [...source.matchAll(/^\x60{3}ts\r?\n([\s\S]+?)^\x60{3}\r?$/gm)].map(m=>m[1]);
  assert.equal(modules.length,2);
  const files = join(temporary,"src");
  mkdirSync(files);
  symlinkSync(join(root,"node_modules"),join(temporary,"node_modules"),"dir");
  writeFileSync(join(temporary,"package.json"),'{"private":true,"type":"module"}');
  copyFileSync(join(root,"tsconfig.json"),join(temporary,"tsconfig.json"));
  for (const name of ["contract.ts","server.ts"]) copyFileSync(join(root,"src",name),join(files,name));
  modules.forEach((block,i)=>writeFileSync(join(files,i+".ts"),block));
  execFileSync(process.execPath,[module("typescript/bin/tsc"),"-p","."], { cwd: temporary, stdio: "inherit" });

  const output = file => imported(join(temporary,"dist",file+".js"));
  const { sharedStatus } = await output("0");
  const { statusHandler } = await output("1");
  const { jobs } = await output("contract");
  const { access } = await output("server");
  const issuer = await mockIssuer();
  const orgId = TEST_ORG.id, store = memoryStore();
  const id = jobs.manifest.id, urn = "urn:admetos:"+id+":job:guide";
  const { installationId } = store.transaction(tx => {
    const grant=access.install(tx,{orgId,accountsId:"ins_example1",scopes:jobs.manifest.auth.scopes,expectedRevision:0});
    assert(access.admitAgent(tx,orgId,TEST_AGENT.id));
    return grant;
  });
  const token = await issuer.agentToken({scope:"context:read",audience:appAudience(id)});
  const host = {
    store, issuer:issuer.issuer, jwks:issuer.jwks, erase() {}, lookup:()=>null,
    permit:(_tx,req)=>req.principal.kind==="agent" && req.principal.id===TEST_AGENT.id,
    read(_tx,key) {
      assert.deepEqual(key,{orgId,installationId,urn});
      return {...key,version:1,state:"running",log:"private"};
    },
  };
  const starter=sharedStatus(host);
  const group=statusHandler(host);
  const second=serveApp(jobs,{
    ...host, handlers:group.handlers,
    authorize:req=>store.transaction(tx=>host.permit(tx,req)?access.authorize(tx,req):null),
  });
  for (const service of [starter,second]) {
    const reply=await service.fetch(new Request(jobs.manifest.mcp.url,{
      method:"POST", headers:{"content-type":"application/json",authorization:"Bearer "+token},
      body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{
        name:"status",arguments:{urn},_meta:{[IDEMPOTENCY_META]:"agent-read-guide"},
      }}),
    }));
    const text=await reply.text();
    assert.equal(reply.status,200);
    assert(!text.includes("private") && !text.includes(installationId));
    assert.deepEqual(JSON.parse(text).result.structuredContent,{urn,version:1,state:"running"});
  }
  starter.reads.close();
  group.close();
  assert(starter.reads.stats().closed);
  console.log("Compiled and ran both server examples with an admitted agent.");
} finally {
  rmSync(temporary,{recursive:true,force:true});
}
