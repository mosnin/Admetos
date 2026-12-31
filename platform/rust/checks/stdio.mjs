// Direct stdio interoperability. The actual clients own framing,
// negotiation and schema checks. No SDK shim or gateway is involved.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Client as V1 } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport as Pipe1 } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Client as V2 } from "@modelcontextprotocol/client";
import { StdioClientTransport as Pipe2 } from "@modelcontextprotocol/client/stdio";

const version = (pkg) => JSON.parse(readFileSync(new URL(
  "../node_modules/@modelcontextprotocol/" + pkg + "/package.json",import.meta.url))).version;
assert.equal(version("client"),"2.3.1");
assert.equal(version("sdk"),"1.32.2");
const modern = "2026-07-28";
const server = "io.modelcontextprotocol/serverInfo";
const urn = "urn:admetos:field-notes:note:sample";
const inspect = { urn, requestId: "sample-1" };
const edit = { ...inspect, version:0, value:{text:"Native · 東京 · 📝\nsecond line"} };
const order = v => Array.isArray(v) ? v.map(order) : v && typeof v === "object" ?
  Object.fromEntries(Object.keys(v).sort().map(k => [k,order(v[k])])) : v;
const digest = v => "sha256:" + createHash("sha256").update(JSON.stringify(order(v))).digest("hex");
const expected = {orgId:"org_example1",version:1,subject:urn,tool:"save",
  principal:{kind:"agent",id:"agt_example1"},argumentsHash:digest(edit)};
const requestHash = digest({protocol:"admetos.record.request.v1",...expected,idempotencyKey:inspect.requestId,ifMatch:null});
const rows = [];
async function run(Client, Pipe, mode, useModern) {
  for (const stage of ["read","write","restart"]) {
    const writable = stage==="write";
    const args = ["--stdio",...(useModern ? ["--modern"] : []),...(writable ? ["--edit"] : [])];
    const transport = new Pipe({command:"/field-notes-host",args});
    const options = mode==="default" ? {} : {versionNegotiation:{mode:mode==="auto" ? mode : { pin:mode }}};
    const client = new Client({name:"test-native-sdk",version:"1"},options);
    let calls = 0;
    try {
      await client.connect(transport,{timeout:45_000});
      assert.equal(client.getServerVersion().name,"field-notes");
      assert.equal(client.getServerVersion().version,"0.1.0-preview.2");
      const protocol = client.getNegotiatedProtocolVersion?.() ?? null;
      if (Client === V2) assert.equal(protocol,useModern ? modern : "2025-11-25");
      const list = await client.listTools();
      if (useModern) {
        assert.equal(list._meta[server].name,"field-notes");
        assert.equal(list.ttlMs,0);
        assert.equal(list.cacheScope,"private");
      }
      const visible = list.tools.map(t=>t.name);
      assert.deepEqual(visible,writable ? ["get","receipt","save"] : ["get","receipt"]);
      const invoke = async (name,fields,error) => {
        calls++;
        const result = await client.callTool({name,arguments:fields});
        if (useModern) assert.equal(result._meta[server].name,"field-notes");
        if (error) {
          assert.equal(result.isError,true);
          assert.equal(result.structuredContent,undefined);
          assert.deepEqual(result._meta["com.admetos/tool-error"],{error:{code:error}});
          return;
        }
        assert(!result.isError);
        assert.deepEqual(JSON.parse(result.content[0].text),result.structuredContent);
        return result.structuredContent;
      };
      assert.deepEqual(await invoke("get",{urn}),{version:0,value:null});
      assert.deepEqual(await invoke("receipt",inspect),{receipt:null});
      if (writable) {
        const receipt = await invoke("save",edit);
        for (const [k,v] of Object.entries({...expected,receiptVersion:1,requestHash})) assert.deepEqual(receipt[k],v);
        assert.deepEqual(await invoke("save",edit),receipt);
        await invoke("save",{...edit,value:{text:"different"}},"conflict");
        await invoke("save",{...edit,requestId:"sample-2"},"precondition_failed");
        assert.deepEqual(await invoke("receipt",inspect),{receipt});
        assert.deepEqual(await invoke("get",{urn}),{version:1,value:edit.value});
      }
      rows.push({version:version(Client===V1 ? "sdk":"client"),mode,protocol,stage,calls});
    } finally {
      await client.close();
    }
  }
}

await run(V1,Pipe1,"default",false);
await run(V2,Pipe2,"default",false);
await run(V2,Pipe2,"auto",true);
await run(V2,Pipe2,modern,true);
assert.equal(rows.length,12);
assert.equal(rows.reduce((n,r)=>n+r.calls,0),48);
console.log(JSON.stringify({node:process.version,sessions:rows.length,calls:48,requestHash,rows}));
