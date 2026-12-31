// Compare three installed package sets using one TypeScript compiler. Only run trusted builds.
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { readFileSync, readdirSync } from "node:fs";
import { createHash, createHmac } from "node:crypto";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const fixtures = json(new URL("../docs/sdk/v1/interop.json", import.meta.url));
const vocabulary = json(new URL("../docs/sdk/v1/record-vocabulary.json", import.meta.url));
const names = ["@admetos/contracts", "@admetos/sdk", "@admetos/conformance"];
async function installed(path) {
  const root = resolve(path, "node_modules");
  const versions = {}, modules = new Map(), fingerprints = {};
  const consumer = createRequire(join(root, "..", "consumer.mjs"));
  for (const name of [...names, "zod", "jose"]) {
    const dir = join(root, name);
    const pkg = json(join(dir, "package.json"));
    assert.equal(pkg.name, name);
    versions[name] = pkg.version;
    if (!names.includes(name)) continue;
    // Identify the code, declarations and entry map used in this run independently
    // of tar timestamps, installed paths or the preview version label.
    const dist = readdirSync(join(dir, "dist"), { recursive: true }).filter((file) => /\.(js|d\.ts)$/.test(file)).sort();
    assert(dist.length > 0);
    const sha = createHash("sha256");
    for (const file of ["package.json", ...dist.map((f) => "dist/" + f)]) {
      const digest = createHash("sha256").update(readFileSync(join(dir, file))).digest("hex");
      sha.update(JSON.stringify([file.replaceAll("\\", "/"), digest]));
    }
    fingerprints[name] = sha.digest("hex");
    for (const [subpath, target] of Object.entries(pkg.exports)) {
      const key = name + subpath.slice(1);
      const types = join(dir, target.types);
      const path = consumer.resolve(key);
      assert.equal(path, join(dir, target.default), key);
      const runtime = await import(pathToFileURL(path).href);
      modules.set(key, { types, runtime });
    }
  }
  return { versions, modules, fingerprints, root };
}

const [prior, twin, current] = await Promise.all(process.argv.slice(2).map(installed));
assert.deepEqual(prior.versions, twin.versions);
assert.deepEqual(prior.fingerprints, twin.fingerprints);
for (const name of ["zod", "jose"]) assert.equal(prior.versions[name], current.versions[name]);
// Quantify each generic type in its own declaring module so constraints can
// refer to private helpers, even when public entry points re-export aliases.
// Build only in memory. No declaration or emitted JS in either install changes.
const marker = "__AdmetosCompat_";
const wrappers = new WeakMap();
function quantify(source, target) {
  if (!source?.isDeclarationFile || !source.fileName.includes("/node_modules/@admetos/")) return source;
  const extra = [];
  for (const d of source.statements) {
    if (!ts.isInterfaceDeclaration(d) && !ts.isTypeAliasDeclaration(d) && !ts.isClassDeclaration(d)) continue;
    if (!d.typeParameters?.length || !d.name) continue;
    const name = d.name.text;
    const parameters = d.typeParameters.map((p) => p.getText(source)).join(", ");
    const args = d.typeParameters.map((p) => p.name.text).join(", ");
    extra.push(`type ${marker}${name} = <${parameters}>(seed: [${args}]) => ${name}<${args}>;`);
  }
  if (!extra.length) return source;
  assert(!source.text.includes(marker));
  const annotated = ts.createSourceFile(source.fileName, [source.text, ...extra].join("\n"), target, true);
  const map = new Map();
  for (const d of annotated.statements.slice(source.statements.length)) {
    assert(ts.isTypeAliasDeclaration(d) && d.name.text.startsWith(marker));
    assert(!map.has(d.name.text), "Multiple declarations require a separate compatibility fixture");
    map.set(d.name.text, d);
  }
  assert.equal(map.size, extra.length);
  wrappers.set(annotated, map);
  return annotated;
}
const virtual = new Map();
function provide(build, name, text) {
  const path = join(build.root, "..", name + ".d.mts");
  virtual.set(path, text);
  return path;
}
const positive = provide(prior, "before",
  "export declare function answer(key: string): number; export type Work = {id: string}; export declare const needed: number; export type Box = <T>(seed: T) => {value: T};");
const negative = provide(prior, "after",
  "export declare function answer(key: string): boolean; export type Work = {id: number}; export type Box = <T>(seed: T) => {value: string};");
const options = {
  noEmit: true, strict: true, skipLibCheck: false, types: [],
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext,
};
const host = ts.createCompilerHost(options);
const sourceFile = host.getSourceFile;
host.getSourceFile = (file, target, ...rest) => virtual.has(file)
  ? ts.createSourceFile(file, virtual.get(file), target, true)
  : quantify(sourceFile(file, target, ...rest), target);
