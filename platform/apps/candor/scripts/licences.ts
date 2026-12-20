/**
 * The licence gate and SBOM for Candor's dependencies (PROVENANCE.md, "Dependencies"; plan sections 7 and 9,
 * M0 acceptance). Walks the installed production tree from apps/candor/package.json, workspace packages included,
 * and checks every third-party package's declared licence against the allowlist; then walks the development tree
 * (devDependencies, transitively, the conformance kit and `@mcpjam/sdk` included) against the same list plus
 * LGPL and MPL-2.0, which a tool that is never shipped may carry. Exits non-zero on anything else (AGPL, GPL,
 * SSPL, BUSL, `SEE LICENSE IN`, `LicenseRef-`, no licence), naming the package and the path that brought it in.
 * The SBOM is of the production tree: development packages are not shipped.
 *
 *   node apps/candor/scripts/licences.ts [--sbom <file>]
 *
 * With --sbom it also writes a CycloneDX 1.5 JSON bill of materials. Offline: it reads only node_modules.
 */
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** SPDX ids a production dependency may carry (PROVENANCE.md). OFL-1.1 is for fonts only, so it is not here. */
export const ALLOWED_LICENCES = ["MIT", "ISC", "BSD-2-Clause", "BSD-3-Clause", "Apache-2.0", "0BSD", "CC0-1.0", "Zlib"] as const;

/** What a development-only package may carry besides: weak copyleft, never strong copyleft or source-available. */
export const DEV_ONLY_LICENCES = ["LGPL-2.1-only", "LGPL-2.1-or-later", "LGPL-3.0-only", "LGPL-3.0-or-later", "MPL-2.0"] as const;
export const DEV_ALLOWED_LICENCES: readonly string[] = [...ALLOWED_LICENCES, ...DEV_ONLY_LICENCES];

export interface Pkg {
  name: string;
  version: string;
  licence: string | null;
  /** First-party: a workspace package (`workspace:` dependency), checked for its own dependencies only. */
  workspace: boolean;
  /** How it was reached from Candor, for the error. */
  via: string[];
}

