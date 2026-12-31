// Compare two generated, installed projects with the same compiler and Admetos dependencies.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { build, version } from "esbuild";

async function inspect(path, template) {
  const root = resolve(path);
  const read = file => readFileSync(join(root, file), "utf8");
  const pkg = JSON.parse(read("package.json"));
  const manifest = JSON.parse(read("dist/admetos-app.json"));
  const source = readdirSync(join(root, "src")).filter(file => file.endsWith(".ts")).map(file => "src/" + file);
  const files = [...source, "tsconfig.json", "README.md", ...readdirSync(root).filter(file => file.endsWith(".mjs"))];
  const entry = ["src/contract.ts", "src/server.ts"];
  const lines = names => names.reduce((n, file) => n + (read(file).match(/\n/g) ?? []).length, 0);
  const results = {};
  for (const name of ["contract", "server", "client", ...(template === "read" ? ["grouped"] : [])]) {
    const client = template === "notes" ? "client" : "contract";
    const contents = name === "grouped"
      ? 'export * from "./dist/server.js";export {groupReads} from "@admetos/sdk/reads";'
      : name === "client"
      ? 'export * from "./dist/' + client + '.js";export {connectGateway} from "@admetos/sdk/gateway";'
      : 'export * from "./dist/' + name + '.js";';
    const product = await build({
      stdin: { contents, resolveDir: root }, format: "esm", target: "es2022", platform: "browser",
      bundle: true, write: false, minify: true, metafile: true,
    });
    const [output] = Object.values(product.metafile.outputs);
    assert.equal(output.imports.length, 0);
    const excluded = ["smoke.js", "local.js", "local-web.js", "mailbox.js"];
    if (name !== "server" && name !== "grouped") excluded.push("server.js");
    const inputs = new Set(Object.keys(output.inputs).map(file => resolve(file)));
    for (const file of excluded) assert(!inputs.has(join(root, "dist", file)), file);
    assert.equal([...inputs].some(file => file.replaceAll("\\", "/").endsWith("/@admetos/sdk/dist/reads.js")), name === "grouped");
    for (const input of inputs) assert(!input.replaceAll("\\", "/").includes("/@admetos/conformance/"), input);
    const bytes = product.outputFiles[0].contents;
    assert(bytes.length <= 384 * 1024);
    results[name] = { minified: bytes.length, gzip: gzipSync(bytes, { level: 9 }).length };
  }
  return { template, files: files.length, lines: lines(files), entryLines: lines(entry), sources: source.length,
    runtime: Object.keys(pkg.dependencies).sort(), dev: Object.keys(pkg.devDependencies).sort(),
    scopes: manifest.auth.scopes, agentScopes: manifest.auth.agents.scopes,
    tools: manifest.mcp.tools.map(tool => [tool.name, tool.effect]),
    publishes: manifest.events.publishes.length, subscribes: manifest.events.subscribes.length,
    results };
}

const notes = await inspect(process.argv[2], "notes");
const read = await inspect(process.argv[3], "read");
assert.equal(read.files, 6);
assert(read.lines < notes.lines && read.sources < notes.sources);
assert.deepEqual(read.runtime, notes.runtime);
assert.deepEqual(read.dev, notes.dev);
assert.deepEqual(read.tools, [["status", "read"]]);
assert.deepEqual(read.scopes, ["openid", "context:read", "events:subscribe"]);
assert.deepEqual(read.agentScopes, ["context:read"]);
assert.equal(read.publishes, 0);
assert.equal(read.subscribes, notes.subscribes);
console.log(JSON.stringify({ experiment: 1, esbuild: version, target: "es2022", notes, read }, null, 2));
