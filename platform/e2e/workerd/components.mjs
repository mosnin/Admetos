import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { licenceOf, sbom } from "../../apps/candor/scripts/licences.ts";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const prop = (name, value) => ({ name: "com.admetos.mcp:" + name, value: String(value) });
const rootId = "urn:admetos:mcp:workers";
const validName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const validVersion = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
function requireFact(ok, message) {
  if (!ok) throw Error(message);
}
function inside(root, path) {
  const local = relative(root, realpathSync.native(path));
  requireFact(local && !isAbsolute(local) && !local.split(sep).includes(".."), "Input outside the build tree");
  return local.split(sep);
}

// Resolve the actual package root reached by esbuild. A nearest ancestor
// search would misidentify libraries with nested ESM package.json files.
function resolver(root, target) {
  const cache = new Map();
  return (cwd, path) => {
    const parts = inside(root, resolve(cwd, path));
    const index = parts.lastIndexOf("node_modules");
    const workspace = index < 0;
    let dir, expected;
    if (workspace) {
      requireFact(["apps", "packages"].includes(parts[0]) && parts.length >= 3, "Unattributed workspace input");
      dir = join(root, parts[0], parts[1]);
    } else {
      const end = index + (parts[index + 1]?.startsWith("@") ? 3 : 2);
      requireFact(end < parts.length, "Missing package name");
      dir = join(root, ...parts.slice(0, end));
      expected = parts.slice(index + 1, end).join("/");
    }
    if (!cache.has(dir)) {
      // A target-generated record Worker uses the existing workspace
      // SDK. Never invent metadata for an unrecognized workspace or npm
      // input. Only its own directory may use this closed profile.
      const generated = target && workspace && parts[0] === "apps" && dir === cwd && !existsSync(join(dir, "package.json"));
      const path = join(dir, generated ? "worker-component.json" : "package.json");
      requireFact(join(root, ...inside(root, path)) === path, "Package manifest must belong to its package");
      const pkg = JSON.parse(readFileSync(path, "utf8"));
      if (generated) requireFact(Object.keys(pkg).sort().join() === "format,name,version" &&
        pkg.format === "admetos.mcp-record-component/v1" && pkg.version === "1.0.0" &&
        pkg.name === "@admetos-records/" + parts[1], "Unverified record component");
      const { name, version } = pkg;
      requireFact(typeof name === "string" && validName.test(name) && (workspace || name === expected) &&
        typeof version === "string" && validVersion.test(version), "Invalid component identity");
      const licence = licenceOf(pkg);
      requireFact(!licence || (licence.length <= 512 && /^[() A-Za-z0-9.+-]+$/.test(licence)), "Review package licence metadata");
      cache.set(dir, { name, version, licence, workspace, generated });
    }
    const metadata = cache.get(dir);
    requireFact(!metadata.generated || dir === cwd, "Record code must belong to the current Worker");
    return metadata;
  };
}

function entry(bundles, app, cwd) {
  const folder = join(bundles, app);
  const paths = readdirSync(folder);
  const js = paths.filter(s => s.endsWith(".js"));
  requireFact(js.length === 1 && /^[a-zA-Z0-9_-]+\.js$/.test(js[0]) &&
    paths.every(s => [js[0], js[0] + ".map", "README.md"].includes(s)), "Review new Worker output type");
  const file = join(folder, js[0]);
  const inputs = JSON.parse(readFileSync(join(bundles, app + ".json"), "utf8"));
  const jsOutputs = Object.entries(inputs.outputs).filter(([path]) => !path.endsWith(".map"));
  requireFact(jsOutputs.length === 1 && realpathSync.native(resolve(cwd, jsOutputs[0][0])) === file &&
    realpathSync.native(file) === file, "Metafile does not describe the tested Worker");
  const output = jsOutputs[0][1];
  const bytes = readFileSync(file);
  requireFact(output.bytes === bytes.length && output.entryPoint && Object.hasOwn(output.inputs, output.entryPoint),
    "Worker size or entry point mismatch");
  const builtins = new Set();
  for (const row of output.imports) {
    requireFact(row.external === true && /^(node|cloudflare):[a-z0-9_/-]+$/.test(row.path), "Unaccounted runtime import");
    builtins.add(row.path);
  }
  return { name: app + "/" + js[0], bytes, builtins: [...builtins].sort(), source: output.inputs };
}

