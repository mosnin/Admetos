// Build real generated entry points, then compare validation in fresh Node
// processes. The child processes run only the trusted installed starter.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { build, version } from "esbuild";

const root = resolve(process.argv[2]);
const results = [];
const samples = {
  alias: 'import {z} from "zod"; export const schema=z.string();',
  namespace: 'import * as z from "zod"; export const schema=z.string();',
  named: 'import {string} from "zod"; export const schema=string();',
  sdkAlias: 'import {z} from "@admetos/sdk/app"; export const schema=z.string();',
  contract: 'export * from "./dist/contract.js";',
  server: 'export * from "./dist/server.js";',
  client: 'export * from "./dist/client.js"; export {connectGateway} from "@admetos/sdk/gateway";',
  agent: 'export * from "./dist/agent.js";',
  web: 'export * from "./dist/web.js";',
};
async function bundle(name, contents) {
  const result = await build({
    stdin: { contents, resolveDir: root }, target: "es2022", platform: "browser", format: "esm",
    minify: true, metafile: true, write: false, bundle: true,
  });
  const bytes = result.outputFiles[0].contents;
  const output = Object.values(result.metafile.outputs)[0];
  assert.equal(output.imports.length, 0);
  // An application must not ship the offline issuer or test permissions.
  if (name === "web") assert(!Object.keys(output.inputs).some(path =>
    path.includes("/@admetos/conformance/") || /\/(?:local-web|smoke)\.js$/.test(path)));
  const locales = Object.entries(output.inputs)
    .filter(([k,v]) => /\/zod\/v4\/locales\/[^/]+\.js$/.test(k) && v.bytesInOutput)
    .map(([k]) => k.split("/").at(-1).slice(0, -3)).sort();
  results.push({ name, minified: bytes.length, gzip: gzipSync(bytes, { level: 9 }).length,
    localeFiles: locales.length, selected: locales.length < 8 ? locales : null });
  return bytes;
}
function run(input) {
  const child = spawnSync(process.execPath, ["--input-type=module"], {
    input, cwd: root, encoding: "utf8", timeout: 15_000, maxBuffer: 1024 * 1024,
  });
  if (child.status !== 0) throw new Error(child.stderr.slice(-500));
  return JSON.parse(child.stdout);
}

for (const [name, code] of Object.entries(samples)) await bundle(name, code);
const languages = ["en", "el", "fr", "ja"];
const probe = `
  import * as z from "zod";
  import {AppId, ObjectUrn, Scope, RecordReceipt, CatalogSelection, AppManifest} from "@admetos/contracts";
  import {notes, Note} from "./dist/contract.js";
  ${languages.map(lang => `import ${lang} from "zod/v4/locales/${lang}.js";`).join("\n")}
  const pairs = [
    [AppId, 42], [ObjectUrn, null], [Scope, false], [RecordReceipt, {}],
    [CatalogSelection, {catalogVersion:1,names:[null]}], [Note, {text:""}],
  ];
  function read() {
    return pairs.map(([schema,value])=>{
      const r=schema.safeParse(value);
      if(r.success||!(schema instanceof z.ZodType)) throw Error("schema changed");
      return r.error.issues.map(({code,message,path})=>({code,message,path}));
    });
  }
  const initial=read();
  const locales=[${languages.join(",")}].map(language=>{z.config(language());return read()});
  console.log(JSON.stringify({initial,locales,manifest:AppManifest.parse(notes.manifest),catalog:notes.catalog}));
`;
const identity = run('import {z} from "zod"; import {z as publicZ} from "@admetos/sdk/app"; console.log(JSON.stringify(z===publicZ));');
assert.equal(identity, true);
const native = run(probe);
assert.deepEqual(native.initial, native.locales[0]);
assert.equal(new Set(native.locales.map(cases => cases[0][0].message)).size, languages.length);
assert.deepEqual(run(await bundle("localized", probe)), native);
const digest = createHash("sha256").update(JSON.stringify(native)).digest("hex");
if (process.argv.includes("--check")) {
  for (const row of results.filter(r => ["server", "client", "contract", "agent", "web"].includes(r.name))) {
    assert.deepEqual(row.selected, ["en"]);
    assert(row.minified < 384 * 1024);
  }
  assert.deepEqual(results.at(-1).selected, [...languages].sort());
}
console.log(JSON.stringify({ experiment: 1, esbuild: version, languages, identity, digest, results }, null, 2));