host.resolveModuleNameLiterals = (specifiers, source, _redirected, opts, sourceFile) => specifiers.map((literal) => {
  const mode = ts.getModeForUsageLocation(sourceFile, literal, opts);
  const found = ts.resolveModuleName(literal.text, source, opts, host, undefined, undefined, mode);
  // Preserve distinct identity for the twin instead of redirecting it to the original by version.
  if (found.resolvedModule?.resolvedFileName.includes("/node_modules/@admetos/")) {
    return { ...found, resolvedModule: { ...found.resolvedModule, packageId: undefined } };
  }
  return found;
});
const files = [prior, twin, current].flatMap((build) => Array.from(build.modules.values(), (m) => m.types));
const program = ts.createProgram([...files, positive, negative], options, host);
const checker = program.getTypeChecker();
const diagnostics = ts.getPreEmitDiagnostics(program);
if (diagnostics.length) throw new Error(ts.formatDiagnostics(diagnostics.slice(0, 4), host));
const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });

function surface(file) {
  const source = program.getSourceFile(file);
  assert(source && checker.getSymbolAtLocation(source), file);
  const out = new Map();
  for (const exp of checker.getExportsOfModule(checker.getSymbolAtLocation(source))) {
    if (exp.getName().startsWith(marker)) continue;
    const s = exp.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exp) : exp;
    const declarations = s.getDeclarations() ?? [];
    const generic = declarations.some((d) => d.typeParameters?.length);
    const text = declarations.map((d) => printer.printNode(ts.EmitHint.Unspecified, d, d.getSourceFile())).join("\n");
    const value = s.flags & ts.SymbolFlags.Value ? checker.getTypeOfSymbolAtLocation(s, s.valueDeclaration ?? source) : null;
    const type = s.flags & ts.SymbolFlags.Type ? checker.getDeclaredTypeOfSymbol(s) : null;
    const quantified = generic && type ? wrappers.get(declarations[0].getSourceFile())?.get(marker + s.getName()) : null;
    out.set(exp.getName(), { value, type, generic, text, quantified });
  }
  return out;
}

function checkSymbol(was, replacement) {
  if (!replacement) return ["missing"];
  const issues = [];
  for (const kind of ["value", "type"]) {
    const a = was[kind], b = replacement[kind];
    if (!a) continue;
    if (!b) { issues.push("lost " + kind); continue; }
    if (!(a.flags & ts.TypeFlags.Any) && b.flags & ts.TypeFlags.Any) issues.push("unconstrained " + kind);
    if (!checker.isTypeAssignableTo(b, a)) issues.push("new " + kind + " to old");
    if (kind === "type" && !checker.isTypeAssignableTo(a, b)) issues.push("old type to new");
  }
  return issues;
}

const before = surface(positive), after = surface(negative);
assert.deepEqual(checkSymbol(before.get("needed"), after.get("needed")), ["missing"]);
assert.deepEqual(checkSymbol(before.get("answer"), after.get("answer")), ["new value to old"]);
assert.deepEqual(checkSymbol(before.get("Work"), after.get("Work")), ["new type to old", "old type to new"]);

assert.deepEqual(checkSymbol(before.get("Box"), after.get("Box")), ["new type to old", "old type to new"]);
const generics = [];
function bound(name, row) {
  if (!row?.type || !row.generic) return row;
  assert(row.quantified, "Supply a generic consumer for " + name);
  const type = checker.getTypeFromTypeNode(row.quantified.type);
  assert(!(type.flags & ts.TypeFlags.Any), "Unresolved parameter " + name);
  return { ...row, type };
}

const previous = {}, changes = [], controls = [], failures = [];
const added = [...current.modules.keys()].filter((name) => !prior.modules.has(name)).sort();
for (const [entry, a] of prior.modules) {
  const copy = twin.modules.get(entry), b = current.modules.get(entry);
  assert(copy && b, "Missing entry point " + entry);
  const old = surface(a.types), control = surface(copy.types), candidate = surface(b.types);
  const oldNames = Object.keys(a.runtime).sort();
  assert.deepEqual(oldNames, Object.keys(copy.runtime).sort());
  assert.deepEqual([...old.keys()].sort(), [...control.keys()].sort());
  for (const name of oldNames) {
    if (!Object.hasOwn(b.runtime, name)) failures.push([entry, name, "missing JS export"]);
    else if (typeof a.runtime[name] !== typeof b.runtime[name]) failures.push([entry, name, "changed JS kind"]);
  }
  const stats = { runtime: oldNames.length, declarations: old.size, values: 0, types: 0, generic: 0, any: 0, added: 0 };
  for (const [name, symbol] of old) {
    const match = candidate.get(name), original = control.get(name);
    if (symbol.value) stats.values++;
    if (symbol.type) stats.types++;
    if (symbol.generic) {
      stats.generic++;
      generics.push([entry, name, symbol.type ? "quantified" : "callable"]);
    }
    if ([symbol.type, symbol.value].some((t) => t && t.flags & ts.TypeFlags.Any)) stats.any++;
    const source = bound(name, symbol);
    const comparison = checkSymbol(source, bound(name, match));
    const repeated = checkSymbol(source, bound(name, original));
    if (symbol.text !== match?.text) changes.push([entry, name]);
    if (comparison.length) {
      if (symbol.text === match?.text && comparison.every((x) => repeated.includes(x))) {
        controls.push([entry, name, comparison]);
      } else {
        failures.push([entry, name, comparison]);
      }
    }
  }
  stats.added = [...candidate.keys()].filter((key) => !old.has(key)).length;
  previous[entry] = stats;
}
const total = Object.fromEntries(Object.keys(Object.values(previous)[0]).map((k) => [
  k, Object.values(previous).reduce((n, stats) => n + stats[k], 0),
]));