/** Independent services are dependencies, never locally compiled files.
 * Use only the operator's normalized descriptor and reviewed digests. */
function serviceInventory(bom, root, targetId, ids) {
  const file = join(root, "target-review.json");
  if (!targetId || !existsSync(file)) return;
  inside(root, file);
  const review = JSON.parse(readFileSync(file, "utf8"));
  requireFact(review.id === targetId, "Incorrect target identity");
  const authority = Object.hasOwn(review, "policyService");
  if (!review.ownerServices && !authority) return;
  const gateway = bom.dependencies.find(row => row.ref === "worker:mcp");
  const owners = review.ownerServices ? Object.entries(review.ownerServices.artifacts) : [];
  const isDigest = s => typeof s === "string" && /^sha256:[0-9a-f]{64}$/.test(s);
  const managed = review.recordServices?.apps.length ?? 0;
  requireFact(gateway && (!review.ownerServices || owners.length > 0) && managed <= 12 &&
    managed + owners.length <= 64, "Missing or excessive service dependencies");
  bom.services = [];
  if (authority) {
    const policy = review.policyService;
    const validPin = s => isDigest(s) && new Set(s.slice(7)).size > 1;
    requireFact(policy && Object.keys(policy).length === 3 && policy.entrypoint === "McpPolicy" &&
      validPin(policy.releaseId) && validPin(policy.conformanceId) && policy.releaseId !== policy.conformanceId &&
      !ids.includes("policy") && !owners.some(([app]) => app === "policy"), "Invalid policy dependency");
    gateway.dependsOn.push("service:policy");
    bom.services.push({
      "bom-ref": "service:policy", name: "policy",
      properties: [
        prop("scope", "External Govern authority. Verify the private service and conformance evidence separately."),
        prop("releaseId", policy.releaseId), prop("conformanceId", policy.conformanceId), prop("active", true),
      ],
    });
  }
  for (const [app, id] of owners.sort(([a], [b]) => a < b ? -1 : 1)) {
    requireFact(/^[a-z][a-z0-9-]{0,38}[a-z0-9]$/.test(app) && !ids.includes(app) && isDigest(id),
      "Invalid independent service");
    const path = "apps/" + app + "/owner-binding.json";
    const location = join(root, path);
    requireFact(inside(root, location).join("/") === path, "Unexpected service path");
    const bytes = readFileSync(location);
    requireFact(bytes.length <= 32768 && "sha256:" + digest(bytes) === review.outputs[path], "Service descriptor changed");
    const artifact = JSON.parse(bytes.toString("utf8"));
    const module = artifact.files["worker.mjs"].id;
    const inventory = artifact.files["inventory.cdx.json"].id;
    requireFact(artifact.format === "admetos.mcp-owner-artifact/v1" && artifact.artifactId === id &&
      artifact.deployment.app === app && isDigest(module) && isDigest(inventory), "Unexpected owner materials");
    const active = !review.suspended.includes(app);
    const ref = "service:" + app;
    if (active) gateway.dependsOn.push(ref);
    bom.services.push({
      "bom-ref": ref, name: app,
      properties: [
        prop("scope", "Independently operated private service. Review its inventory and live version separately."),
        prop("artifactId", id), prop("workerDigest", module), prop("inventoryDigest", inventory),
        prop("active", active),
      ],
    });
  }
}

/** Build a CycloneDX inclusion graph from private, freshly generated
 * metafiles. Only publish package coordinates, counts and digests. Do
 * not include workspace paths, sourcemaps, source text or binding data. */