interface Manifest {
  name?: string;
  version?: string;
  license?: unknown;
  licenses?: unknown;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

const readJson = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Manifest;

/** The declared licence, as an SPDX expression, or null. The old `licenses: [{type}]` form is read too. */
export function licenceOf(m: Manifest): string | null {
  if (typeof m.license === "string") return m.license.trim() || null;
  if (m.license && typeof m.license === "object" && typeof (m.license as { type?: unknown }).type === "string") return (m.license as { type: string }).type;
  if (Array.isArray(m.licenses)) {
    const types = m.licenses.map((l) => (l && typeof l === "object" ? (l as { type?: unknown }).type : l)).filter((t): t is string => typeof t === "string");
    return types.length ? (types.length === 1 ? types[0]! : `(${types.join(" OR ")})`) : null;
  }
  return null;
}

/**
 * Whether an SPDX expression is allowed: every licence in an `AND` must be, and at least one side of an `OR`.
 * A `WITH` exception, `LicenseRef-`, `SEE LICENSE IN` or an unknown id is not.
 */
export function allowed(expression: string | null, list: readonly string[] = ALLOWED_LICENCES): boolean {
  if (!expression) return false;
  const tokens = expression.replace(/\(/g, " ( ").replace(/\)/g, " ) ").trim().split(/\s+/);
  let at = 0;
  const parseOr = (): boolean => {
    let v = parseAnd();
    while (tokens[at]?.toUpperCase() === "OR") {
      at++;
      const r = parseAnd();
      v = v || r;
    }
    return v;
  };
  const parseAnd = (): boolean => {
    let v = parseAtom();
    while (tokens[at]?.toUpperCase() === "AND") {
      at++;
      const r = parseAtom();
      v = v && r;
    }
    return v;
  };
  const parseAtom = (): boolean => {
    const t = tokens[at++];
    if (t === "(") {
      const v = parseOr();
      if (tokens[at++] !== ")") throw new Error("unbalanced");
      return v;
    }
    if (!t || tokens[at]?.toUpperCase() === "WITH") return false;
    return list.includes(t);
  };
  try {
    const v = parseOr();
    return at === tokens.length && v;
  } catch {
    return false;
  }
}

/** Where `name` resolves from `fromDir`, as Node does: the nearest node_modules up the tree. */
function locate(name: string, fromDir: string): string | null {
  let dir = fromDir;
  for (;;) {
    const candidate = join(dir, "node_modules", name, "package.json");
    if (existsSync(candidate)) return realpathSync(dirname(candidate));
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** The production dependency tree under `root` (a package directory), each package once, with how it was reached. */
export function productionTree(root: string): { packages: Pkg[]; missing: string[] } {
  return tree(root, "production");
}

/**
 * The development tree under `root`: every package reached from its devDependencies, transitively (through
 * each package's own dependencies), that the production tree does not already hold.
 */
export function developmentTree(root: string): { packages: Pkg[]; missing: string[] } {
  const prod = new Set(productionTree(root).packages.map((p) => `${p.name}@${p.version}`));
  const dev = tree(root, "development");
  return { packages: dev.packages.filter((p) => !prod.has(`${p.name}@${p.version}`)), missing: dev.missing };
}

function tree(root: string, kind: "production" | "development"): { packages: Pkg[]; missing: string[] } {
  const seen = new Map<string, Pkg>();
  const missing: string[] = [];
  const rootManifest = readJson(join(root, "package.json"));
  // In the development tree, a first-party package's devDependencies count too: the conformance kit and the MCP
  // check run inside Candor's tests with theirs (`@mcpjam/sdk` is one of `@admetos/mcp-check`'s).
  const walk = (dir: string, m: Manifest, via: string[], firstParty: boolean) => {
    const runtime = { ...(m.dependencies ?? {}), ...(m.optionalDependencies ?? {}) };
    const deps = kind === "production" ? runtime : via.length === 1 ? { ...(m.devDependencies ?? {}) } : firstParty ? { ...runtime, ...(m.devDependencies ?? {}) } : runtime;
    for (const [name, spec] of Object.entries(deps)) {
      const at = locate(name, dir);
      if (!at) {
        if (!(m.optionalDependencies && name in m.optionalDependencies)) missing.push([...via, name].join(" > "));
        continue;
      }
      if (seen.has(at)) continue;
      const pm = readJson(join(at, "package.json"));
      const pkg: Pkg = { name: pm.name ?? name, version: pm.version ?? "0.0.0", licence: licenceOf(pm), workspace: spec.startsWith("workspace:"), via: [...via, name] };
      seen.set(at, pkg);
      walk(at, pm, pkg.via, pkg.workspace);
    }
  };
  walk(root, rootManifest, [rootManifest.name ?? "candor"], true);
  return { packages: [...seen.values()].sort((a, b) => (a.name === b.name ? a.version.localeCompare(b.version) : a.name.localeCompare(b.name))), missing };
}

/** The packages whose licence is not allowed. First-party workspace packages are not judged themselves. */
export function refused(packages: readonly Pkg[], list: readonly string[] = ALLOWED_LICENCES): Pkg[] {
  return packages.filter((p) => !p.workspace && !allowed(p.licence, list));
}

/** A CycloneDX 1.5 bill of materials for the tree. */
export function sbom(rootName: string, rootVersion: string, packages: readonly Pkg[]) {
  const purl = (p: Pkg) => `pkg:npm/${p.name.startsWith("@") ? `%40${p.name.slice(1)}` : p.name}@${p.version}`;
  return {
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    version: 1,
    metadata: { component: { type: "application", name: rootName, version: rootVersion, "bom-ref": `pkg:npm/${rootName.replace(/^@/, "%40")}@${rootVersion}` } },
    components: packages.map((p) => ({
      type: "library",
      name: p.name,
      version: p.version,
      purl: purl(p),
      "bom-ref": purl(p),
      ...(p.workspace ? { publisher: "Admetos" } : {}),
      ...(p.licence ? { licenses: [/^[A-Za-z0-9.+-]+$/.test(p.licence) ? { license: { id: p.licence } } : { expression: p.licence }] } : {}),
    })),
  };
}

function main(argv: string[]) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const { packages, missing } = productionTree(root);
  const bad = refused(packages);
  const out = argv.indexOf("--sbom");
  if (out >= 0) {
    const file = argv[out + 1];
    if (!file) throw new Error("--sbom needs a file");
    const m = readJson(join(root, "package.json"));
    writeFileSync(file, JSON.stringify(sbom(m.name ?? "candor", m.version ?? "0.0.0", packages), null, 2) + "\n");
  }
  for (const p of packages) console.log(`${p.workspace ? "first-party" : (p.licence ?? "NO LICENCE").padEnd(11)} ${p.name}@${p.version}`);
  if (missing.length) console.error(`not installed: ${missing.join("; ")}`);
  const dev = developmentTree(root);
  const badDev = refused(dev.packages, DEV_ALLOWED_LICENCES);
  if (dev.missing.length) console.error(`not installed (development): ${dev.missing.join("; ")}`);
  if (bad.length || badDev.length) {
    for (const p of bad) console.error(`refused: ${p.name}@${p.version} is ${p.licence ?? "unlicensed"} (via ${p.via.join(" > ")})`);
    for (const p of badDev) console.error(`refused (development): ${p.name}@${p.version} is ${p.licence ?? "unlicensed"} (via ${p.via.join(" > ")})`);
    process.exit(1);
  }
  if (missing.length || dev.missing.length) process.exit(1);
  console.log(`${packages.length} production packages and ${dev.packages.length} development packages, every licence allowed`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
