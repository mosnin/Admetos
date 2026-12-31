// Compare the packed library and CLI with explicitly supplied local sample catalogs.
// With no sample directory check only the installed Field Notes project.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(process.argv[2] ?? "field-notes");
const samples = process.argv[3];
const require = createRequire(join(root, "package.json"));
const local = require.resolve("@admetos/conformance/review");
assert(local.startsWith(root + sep));
const { reviewCatalog, readAppContract } = await import(pathToFileURL(local));
const cli = join(root, "node_modules/@admetos/conformance/dist/cli.js");
const json = file => JSON.parse(readFileSync(file,"utf8"));
async function compare(name, mode, manifestFile, listFile, candidate) {
  const manifest = json(manifestFile), listing = json(listFile);
  const proposal = candidate ? readAppContract(readFileSync(candidate, "utf8")) : undefined;
  const source = { manifest, listing, coverage: mode };
  const report = await reviewCatalog(source, proposal);
  const args = [cli, "--review-catalog", manifestFile, listFile];
  if (candidate) args.push(candidate);
  if (mode === "inventory") args.push("--inventory");
  const printed = execFileSync(process.execPath, [...args, "--json"], { encoding:"utf8", timeout:30_000 });
  assert.deepEqual(JSON.parse(printed), report);
  if (samples && name) assert.deepEqual(report, json(join(samples, name+".review.json")));
  return report;
}

const scratch = mkdtempSync(join(tmpdir(),"admetos-catalog-"));
try {
  const { notes } = await import(pathToFileURL(join(root, "dist/contract.js")));
  const manifest = join(root, "dist/admetos-app.json");
  const candidate = join(root, ".admetos/contract.v1.json");
  const list = join(scratch, "list.json");
  writeFileSync(list, JSON.stringify({ tools: notes.catalog }));
  const complete = await compare(null, "inventory", manifest, list, candidate);
  assert(complete.tools.length === 3 && complete.tools.every(t => t.needs.length===0 && t.candidate.input.schema==="same"));
  const { outputSchema, _meta, ...entry } = notes.catalog.find(t => t.name==="get");
  writeFileSync(list, JSON.stringify({ tools: [entry] }));
  const partial = await compare(null, "view", manifest, list, candidate);
  assert.equal(partial.tools.filter(t => t.observation==="unobserved").length, 2);
  const get = partial.tools.find(t => t.tool==="get");
  assert.deepEqual(get.needs, ["scopes","outputShape","errorProfile"]);
  assert.equal(get.candidate.output.upgrade,"unresolved");
  assert.equal(get.candidate.output.rollback,"unresolved");
} finally {
  rmSync(scratch, { recursive:true });
}

if (samples) {
  const trials = [];
  // Match the live-v6 exporter. The historical primary report also includes Candor.
  for (const name of ["drive","cards","messaging-person","messaging-read","messaging-both",
                      "research-none","research-read","research-all","jobdesk","fieldnotes"]) {
    const path = suffix => join(samples,name+"."+suffix+".json");
    const coverage = name.includes("-") ? "view" : "inventory";
    const generated = ["fieldnotes","jobdesk"].includes(name);
    const result = await compare(name,coverage,path("manifest"),path("listing"),generated ? path("candidate") : undefined);
    const needs = {};
    for (const row of result.tools) for (const key of row.needs) needs[key] = (needs[key] ?? 0) + 1;
    const observed = result.tools.filter(t => t.observation==="listed");
    const descriptors = json(path("listing")).tools;
    const missingOutput = descriptors.filter(t => t.outputSchema===undefined).length;
    assert.equal(observed.length,descriptors.length);
    assert.equal(new Set(observed.map(t => t.tool)).size,descriptors.length);
    assert(result.tools.every(t => t.declared && t.observation!=="unlisted"));
    if (generated) {
      assert.deepEqual(result.candidate.declarationChanges,[]);
      assert(observed.every(t => t.candidate.present && t.candidate.scopes==="same" &&
        t.candidate.description==="same" && t.candidate.annotations==="same" &&
        t.candidate.input.schema==="same" && t.candidate.output.schema==="same"));
    }
    trials.push({ name, sourceDigest: result.sourceDigest, coverage, declared:result.tools.length,
                  listed:observed.length, missingOutput, needs });
  }
  console.log(JSON.stringify({experiment:1,node:process.version,trials},null,2));
} else {
  console.log("Installed catalog inventory and single-tool view agree with the local CLI.");
}
