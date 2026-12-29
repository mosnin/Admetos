// This file is appended to the existing packed discovery integration test.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { notes } from "/consumer/dist/contract.js";

async function review(workspace, catalogApp, compare) {
  for (const modern of [false, true]) for (const changed of [false, true]) {
    const legacy = ["a.inspect", "bravo", "charlie"].map(name => ({
      name, description: "Inspect a record.", inputSchema: {type:"object", properties:{}},
      _meta: {"com.admetos/scopes":["context:read"]},
    }));
    const catalog = notes.catalog.map(t => changed && t.name === "save"
      ? {...t, description:"Different release"} : t);
    const w = await workspace([
      {...catalogApp("field-notes"), scopes:["context:read", "context:write"]},
      catalogApp("legacy"), catalogApp("offline"),
    ], id => id === "legacy" ? legacy : id === "field-notes" ? catalog : null, "core", modern);
    const argv = [...(modern ? ["--modern"] : []), ...(changed ? ["--changed"] : [])];
    const child = spawn("/discovery-check", argv, {stdio:["pipe", "pipe", "inherit"]});
    const closed = new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    const traces = new Set(), ops = [];
    let result;
    try {
      for await (const line of createInterface({input:child.stdout, crlfDelay:Infinity})) {
        const msg = JSON.parse(line);
        assert(!result);
        if (msg.done) { result = msg; continue; }
        const {path, headers, body} = msg;
        const frame = JSON.parse(body);
        assert.equal(path, "/acme");
        assert.equal(headers.authorization, undefined);
        assert.equal(headers["content-type"], "application/json");
        assert.match(headers.traceparent, /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
        assert(!traces.has(headers.traceparent));
        traces.add(headers.traceparent);
        const method = frame.method;
        assert.equal(headers["mcp-method"], modern ? method : undefined);
        if (method === "tools/call") {
          const {name} = frame.params;
          assert(["admetos_search", "admetos_describe"].includes(name));
          assert.equal(headers["mcp-name"], modern ? name : undefined);
          ops.push(name);
        } else {
          assert((modern ? ["server/discover"] : ["initialize", "notifications/initialized"]).includes(method));
          ops.push(method);
        }
        const response = await w.gateway.fetch(new Request("https://mcp.example.com" + path, {
          method:"POST", headers:{...headers, authorization:"Bearer workspace-fixture"}, body,
        }));
        const reply = {type:response.headers.get("content-type"), status:response.status, body:await response.text()};
        child.stdin.write(JSON.stringify(reply) + "\n");
      }
      assert.equal(await closed, 0, ops.join(" "));
      assert.deepEqual(ops, [
        ...(modern ? ["server/discover"] : ["initialize", "notifications/initialized"]),
        "admetos_search", "admetos_search", "admetos_describe", "admetos_search", "admetos_describe",
      ]);
      assert.equal(result.apps, 3);
      assert.equal(result.changed, changed);
      assert.equal(result.selected, 3);
      assert.equal(result.revision, modern ? "2026-07-28" : "2025-11-25");
      const counts = w.take();
      assert.equal(counts.calls, 0);
      assert.deepEqual(counts.contacted.sort(), ["field-notes","legacy","offline"]);
      const reference = compare(w.client, notes, ["save","get","receipt"]);
      if (changed) await assert.rejects(reference, e => e.code === "conflict");
      else await reference;
      assert.equal(w.take().calls, 0);
      console.log(JSON.stringify({node:process.version, ...result, requests:ops.length, productCalls:counts.calls, reference:true}));
    } finally {
      child.stdin.destroy();
      if (child.exitCode == null) child.kill();
    }
  }
}
