import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { confirmMaterials, workerMaterials } from "../../../e2e/workerd/components.mjs";

function fixture(t, apps = ["notes", "tasks"]) {
  const dir = mkdtempSync(join(tmpdir(), "mcp-components-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const platform = join(dir, "platform");
  const bundles = join(dir, "local-only");
  const put = (folder, file, data) => {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, file), typeof data === "string" ? data : JSON.stringify(data));
  };
  put(platform, "pnpm-lock.yaml", "example lockfile\n");
  const library = "node_modules/.pnpm/demo/node_modules/@sample/library";
  const pkg = { name: "@sample/library", version: "2.0.0", license: "MIT" };
  put(join(platform, library), "package.json", pkg);
  put(join(platform, library, "dist"), "package.json", { type: "module" });
  for (const f of ["first.js", "second.js"]) put(join(platform, library, "dist"), f, "export default 1");
  const meta = {};
  for (const app of apps) {
    put(join(platform, "apps", app), "package.json", { name: "@admetos/" + app, version: "0.1.0" });
    put(join(platform, "apps", app, "src"), "index.ts", "export default 2");
    put(join(bundles, app), "index.js", "x".repeat(100));
    put(join(bundles, app), "index.js.map", "no-map-in-report");
    const inputs = {
      "src/index.ts": { bytesInOutput: 47 },
      ["../../" + library + "/dist/first.js"]: { bytesInOutput: 20 },
      ["../../" + library + "/dist/second.js"]: { bytesInOutput: 22 },
      "unused-module-from-build.ts": { bytesInOutput: 0 },
    };
    meta[app] = { entryPoint: "src/index.ts", inputs, imports: [{ path: "node:crypto", external: true }], bytes: 100 };
  }
  const measure = targetId => {
    for (const app of apps) put(bundles, app + ".json", {
      outputs: { [join(bundles, app, "index.js")]: meta[app] },
    });
    return workerMaterials({ platform, apps, bundles, compiler: "4.171.0", targetId });
  };
  return { measure, meta, platform, apps, bundles, put, dir, pkg, library };
}

test("Worker inventory is independent of paths and record order and counts only code in the output", t => {
  const a = fixture(t);
  const b = fixture(t);
  b.apps.reverse();
  b.meta.notes.inputs = Object.fromEntries(Object.entries(b.meta.notes.inputs).reverse());
  const report = a.measure();
  assert.deepEqual(report, b.measure());
  assert.equal(report.id, "sha256:" + createHash("sha256").update(report.json).digest("hex"));
  assert.deepEqual([report.workers, report.libraries], [2, 3]);
  assert.ok(!report.json.includes(a.dir));
  assert.doesNotMatch(report.json, /unused-module|no-map-in-report|node_modules|local-only/);
  const bom = JSON.parse(report.json);
  assert.equal(bom.bomFormat, "CycloneDX");
  assert.equal(bom.specVersion, "1.6");
  const notes = bom.components.find(c => c.name === "notes/index.js");
  assert.deepEqual(notes.hashes, [{ alg: "SHA-256", content: createHash("sha256").update("x".repeat(100)).digest("hex") }]);
  assert.deepEqual(notes.properties.map(p => p.value), ["100", "89", "node:crypto"]);
  const pkg = bom.components.find(c => c.name === "@sample/library");
  assert.deepEqual(pkg.licenses, [{ license: { id: "MIT" } }]);
  assert.deepEqual(pkg.properties.map(p => p.value), ["installed", "42", "42"]);
  assert.deepEqual(pkg.evidence.occurrences.map(o => o.location), ["notes/index.js", "tasks/index.js"]);
  const refs = new Set([bom.metadata.component["bom-ref"], ...bom.components.map(c => c["bom-ref"])]);
  assert.equal(refs.size, 6);
  for (const edge of bom.dependencies) {
    assert.ok(refs.has(edge.ref));
    for (const ref of edge.dependsOn) assert.ok(refs.has(ref));
  }
  assert.deepEqual(bom.dependencies[1].dependsOn, ["pkg:npm/%40admetos/notes@0.1.0", "pkg:npm/%40sample/library@2.0.0"]);
});