// Exercise only fixed, local inputs from trusted builds. A stable emission
// format and a stricter receiver are two independent compatibility questions.
async function delivery(sdk) {
  const key = "whsec_compat_fixture", text = '{ "word": "cafe\u0301 🌊" }\n', t = 1_800_000_000;
  const tag = createHmac("sha256", key).update(`${t}.${text}`, "utf8").digest("hex");
  const signature = `t=${t},v1=${tag}`;
  const emitted = await sdk.signWebhook(key, text, t);
  const cases = [
    ["fresh", signature, t], ["early-edge", signature, t - 300], ["late-edge", signature, t + 300],
    ["outside", signature, t + 301], ["different-text", signature, t, text.normalize("NFC")],
    ["repeated-field", signature + "," + signature, t], ["extension", signature + ",other=1", t],
    ["padded-time", `t=0${t},v1=${tag}`, t], ["long-window", signature, t + 301, text, 301],
    ["invalid-clock", signature, NaN], ["suffix", signature + "=x", t],
  ];
  const observed = [{ name: "emission", same: emitted === signature }];
  for (const [name, header, nowSeconds, raw = text, toleranceSeconds] of cases) {
    const accepted = await sdk.verifyWebhook(key, raw, header, { nowSeconds, toleranceSeconds }).then(() => true, () => false);
    observed.push({ name, accepted });
  }
  return observed;
}

async function behavior(build) {
  const contracts = build.modules.get("@admetos/contracts").runtime;
  const sdk = build.modules.get("@admetos/sdk").runtime;
  const trace = build.modules.get("@admetos/sdk/trace").runtime;
  const manifests = fixtures.contracts.filter((x) => x.schema === "admetos.app.schema.json");
  const events = fixtures.contracts.filter((x) => x.schema === "event.schema.json");
  const traces = [null, "invalid", "00-11111111111111111111111111111111-2222222222222222-01",
    "00-11111111111111111111111111111111-2222222222222222-00",
    "00-00000000000000000000000000000000-2222222222222222-01"];
  const samples = [
    ["urn", [...fixtures.placement.map((r) => r.subject), "", "urn:admetos:a:note:x", "no"], (s) => contracts.parseUrn(s)],
    ["record", vocabulary.samples, (r) => ({
      grammar: contracts.OBJECT_URN_PATTERN.test(r.subject),
      schema: contracts.ObjectUrn.safeParse(r.subject).success,
      parsed: contracts.parseUrn(r.subject),
    })],
    ["hash", fixtures.placement, (r) => contracts.stableHash(JSON.stringify([r.orgId, r.subject]))],
    ["canonical", fixtures.json, (r) => contracts.canonicalJson(r.value)],
    ["manifest", manifests, (r) => sdk.checkManifest(r.value)],
    ["event", events, (r) => contracts.EventEnvelope.safeParse(r.value).success],
    ["trace", traces, (t) => trace.parseTraceparent(t)],
    ["publish", [null, 200, 201, 400, 401, 403, 404, 408, 409, 422, 425, 429, 500, 503],
      (status) => [contracts.publishVerdict(status), contracts.publishVerdict(status, { code: "unlinked_budget" })]],
  ];
  return { ...Object.fromEntries(samples.map(([kind, cases, project]) => [kind, cases.map(project)])), delivery: await delivery(sdk) };
}

const observations = await behavior(prior);
assert.deepEqual(await behavior(twin), observations, "two copies of the predecessor must agree");
const next = await behavior(current);
assert.deepEqual(Object.keys(observations), Object.keys(next));
// Preserve the complete declaration comparison on a behavior change. Identify
// public synthetic fixtures by their positions, never print returned objects.
const behaviorChanges = [];
for (const [group, before] of Object.entries(observations)) {
  const after = next[group];
  assert.equal(after.length, before.length);
  for (let index = 0; index < before.length; index++) {
    if (!isDeepStrictEqual(before[index], after[index])) behaviorChanges.push({ group, index });
  }
}
const examples = Object.fromEntries(Object.entries(observations).map(([name, values]) => [name, values.length]));
assert(Object.values(examples).every((n) => n > 0));
console.log(JSON.stringify({
  experiment: 2, compiler: ts.version, node: process.version, from: prior.versions, to: current.versions,
  fingerprints: { before: prior.fingerprints, after: current.fingerprints },
  entries: { old: prior.modules.size, current: current.modules.size, added },
  total, previous, generics, controls, changedDeclarations: changes, failureControls: ["missing", "return", "input and output type", "generic result"],
  examples, behaviorChanges, failures,
}, null, 2));
if (failures.length || behaviorChanges.length) process.exitCode = 1;
