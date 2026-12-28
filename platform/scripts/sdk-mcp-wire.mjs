// Count the actual UTF-8 frames for a known, empty record in a built project.
// The input is prewritten, so these are byte counts, not latency measurements.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

assert(process.argv[2] && (process.argv.length === 3 || (process.argv.length === 5 && process.argv[3] === "--check")),
  "Supply an installed example and optionally --check FILE");
const root = resolve(process.argv[2]);
const app = JSON.parse(readFileSync(join(root, "dist/admetos-app.json"), "utf8")).id;
const urn = `urn:admetos:${app}:note:welcome`;
const legacy = "2025-11-25", modern = "2026-07-28";
const clientInfo = { name: "fixture", version: "1" };
const _meta = {
  "io.modelcontextprotocol/protocolVersion": modern, "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": clientInfo,
};
const server = { name: app, version: JSON.parse(readFileSync(join(root, "node_modules/@admetos/sdk/package.json"), "utf8")).version };
const samples = [1, 8, 64];

function trial(start, enabled, list) {
  const current = start === "discover" || start === "direct";
  const frames = [];
  function send(method, params, modern = current) {
    const id = method === "notifications/initialized" ? undefined : frames.length + 1;
    frames.push({ jsonrpc: "2.0", id, method, params: modern ? { ...params, _meta } : params });
  }
  if (start === "discover" || start === "fallback") send("server/discover", {}, true);
  if (!current) {
    send("initialize", { protocolVersion: legacy, capabilities: {}, clientInfo });
    send("notifications/initialized", undefined);
  }
  if (list) send("tools/list", {});
  const setup = frames.length;
  for (let i = 0; i < samples.at(-1); i++) send("tools/call", { name: "get", arguments: { urn } });
  const lines = frames.map(f => JSON.stringify(f) + "\n");
  const child = spawnSync(process.execPath, [join(root, "dev.mjs"), "--stdio", ...(enabled ? ["--modern"] : [])], {
    input: lines.join(""), timeout: 15_000, maxBuffer: 2 * 1024 * 1024,
  });
  assert.equal(child.status, 0);
  const stdout = child.stdout.toString("utf8");
  assert.equal(Buffer.byteLength(stdout), child.stdout.length);
  const output = stdout.split("\n");
  assert.equal(output.pop(), "");
  const replies = frames.filter(f => f.id !== undefined);
  assert.equal(output.length, replies.length);
  for (const [i, line] of output.entries()) {
    const { method, id } = replies[i];
    const value = JSON.parse(line);
    assert.equal(value.jsonrpc, "2.0");
    assert.equal(value.id, id);
    if (method === "server/discover" && !enabled) {
      assert.equal(value.error.code, -32000);
      continue;
    }
    assert.equal(value.error, undefined);
    const result = value.result;
    if (current) {
      assert.equal(result.resultType, "complete");
      assert.deepEqual(result._meta["io.modelcontextprotocol/serverInfo"], server);
      if (method !== "tools/call") {
        assert.equal(result.ttlMs, 0);
        assert.equal(result.cacheScope, "private");
      }
    } else assert.equal(result.resultType, undefined);
    switch (method) {
      case "initialize":
        assert.deepEqual(result.serverInfo, server);
        assert.equal(result.protocolVersion, legacy);
        break;
      case "server/discover":
        assert.deepEqual(result.supportedVersions, [modern, legacy, "2025-06-18", "2025-03-26"]);
        break;
      case "tools/list": assert.deepEqual(result.tools.map(t => t.name).sort(), ["get", "receipt"]); break;
      case "tools/call": assert.deepEqual(result.structuredContent, { version: 0, value: null }); break;
      default: assert.fail("Unexpected reply");
    }
  }
  const results = samples.map(calls => {
    const sent = setup + calls, received = sent - Number(!current);
    const requestBytes = Buffer.byteLength(lines.slice(0, sent).join(""));
    const responseBytes = Buffer.byteLength(output.slice(0, received).join("\n") + "\n");
    return { calls, sent, received, requestBytes, responseBytes };
  });
  return { start, enabled, list, results };
}

const trials = [
  trial("initialize", false, true), trial("initialize", true, true),
  trial("fallback", false, true), trial("discover", true, true),
  trial("initialize", true, false), trial("direct", true, false),
];
assert.deepEqual(trials[0].results, trials[1].results);
const report = { experiment: 2, sdk: server.version, app, legacy, modern, trials };
if (process.argv[3] === "--check") {
  assert.deepEqual(report, JSON.parse(readFileSync(process.argv[4], "utf8")));
  console.log("Verified six MCP transcripts, 384 reads and all protocol and cache fields.");
} else console.log(JSON.stringify(report, null, 2));