test("same-size changes, different inputs and a wrong release pin cannot produce a verified report", t => {
  const f = fixture(t);
  const first = f.measure();
  const out = join(f.dir, "report.cdx.json");
  f.put(join(f.bundles, "tasks"), "index.js", "y".repeat(100));
  const second = f.measure();
  assert.notEqual(first.id, second.id);
  assert.throws(() => confirmMaterials(first, second, { out }), /changed/);
  assert.throws(() => confirmMaterials(second, second, { out, expected: first.id }), /expected release/);
  confirmMaterials(second, f.measure(), { out, expected: second.id });
  assert.equal(readFileSync(out, "utf8"), second.json);
  assert.throws(() => confirmMaterials(second, second, { out }), { code: "EEXIST" });
  f.put(f.platform, "pnpm-lock.yaml", "new lock\n");
  assert.notEqual(second.id, f.measure().id);
  f.put(join(f.platform, f.library), "package.json", { ...f.pkg, version: "2.1.0" });
  assert.match(f.measure().json, /library@2\.1\.0/);
});

test("unknown contributors, unmatched outputs and new runtime imports require review", t => {
  const f = fixture(t);
  const row = f.meta.notes;
  row.bytes = 99;
  assert.throws(f.measure, /size or entry/);
  row.bytes = 100;
  row.imports.push({ path: "external-package", external: true });
  assert.throws(f.measure, /runtime import/);
  row.imports.pop();
  row.inputs["src/index.ts"].bytesInOutput = -1;
  assert.throws(f.measure, /contribution/);
  row.inputs["src/index.ts"].bytesInOutput = 99;
  assert.throws(f.measure, /attribution/);
  row.inputs["src/index.ts"].bytesInOutput = 47;
  f.put(f.dir, "another.js", "fixture");
  row.inputs[join(f.dir, "another.js")] = { bytesInOutput: 1 };
  assert.throws(f.measure, /outside/);
  delete row.inputs[join(f.dir, "another.js")];
  f.put(join(f.bundles, "notes"), "module.wasm", "other");
  assert.throws(f.measure, /output type/);
});
test("a measured target carries its own review id even when the JavaScript is unchanged", t => {
  const { measure } = fixture(t);
  const target = "sha256:" + "1".repeat(64);
  const first = measure(target);
  const next = measure("sha256:" + "2".repeat(64));
  const plain = measure();
  assert.notEqual(first.id, next.id);
  assert.notEqual(first.id, plain.id);
  const a = JSON.parse(first.json);
  assert.deepEqual(a.components, JSON.parse(plain.json).components);
  assert.deepEqual(a.metadata.properties[0], { name: "com.admetos.mcp:targetReviewId", value: target });
  for (const wrong of ["", target + "1", null, [target]]) assert.throws(() => measure(wrong), /target review/);
});

test("a target-only Worker has one exact component identity and cannot supply metadata for another app", t => {
  const f = fixture(t);
  const root = join(f.platform, "apps/notes");
  const id = "sha256:" + "a".repeat(64);
  const name = "worker-component.json";
  const component = { format: "admetos.mcp-record-component/v1", name: "@admetos-records/notes", version: "1.0.0" };
  rmSync(join(root, "package.json"));
  assert.throws(() => f.measure(id));
  for (const broken of [
    { ...component, format: "incorrect" }, { ...component, name: "@admetos-records/tasks" },
    { ...component, version: "0.1.0" }, { ...component, license: "MIT" },
  ]) {
    f.put(root, name, broken);
    assert.throws(() => f.measure(id), /Unverified record component/);
  }
  f.put(root, name, component);
  assert.throws(() => f.measure());
  const report = JSON.parse(f.measure(id).json);
  assert.equal(report.components.filter(c => c.name === component.name && c.version === component.version).length, 1);
  f.meta.tasks.inputs["../notes/src/index.ts"] = { bytesInOutput: 1 };
  assert.throws(() => f.measure(id));
});