export function workerMaterials({ platform, bundles, apps, compiler, targetId }) {
  const root = realpathSync.native(platform);
  const output = realpathSync.native(bundles);
  const lookup = resolver(root, targetId !== undefined);
  const ids = [...new Set(apps)].sort();
  requireFact(ids.length && ids.length === apps.length && ids.every(id => /^[a-z][a-z0-9-]*$/.test(id)),
    "Expected distinct Worker ids");
  requireFact(validVersion.test(compiler), "Unknown Wrangler version");
  requireFact(targetId === undefined || (typeof targetId === "string" && /^sha256:[a-f0-9]{64}$/.test(targetId)),
    "Invalid target review");
  const files = [];
  const included = new Map();
  const occurrences = new Map();
  const packages = new Map();
  for (const app of ids) {
    const cwd = join(root, "apps", app);
    const { name, bytes, builtins, source } = entry(output, app, cwd);
    const ref = "worker:" + app;
    const contributors = new Set();
    let attributed = 0;
    for (const [path, { bytesInOutput: size }] of Object.entries(source)) {
      requireFact(Number.isSafeInteger(size) && size >= 0, "Invalid contribution size");
      if (!size) continue;
      const pkg = lookup(cwd, path);
      const key = pkg.name + "@" + pkg.version;
      const prior = packages.get(key);
      requireFact(!prior || (prior.workspace === pkg.workspace && prior.licence === pkg.licence),
        "Conflicting package metadata");
      packages.set(key, pkg);
      contributors.add(key);
      if (!occurrences.has(key)) occurrences.set(key, new Map());
      const counts = occurrences.get(key);
      counts.set(name, (counts.get(name) ?? 0) + size);
      attributed += size;
    }
    requireFact(attributed > 0 && attributed <= bytes.length, "Invalid attribution total");
    included.set(ref, [...contributors].sort());
    files.push({
      type: "file", "bom-ref": ref, name, "mime-type": "text/javascript",
      hashes: [{ alg: "SHA-256", content: digest(bytes) }],
      properties: [prop("bytes", bytes.length), prop("attributedBytes", attributed), ...builtins.map(x => prop("runtimeImport", x))],
    });
  }

  const keys = [...packages.keys()].sort();
  // Keep Candor's npm package and licence conventions. The separate
  // Candor dependency-tree gate still checks the wider installed graph.
  const libraries = sbom("workers", "0.0.0", keys.map(k => packages.get(k))).components;
  const references = new Map();
  for (const [index, component] of libraries.entries()) {
    const key = keys[index];
    references.set(key, component["bom-ref"]);
    const counts = [...occurrences.get(key)];
    component.evidence = { occurrences: counts.map(([location]) => ({ location })) };
    component.properties = [
      prop("origin", packages.get(key).workspace ? "workspace" : "installed"),
      ...counts.map(([location, size]) => prop("bytes:" + location, size)),
    ];
  }
  const bom = {
    $schema: "http://cyclonedx.org/schema/bom-1.6.schema.json",
    bomFormat: "CycloneDX", specVersion: "1.6", version: 1,
    metadata: {
      lifecycles: [{ phase: "build" }],
      tools: { components: [{ type: "application", name: "wrangler", version: compiler, purl: "pkg:npm/wrangler@" + compiler }] },
      component: { type: "application", "bom-ref": rootId, name: "Admetos MCP Worker JavaScript" },
      properties: [
        ...(targetId ? [prop("targetReviewId", targetId)] : []),
        prop("pnpmLockSha256", digest(readFileSync(join(root, "pnpm-lock.yaml")))),
        prop("scope", "Local dry-run JavaScript and its nonzero esbuild inputs. Excludes source maps, static assets, the platform runtime, external services and clients."),
      ],
    },
    components: [...files, ...libraries],
    dependencies: [
      { ref: rootId, dependsOn: [...included.keys()] },
      ...[...included].map(([ref, names]) => ({ ref, dependsOn: names.map(k => references.get(k)) })),
    ],
    compositions: [{ aggregate: "incomplete", assemblies: [rootId] }],
  };
  serviceInventory(bom, root, targetId, ids);
  const json = JSON.stringify(bom, null, 2) + "\n";
  return { json, id: "sha256:" + digest(json), workers: files.length, libraries: libraries.length };
}

export function confirmMaterials(before, after, { expected, out } = {}) {
  requireFact(before.json === after.json && before.id === "sha256:" + digest(after.json), "Worker inputs changed during the run");
  requireFact(expected === undefined || expected === before.id, "Worker SBOM differs from the expected release");
  if (out) writeFileSync(out, before.json, { flag: "wx", mode: 0o600 });
}
