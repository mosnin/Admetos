// Record the production conformance consumer against independent, in-process
// transports. Only synthetic method names, validation bits and counts escape.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";

const [app, action, path] = process.argv.slice(2);
assert(app && (!action || action === "--check" && path), "Supply an installed application and optionally --check FILE");
const req = createRequire(resolve(app, "package.json"));
const { checkMcpClient, CLIENT_PROFILES } = await import(pathToFileURL(req.resolve("@admetos/conformance")));
const version = "2026-07-28", legacy = "2025-11-25";
const server = { name: "trial", version: "1" };
const tools = [{ name: "read", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }];
const capabilities = { tools: {} };
const trial = async (scenario) => {
  const methods = [];
  let reads = 0, mirrors = 0, complete = 0, modernReads = 0;
  const findings = await checkMcpClient({ ...CLIENT_PROFILES.modern, auth: "bearer" }, {
    url: "https://trial.invalid/mcp",
    token: async () => "in-process",
    async fetch(request) {
      assert.equal(request.headers.get("authorization"), "Bearer in-process");
      const { method, params, id } = await request.json();
      methods.push(method);
      const meta = params?._meta;
      const modern = request.headers.get("mcp-protocol-version") === version;
      const valid = request.headers.get("mcp-method") === method &&
        request.headers.get("mcp-name") === (params?.name ?? null) &&
        meta?.["io.modelcontextprotocol/protocolVersion"] === version &&
        Object.getPrototypeOf(meta["io.modelcontextprotocol/clientCapabilities"] ?? []) === Object.prototype;
      if (modern && valid) mirrors++;
      const reject = (code) => Response.json({ jsonrpc: "2.0", id, error: { code, message: "test" } }, { status: 400 });
      const result = (data) => {
        const wire = { ...data, resultType: "complete", _meta: { "io.modelcontextprotocol/serverInfo": server } };
        if (method !== "tools/call") Object.assign(wire, { ttlMs: 0, cacheScope: "private" });
        if (scenario === "noHints" && method === "tools/list") delete wire.ttlMs;
        if (scenario === "notComplete" && method === "server/discover") wire.resultType = "input_required";
        if (modern && wire.resultType === "complete") complete++;
        return Response.json({ jsonrpc: "2.0", id: modern && scenario === "wrongId" ? 5000 : id, result: modern ? wire : data });
      };
      if (modern && scenario === "handshake") return reject(-32600);
      if (modern && !valid) return reject(-32602);
      if (modern && method === "server/discover") {
        if (scenario.startsWith("code")) return reject(-Number(scenario.slice(4)));
        return result({ supportedVersions: scenario === "missingRevision" ? [legacy] : [version, legacy], capabilities });
      }
      if (method === "initialize") return result({ protocolVersion: legacy, capabilities, serverInfo: server });
      if (method === "notifications/initialized") return new Response(null, { status: 202 });
      if (method === "tools/list") return result({ tools });
      assert.equal(method, "tools/call");
      assert.equal(params.name, "read");
      reads++;
      if (modern) modernReads++;
      return result({ content: [{ type: "text", text: "ok" }] });
    },
  });
  return { scenario, methods, reads, modernReads, mirrors, complete, passed: findings.length === 0 };
};

const rows = [];
for (const s of ["handshake", "both", "code32020", "code32021", "code32022", "wrongId", "notComplete", "missingRevision", "noHints"]) {
  rows.push(await trial(s));
}
const report = { experiment: 1, rows };
if (!action) console.log(JSON.stringify(report, null, 2));
else {
  assert.deepEqual(report, JSON.parse(readFileSync(path, "utf8")));
  assert.deepEqual(rows.map(r => r.reads), [1,1,0,0,0,0,0,0,0]);
  assert.equal(rows[1].modernReads, 1);
  console.log("Verified discovery, fallback and seven controls with no test call on a failed exchange.");
}