test("independent dependencies retain both identities and only active routing edges", t => {
  const { measure, put, platform } = fixture(t, ["mcp", "tasks"]);
  const hash = v => "sha256:" + createHash("sha256").update(v).digest("hex");
  const review = {
    id: hash("target"), suspended: ["projects"], outputs: {},
    ownerServices: { artifacts: { projects: hash("projects"), notebooks: hash("notebooks") } },
  };
  for (const app of Object.keys(review.ownerServices.artifacts)) {
    const receipt = JSON.stringify({
      format: "admetos.mcp-owner-artifact/v1", deployment: { app, issuer: "private-owner-value" },
      artifactId: hash(app),
      files: { "worker.mjs": { id: hash(app + "module") }, "inventory.cdx.json": { id: hash(app + "inventory") } },
    });
    put(join(platform, "apps", app), "owner-binding.json", receipt);
    review.outputs["apps/" + app + "/owner-binding.json"] = hash(receipt);
  }
  put(platform, "target-review.json", review);
  const report = measure(review.id);
  assert.equal(report.workers, 2);
  assert.doesNotMatch(report.json, /private-owner-value|owner-binding/);
  const bom = JSON.parse(report.json);
  assert.deepEqual(bom.services.map(s => s["bom-ref"]), ["service:notebooks", "service:projects"]);
  const direct = bom.dependencies.find(r => r.ref === "worker:mcp");
  assert.deepEqual(direct.dependsOn.filter(x => x.startsWith("service:")), ["service:notebooks"]);
  assert.equal(bom.services[1].properties.find(p => p.name.endsWith(":workerDigest")).value, hash("projectsmodule"));
  put(join(platform, "apps/projects"), "owner-binding.json", "{}");
  assert.throws(() => measure(review.id), /descriptor changed/);
});

test("the inventory includes the external policy authority alongside up to 64 independent owners", t => {
  const { measure, put, platform } = fixture(t, ["mcp", "tasks"]);
  const hash = value => "sha256:" + createHash("sha256").update(value).digest("hex");
  const authority = { entrypoint: "McpPolicy", releaseId: hash("service"), conformanceId: hash("exercise") };
  const review = { id: hash("target"), suspended: [], outputs: {}, policyService: authority };
  const inspect = () => {
    put(platform, "target-review.json", review);
    return JSON.parse(measure(review.id).json);
  };
  const service = inspect().services[0];
  assert.equal(service["bom-ref"], "service:policy");
  const props = Object.fromEntries(service.properties.map(({ name, value }) => [name, value]));
  for (const key of ["releaseId", "conformanceId"]) assert.equal(props["com.admetos.mcp:" + key], authority[key]);
  for (const wrong of [null, {}, { ...authority, entrypoint: "default" }, { ...authority, url: "private-owner-value" },
    { ...authority, releaseId: "missing" }, { ...authority, conformanceId: authority.releaseId }]) {
    review.policyService = wrong;
    assert.throws(inspect, /Invalid policy dependency/);
  }
  review.policyService = authority;
  const artifacts = {};
  review.ownerServices = { artifacts };
  for (let i = 0; i < 64; i++) {
    const app = "owner-" + String(i).padStart(2, "0");
    const id = hash(app);
    artifacts[app] = id;
    const text = JSON.stringify({ format: "admetos.mcp-owner-artifact/v1", deployment: { app }, artifactId: id,
      files: { "worker.mjs": { id: hash(app + "module") }, "inventory.cdx.json": { id: hash(app + "inventory") } } });
    put(join(platform, "apps", app), "owner-binding.json", text);
    review.outputs["apps/" + app + "/owner-binding.json"] = hash(text);
  }
  review.suspended = ["owner-63"];
  const bom = inspect();
  const edges = bom.dependencies.find(d => d.ref === "worker:mcp").dependsOn.filter(ref => ref.startsWith("service:"));
  assert.equal(bom.services.length, 65);
  assert.deepEqual(edges, ["service:policy", ...Object.keys(artifacts).slice(0, 63).map(app => "service:" + app)]);
  review.recordServices = { apps: ["tasks"] };
  assert.throws(inspect, /excessive service/);
  delete review.recordServices;
  artifacts.extra = hash("excess");
  assert.throws(inspect, /excessive service/);
  delete artifacts.extra;
  delete artifacts["owner-63"];
  artifacts.policy = hash("alias");
  assert.throws(inspect, /Invalid policy dependency/);
});
