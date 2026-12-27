// Test the built terminal and pipe without a model, a network listener or a third-party client.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve, join } from "node:path";
import { readFileSync } from "node:fs";

assert(process.argv[2], "Supply a built local project");
const root = resolve(process.argv[2]);
const app = JSON.parse(readFileSync(join(root, "dist/admetos-app.json"), "utf8")).id;
const urn = "urn:admetos:" + app + ":note:welcome";
const change = { urn, version: 0, value: { text: "Héllo · 台北" }, requestId: "first" };
const run = (args, input) => {
  const child = spawnSync(process.execPath, [join(root, "dev.mjs"), ...args], {
    encoding: "utf8", input, timeout: 20000, maxBuffer: 2 * 1024 * 1024,
    env: { ADMETOS_CLIENT_SECRET: "unused-test-setting", ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {}) },
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, "local process failed");
  assert.doesNotMatch(child.stdout + child.stderr, /Bearer |eyJ[\w-]+\.eyJ|unused-test-setting|local\.admetos\.invalid/);
  return child.stdout;
};

const read = "get " + JSON.stringify({ urn });
const save = "save " + JSON.stringify(change);
const receipt = "receipt " + JSON.stringify({ urn, requestId: change.requestId });
const commands = (...lines) => lines.join("\n") + "\n";
const first = run([], commands("/schema save", "/schema get", save, read, "/quit"));
assert.match(first, /Read only/);
assert.match(first, /"outputSchema"/);
assert.match(first, /Try \/schema get/);
assert.match(first, /-32602/);
assert.match(first, /"version": 0/);
assert.doesNotMatch(first, /"receiptVersion"/);
const edited = run(["--edit"], commands("get not-json", save, receipt, read, "/quit", save));
assert.match(edited, /one JSON object/);
assert.match(edited, /Héllo · 台北/);
const ids = Array.from(edited.matchAll(/"id": "(rec_[A-Z0-9]+)"/g), m => m[1]);
assert.equal(ids.length, 2);
assert.equal(ids[0], ids[1]);
assert.match(run([], commands(receipt)), /"receipt": null/);

const header = { jsonrpc: "2.0" };
const init = { ...header, method: "initialize", id: 0, params: { protocolVersion: "2025-11-25", capabilities: {},
  clientInfo: { name: "local-check", version: "1" } } };
const ready = { ...header, method: "notifications/initialized" };
const call = { ...header, method: "tools/call", params: { name: "save", arguments: change } };
const notification = { ...call, params: { name: "save", arguments: { ...change, requestId: "ignored" } } };
const messages = [init, ready, notification, { ...call, id: "one" },
  { ...header, method: "tools/call", params: { name: "get", arguments: { urn } }, id: "two" }];
const raw = messages.map(m => JSON.stringify(m)).join("\r\n") + "\n" + JSON.stringify({ ...call, id: 9 });
const transcript = run(["--edit", "--stdio"], raw);
assert(transcript.endsWith("\n"));
const rows = transcript.slice(0, -1).split("\n").map(line => JSON.parse(line));
assert(rows.every(r => r.jsonrpc === "2.0"));
assert.deepEqual(rows.map(r => r.id), [0, "one", "two"]);
assert.equal(rows[1].result.structuredContent.principal.kind, "agent");
assert.deepEqual(rows[2].result.structuredContent, { version: 1, value: change.value });
console.log("Verified local read, edit, receipt, restart and stdio framing for " + app + ".");
