// Run against a fresh consumer containing the packed contracts and SDK. No application code.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { build, version } from "esbuild";

assert(process.argv[2], "Pass the path to an installed consumer");
const resolveDir = resolve(process.argv[2]);
assert(existsSync(join(resolveDir, "node_modules/@admetos/sdk/dist/geometry.js")));
const results = [];
for (const [name, code, ceiling, portable] of [
  ["counter", 'export {TokenBuckets,memoryLimiter} from "@admetos/sdk/ratelimit";', 8 * 1024, true],
  ["home", 'export {homeOf} from "@admetos/sdk/geometry";', 4 * 1024, true],
  ["routing", 'export * from "@admetos/sdk/geometry"; export * from "@admetos/sdk/capacity";', 16 * 1024, true],
  ["demand", 'export {reviewGateDemand,planGateBatch} from "@admetos/sdk/fleet";', 16 * 1024, true],
  ["pair", 'export {planGatePair,verifyGateConflict} from "@admetos/sdk/fleet";', 16 * 1024, true],
  ["metrics", 'export * from "@admetos/sdk/metrics";', 16 * 1024, true],
  ["rangeDirectory", 'export {rangeDirectory} from "@admetos/sdk/ranges";', 8 * 1024, true],
  ["ranges", 'export * from "@admetos/sdk/ranges";', 16 * 1024, true],
  ["history", 'export {reviewLayoutHistory} from "@admetos/sdk/layouts";', 16 * 1024, true],
  ["lab", 'export * from "@admetos/sdk/geometry"; export * from "@admetos/sdk/capacity"; export {reviewLayoutHistory} from "@admetos/sdk/layouts";', 16 * 1024, true],
  ["gateway", 'export {connectGateway} from "@admetos/sdk/gateway";', 192 * 1024, false],
  ["wire", 'export * from "@admetos/contracts/mcp-wire";', 4 * 1024, true],
  ["mcp", 'export {mcp20260728} from "@admetos/sdk/mcp";', 8 * 1024, true],
  ["gatewayWithMcp", 'export {connectGateway} from "@admetos/sdk/gateway"; export {mcp20260728} from "@admetos/sdk/mcp";', 192 * 1024, false],
  ["discovery", 'export {connectGateway} from "@admetos/sdk/gateway"; export * from "@admetos/sdk/discovery";', 192 * 1024, false],
  ["app", 'export {defineApp,serveApp,routeApp} from "@admetos/sdk/app";', 320 * 1024, false],
  ["meter", 'export * from "@admetos/sdk/meter";', 192 * 1024, false],
  ["attachments", 'export * from "@admetos/sdk/attachments";', 192 * 1024, false],
  ["appWithReads", 'export {defineApp,serveApp,routeApp} from "@admetos/sdk/app";export {groupReads} from "@admetos/sdk/reads";', 320 * 1024, false],
  ["subscriptions", 'export {webhookRegistry,webhookLookup} from "@admetos/sdk/subscriptions";', 256 * 1024, false],
  ["writerTransfer", 'export * from "@admetos/contracts/writer-transfer";', 256 * 1024, false],
  ["agent", 'export {openAgentTurn} from "@admetos/sdk/agent";', 256 * 1024, false],
  ["model", 'export {openModelTurn} from "@admetos/sdk/agent";', 256 * 1024, false],
]) {
  const bundle = await build({
    stdin: { contents: code, resolveDir }, platform: "browser", format: "esm", target: "es2022",
    bundle: true, minify: true, write: false, metafile: true,
  });
  const bytes = bundle.outputFiles[0].contents;
  const output = Object.values(bundle.metafile.outputs)[0];
  assert.equal(output.imports.length, 0, name + " must bundle without external imports");
  const sources = Object.keys(output.inputs).map((file) => file.replaceAll("\\", "/"));
  const extra = sources.filter((file) => file !== "<stdin>" && !file.includes("/@admetos/"));
  const result = { name, minifiedBytes: bytes.length, gzipBytes: gzipSync(bytes, { level: 9 }).length,
    sources: sources.length, nonAdmetosSources: extra.length, ceiling };
  console.error(name, result.minifiedBytes, "minified bytes,", result.gzipBytes, "bytes gzip");
  assert(result.minifiedBytes <= ceiling, name + " exceeds its minified byte budget");
  if (portable) assert.deepEqual(extra, [], "Portable imports must work without loading schema, auth or other third-party runtimes");
  results.push(result);
}
console.log(JSON.stringify({ experiment: 1, target: "es2022", platform: "browser", esbuild: version, results }, null, 2));
