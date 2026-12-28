// Unmodified MCP clients. Launch only a built, trusted offline project.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client as Client1 } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport as Pipe1 } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Client as Client2 } from "@modelcontextprotocol/client";
import { StdioClientTransport as Pipe2 } from "@modelcontextprotocol/client/stdio";

const root = resolve(process.argv[2]);
const modern = process.argv.includes("--modern");
const revision = "2026-07-28";
const server = "io.modelcontextprotocol/serverInfo";
const { id: app } = JSON.parse(readFileSync(join(root, "dist/admetos-app.json"), "utf8"));
const subject = "urn:admetos:" + app + ":note:welcome";
const location = { urn: subject };
const key = { ...location, requestId: "local-1" };
const edit = { ...key, version: 0, value: { text: "Αθήνα · 東京 · 📝\nsecond line" } };
const principal = { kind: "agent", id: "agt_test0001" };
const orgId = "org_test0001";
// Independent for this string and small integer fixture.
const sorted = value => value && typeof value === "object" ?
  Object.fromEntries(Object.keys(value).sort().map(k => [k, sorted(value[k])])) : value;
const hash = value => "sha256:" + createHash("sha256").update(JSON.stringify(sorted(value))).digest("hex");
const fields = { orgId, subject, tool: "save", principal, argumentsHash: hash(edit), version: 1 };
const requestHash = hash({ protocol: "admetos.record.request.v1", ...fields, idempotencyKey: key.requestId, ifMatch: null });

function verify(result, failure) {
  const { content, structuredContent, isError } = result;
  assert.equal(content.length, 1);
  assert.equal(content[0].type, "text");
  if (failure) {
    assert.equal(isError, true);
    assert.equal(content[0].text, failure);
    assert.equal(structuredContent, undefined);
    assert.deepEqual(result._meta["com.admetos/tool-error"], { error: { code: failure } });
  } else {
    assert(!isError);
    assert.deepEqual(JSON.parse(content[0].text), structuredContent);
  }
  return structuredContent;
}

async function exercise(version, Client, Transport, mode) {
  const sessions = [];
  for (const stage of ["default", "edit", "restart"]) {
    const writable = stage === "edit";
    const transport = new Transport({
      command: process.execPath,
      args: [join(root, "dev.mjs"), "--stdio", ...(modern ? ["--modern"] : []), ...(writable ? ["--edit"] : [])],
    });
    const client = new Client({ name: "local-test", version: "1" },
      mode === "auto" ? { versionNegotiation: { mode } } : mode === revision ? { versionNegotiation: { mode: { pin: mode } } } : {});
    try {
      await client.connect(transport, { timeout: 15000 });
      assert.equal(client.getServerVersion().name, app);
      assert.equal(client.getServerVersion().version, JSON.parse(readFileSync(join(root, "node_modules/@admetos/sdk/package.json"), "utf8")).version);
      assert(client.getInstructions().includes(subject));
      // The 1.x Client does not expose this value.
      const protocol = client.getNegotiatedProtocolVersion?.() ?? null;
      const perRequest = modern && (mode === "auto" || mode === revision);
      if (Client === Client2) assert.equal(protocol, perRequest ? revision : "2025-11-25");
      const page = await client.listTools();
      if (perRequest) {
        // 2.3.1 validates and removes resultType in its public return value.
        // sdk-mcp-wire.mjs checks the actual bytes, including the required tag.
        assert.equal(page.resultType, undefined);
        assert.equal(page.ttlMs, 0);
        assert.equal(page.cacheScope, "private");
        assert.equal(page._meta[server].name, app);
      }
      assert.equal(page.nextCursor, undefined);
      for (const tool of page.tools) {
        assert.equal(tool._meta["com.admetos/tool-error"], 1);
        assert.equal(tool.outputSchema.type, "object");
        assert.equal(tool.annotations.readOnlyHint, tool.name !== "save");
      }
      const tools = page.tools.map(tool => tool.name).sort();
      assert.deepEqual(tools, writable ? ["get", "receipt", "save"] : ["get", "receipt"]);
      let calls = 0;
      const call = async (name, args, failure) => {
        calls++;
        const response = await client.callTool({ name, arguments: args });
        if (perRequest) {
          assert.equal(response.resultType, undefined);
          assert.equal(response._meta[server].name, app);
        }
        return verify(response, failure);
      };
      assert.deepEqual(await call("get", location), { version: 0, value: null });
      assert.deepEqual(await call("receipt", key), { receipt: null });
      if (writable) {
        const receipt = await call("save", edit);
        for (const [k, v] of Object.entries({ ...fields, receiptVersion: 1, requestHash })) assert.deepEqual(receipt[k], v);
        assert.deepEqual(await call("save", edit), receipt);
        await call("save", { ...edit, value: { text: "new" } }, "conflict");
        await call("save", { ...edit, requestId: "local-2" }, "precondition_failed");
        assert.deepEqual(await call("receipt", key), { receipt });
        assert.deepEqual(await call("get", location), { version: 1, value: edit.value });
      }
      sessions.push({ stage, protocol, tools, calls });
    } finally { await client.close(); }
  }
  return { version, mode, sessions };
}

const library = pkg => JSON.parse(readFileSync(new URL("../node_modules/@modelcontextprotocol/" + pkg + "/package.json", import.meta.url))).version;
assert.equal(library("sdk"), "1.32.2");
assert.equal(library("client"), "2.3.1");
const results = [
  await exercise(library("sdk"), Client1, Pipe1, "default"),
  await exercise(library("client"), Client2, Pipe2, "default"),
  await exercise(library("client"), Client2, Pipe2, "auto"),
];
if (modern) results.push(await exercise(library("client"), Client2, Pipe2, revision));
const report = { experiment: modern ? 2 : 1, app, language: "typescript", results, fields, requestHash };
if (process.argv.includes("--check")) {
  const path = "stdio-typescript" + (modern ? "-modern" : "") + ".json";
  const expected = fileURLToPath(new URL("../../docs/sdk/v1/evidence/" + path, import.meta.url));
  assert.deepEqual(report, JSON.parse(readFileSync(expected, "utf8")));
  console.log("Verified two TypeScript MCP clients, %d sessions and %d tool calls.", results.length * 3, results.length * 12);
} else console.log(JSON.stringify(report, null, 2));
