// Replay one outcome at a time on real validators. No service or credentials.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Client as Client1 } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport as Pair1 } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client as Client2, InMemoryTransport as Pair2 } from "@modelcontextprotocol/client";

const success = { type: "object", properties: { version: { type: "integer", minimum: 1 } },
  required: ["version"], additionalProperties: false };
const refusal = { type: "object", properties: { error: { type: "object", properties: {
  code: { const: "conflict" } }, required: ["code"] } }, required: ["error"] };
const status = { type: "object", properties: { status: { enum: ["pending_approval", "indeterminate"] } }, required: ["status"] };
const union = { type: "object", anyOf: [success, refusal, status] };
const options = { initial: success, omit: undefined, union, metadata: success };
const key = "com.admetos/tool-error";
const samples = [
  ["success", { version: 1 }],
  ["invalid", { version: 0 }],
  ["conflict", { error: { code: "conflict" } }, true],
  ["approval", { status: "pending_approval" }, true, "com.admetos/pending"],
  ["uncertain", { status: "indeterminate" }, true, "com.admetos/indeterminate"],
  ["falseSuccess", { error: { code: "conflict" } }],
  ["falseApproval", { status: "pending_approval" }],
];

async function trial(Client, Pair, mode) {
  const [clientEnd, serverEnd] = Pair.createLinkedPair();
  const client = new Client({ name: "reader", version: "1" });
  const tool = { name: "example", inputSchema: { type: "object" },
    ...(options[mode] ? { outputSchema: options[mode] } : {}) };
  let result;
  serverEnd.onmessage = message => {
    if (message.id === undefined) return;
    const body = message.method === "initialize" ? {
      protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "test", version: "1" },
    } : message.method === "tools/list" ? { tools: [tool] } : result;
    return serverEnd.send({ jsonrpc: "2.0", id: message.id, result: body });
  };
  try {
    await serverEnd.start();
    await client.connect(clientEnd);
    await client.listTools();
    const outcomes = {};
    let totalBytes = 0;
    for (const [name, payload, isError = false, marker] of samples) {
      const meta = marker ? { [marker]: true } : {};
      const inMeta = mode === "metadata" && isError;
      if (inMeta) meta[key] = payload;
      result = { isError, content: [{ type: "text", text: isError ? name : JSON.stringify(payload) }],
        ...(Object.keys(meta).length ? { _meta: meta } : {}), ...(!inMeta ? { structuredContent: payload } : {}) };
      totalBytes += Buffer.byteLength(JSON.stringify(result));
      try {
        const response = await client.callTool({ name: tool.name, arguments: {} });
        assert.equal(response.isError, isError);
        if (marker) assert.equal(response._meta[marker], true);
        assert.deepEqual(inMeta ? response._meta[key] : response.structuredContent, payload);
        outcomes[name] = isError ? "tool_error" : "accepted";
      } catch (error) {
        if (error.code !== -32602 || !/schema/i.test(error.message)) throw error;
        outcomes[name] = "schema_error";
      }
    }
    return { toolBytes: Buffer.byteLength(JSON.stringify(tool)), totalBytes, outcomes };
  } finally { await client.close(); await serverEnd.close(); }
}
const clients = {};
for (const [version, Client, Pair] of [["1.32.2", Client1, Pair1], ["2.3.1", Client2, Pair2]]) {
  const rows = clients[version] = {};
  for (const mode of Object.keys(options)) rows[mode] = await trial(Client, Pair, mode);
  const good = name => rows[name].outcomes;
  assert.deepEqual(good("metadata"), {
    success: "accepted", invalid: "schema_error", conflict: "tool_error", approval: "tool_error",
    uncertain: "tool_error", falseSuccess: "schema_error", falseApproval: "schema_error",
  });
  assert.equal(good("omit").invalid, "accepted");
  assert.equal(good("union").falseSuccess, "accepted");
}
assert.equal(clients["1.32.2"].initial.outcomes.conflict, "schema_error");
const output = { experiment: 1, clients };
if (process.argv[2] === "--check") {
  const expected = new URL("../../docs/sdk/v1/evidence/result-matrix.json", import.meta.url);
  assert.deepEqual(output, JSON.parse(readFileSync(expected, "utf8")));
  console.log("Verified two tool validators, four declarations and 56 outcomes.");
} else console.log(JSON.stringify(output, null, 2));
