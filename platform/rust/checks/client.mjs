// Interoperability test only. Run inside field.sh. No service or network.
// The test connects the real installed gateway client to a private product
// stdio stream. It removes one exact federation prefix. It has no gateway
// policy authority and never forwards an HTTP credential into the child.
import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { connectGateway } from "@admetos/sdk/gateway";
import { mcp20260728 } from "@admetos/sdk/mcp";
import { memoryStore } from "@admetos/sdk/storage";
import { compareReceipt, expectCommit, recordEtag } from "@admetos/sdk/records";
import { notes } from "./dist/contract.js";
import { saveNote, recoverNote } from "./dist/client.js";

const orgId = "org_example1";
const urn = "urn:admetos:field-notes:note:test";
const baseUrl = "https://tools.example.invalid";
const counts = { connections: 0, incoming: 0, results: 0, toolCalls: 0, lost: 0, recovered: 0, replays: 0 };
const prefix = notes.manifest.id + "_";

async function trial({ modern, human, writable }) {
  const principal = human ? { kind: "person", id: "usr_0000000001" } : { kind: "agent", id: "agt_example1" };
  const caller = { orgId, principal, store: memoryStore() };
  const options = ["--stdio"];
  if (modern) options.push("--modern");
  if (human) options.push("--person");
  if (writable) options.push("--edit");
  const child = spawn("/field-notes-host", options, { stdio: ["pipe", "pipe", "pipe"], timeout: 75_000 });
  const done = once(child, "close");
  let errors = 0;
  child.stderr.on("data", b => { errors += b.length; });
  const read = createInterface({ input: child.stdout, terminal: false });
  const lines = read[Symbol.asyncIterator]();
  let drop = false;
  let writes = 0;
  let fault;
  const direct = async (raw, options) => {
    try {
      assert.equal(raw, baseUrl + "/demo/all");
      assert.equal(options.method, "POST");
      assert.equal(options.redirect, "manual");
      assert.equal(options.cache, "no-store");
      const frame = JSON.parse(options.body);
      if (modern) assert.equal(mcp20260728.inspect(frame, new Headers(options.headers)).kind, "accept");
      const { method, params } = frame;
      if (method === "tools/call") {
        counts.toolCalls++;
        assert.ok(params.name.startsWith(prefix));
        params.name = params.name.slice(prefix.length);
        assert.ok(Object.hasOwn(notes.tools, params.name));
        if (params.name === "save") writes++;
      }
      child.stdin.write(JSON.stringify(frame) + "\n");
      counts.incoming++;
      if (method === "notifications/initialized") {
        assert.equal(frame.id, undefined);
        return new Response(null, { status: 202 });
      }
      const result = await lines.next();
      assert.ok(!result.done && result.value.length < 512 * 1024);
      const answer = JSON.parse(result.value);
      assert.equal(answer.id, frame.id);
      assert.equal(answer.jsonrpc, "2.0");
      const body = answer.result;
      if (body) {
        counts.results++;
        if (modern) assert.equal(body._meta["io.modelcontextprotocol/serverInfo"].name, notes.manifest.id);
        if (method === "tools/list") {
          assert.deepEqual(body.tools, notes.catalog.filter(t => writable || t.name !== "save"));
          for (const tool of body.tools) tool.name = prefix + tool.name;
        }
        if (method === "tools/call") {
          if (body.isError) {
            assert.equal(body.structuredContent, undefined);
            assert.equal(typeof body._meta["com.admetos/tool-error"].error.code, "string");
          } else {
            assert.deepEqual(JSON.parse(body.content[0].text), body.structuredContent);
            notes.tools[params.name].output.parse(body.structuredContent);
          }
        }
      }
      if (drop && method === "tools/call" && params.name === "save") {
        assert.ok(body && !body.isError && body.structuredContent?.version === 1);
        drop = false;
        counts.lost++;
        // The server committed. Make only the reply unavailable to the SDK.
        return new Response(null, { status: 503 });
      }
      return Response.json(answer);
    } catch (error) {
      fault ??= error;
      throw error;
    }
  };
  try {
    const client = await connectGateway({
      baseUrl, slug: "demo", mode: "all", fetch: direct, token: "local-test-placeholder",
      timeoutMs: 40_000, ...(modern && { mcp: mcp20260728 })
    });
    assert.equal(client.protocolVersion, modern ? "2026-07-28" : "2025-11-25");
    const { tools } = await client.list();
    assert.deepEqual(tools.map(t => t.name),
      (writable ? ["get", "receipt", "save"] : ["get", "receipt"]).map(k => prefix + k));
    const initial = await client.call(notes, "get", { urn });
    assert.equal(initial.kind, "result");
    assert.deepEqual(initial.value, { version: 0, value: null });
    assert.equal(initial.etag, recordEtag(0));
    const text = "First 🌐";
    const id = "client-01";
    if (writable) {
      drop = true;
      const saved = await saveNote(client, caller, urn, text, id);
      assert.equal(saved.kind, "reconciliation");
      assert.equal(saved.saved.kind, "indeterminate");
      assert.equal(saved.check.kind, "result");
      assert.equal(saved.evidence.kind, "match");
      assert.equal(writes, 1);
      const again = await recoverNote(client, caller, urn, id);
      assert.equal(again.kind, "reconciliation");
      assert.equal(again.evidence.kind, "match");
      assert.deepEqual(again.evidence.receipt, saved.evidence.receipt);
      assert.equal(writes, 1);
      counts.recovered++;
      const actual = await client.call(notes, "get", { urn, prepare: true });
      assert.equal(actual.kind, "result");
      assert.equal(actual.etag, recordEtag(1));
      assert.equal(actual.value.value.text, text);
      const edit = { urn, value: { text: "Next" }, version: 1, requestId: actual.value.operationKey };
      const expected = await expectCommit(notes, "save", edit, {
        orgId, principal, expectedVersion: 1, idempotencyKey: edit.requestId
      });
      const revised = await client.call(notes, "save", edit);
      assert.equal(revised.kind, "result");
      assert.equal(compareReceipt(expected, revised.value).kind, "match");
      const replay = await client.call(notes, "save", edit);
      assert.equal(replay.kind, "result");
      assert.deepEqual(replay.value, revised.value);
      counts.replays++;
      const conflict = await client.call(notes, "save", { ...edit, value: { text: "Different" } });
      assert.equal(conflict.kind, "tool_error");
      assert.equal(conflict.code, "conflict");
      const stale = await client.call(notes, "save", { ...edit, requestId: "other" });
      assert.equal(stale.kind, "tool_error");
      assert.equal(stale.code, "precondition_failed");
    } else {
      const answer = await client.call(notes, "save", { urn, value: { text }, version: 0, requestId: id });
      assert.equal(answer.kind, "tool_error");
      assert.equal(answer.code, "invalid_argument");
    }
    const end = await client.call(notes, "get", { urn });
    assert.equal(end.kind, "result");
    assert.deepEqual(end.value, writable ? { version: 2, value: { text: "Next" } } : { version: 0, value: null });
    if (fault) throw fault;
    child.stdin.end();
    assert.deepEqual(await done, [0, null]);
    assert.equal(errors, 0);
    counts.connections++;
    console.log(JSON.stringify({ actor: principal.kind, writable, revision: client.protocolVersion, writes }));
  } catch (error) {
    throw fault || error;
  } finally {
    read.close();
    if (child.exitCode === null) child.kill("SIGKILL");
    await done;
  }
}

for (const modern of [false, true]) {
  for (const human of [false, true]) {
    for (const writable of [true, false]) await trial({ modern, human, writable });
  }
}
assert.equal(counts.connections, 8);
assert.equal(counts.lost, 4);
assert.equal(counts.recovered, 4);
assert.equal(counts.replays, 4);
console.log(JSON.stringify({ node: process.version, ...counts }));
