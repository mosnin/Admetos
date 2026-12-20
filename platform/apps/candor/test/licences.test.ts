import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { allowed, ALLOWED_LICENCES, productionTree, refused, sbom } from "../scripts/licences.js";

/**
 * The licence gate (PROVENANCE.md, "Dependencies"; plan section 9, M0): every third-party package in Candor's
 * production tree carries an allowed licence, a planted copyleft package anywhere in a tree fails it, and the
 * gate writes a CycloneDX bill of materials. CI runs the same script (platform-ci.yml).
 */
const SCRIPT = fileURLToPath(new URL("../scripts/licences.ts", import.meta.url));
const APP = fileURLToPath(new URL("../", import.meta.url));

/** A package tree on disk: a root and its installed packages, each `[name, licence, dependencies]`. */
function plant(pkgs: [string, string | null, string[]][], rootDeps: string[], devDeps: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "candor-licences-"));
  const deps = (names: string[]) => Object.fromEntries(names.map((n) => [n, "^1.0.0"]));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0", dependencies: deps(rootDeps), devDependencies: deps(devDeps) }));
  for (const [name, licence, children] of pkgs) {
    mkdirSync(join(dir, "node_modules", name), { recursive: true });
    writeFileSync(join(dir, "node_modules", name, "package.json"), JSON.stringify({ name, version: "1.0.0", ...(licence ? { license: licence } : {}), dependencies: deps(children) }));
  }
  return dir;
}

describe("the licence gate", () => {
  it("reads SPDX expressions: AND needs every side, OR one, and exceptions or unknown ids are refused", () => {
    expect(allowed("MIT")).toBe(true);
    expect(allowed("(MIT AND Zlib)")).toBe(true);
    expect(allowed("MIT OR GPL-3.0-only")).toBe(true);
    expect(allowed("MIT AND GPL-3.0-only")).toBe(false);
    expect(allowed("AGPL-3.0-or-later")).toBe(false);
    expect(allowed("Apache-2.0 WITH LLVM-exception")).toBe(false);
    expect(allowed("SEE LICENSE IN LICENSE.md")).toBe(false);
    expect(allowed(null)).toBe(false);
    expect(allowed("(MIT")).toBe(false);
  });

  it("fails on a planted AGPL package deep in the production tree, naming how it came in; dev dependencies are not judged", () => {
    const dir = plant(
      [
        ["good", "MIT", ["middle"]],
        ["middle", "ISC", ["copyleft"]],
        ["copyleft", "AGPL-3.0-only", []],
        ["devtool", "GPL-3.0-only", []],
      ],
      ["good"],
      ["devtool"],
    );
    try {
      const { packages, missing } = productionTree(dir);
      expect(missing).toEqual([]);
      expect(packages.map((p) => p.name)).toEqual(["copyleft", "good", "middle"]);
      expect(refused(packages).map((p) => [p.name, p.licence, p.via.join(" > ")])).toEqual([["copyleft", "AGPL-3.0-only", "fixture > good > middle > copyleft"]]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a package that declares no licence", () => {
    const dir = plant([["quiet", null, []]], ["quiet"]);
    try {
      expect(refused(productionTree(dir).packages).map((p) => p.name)).toEqual(["quiet"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("passes on Candor's own production tree, and writes a CycloneDX bill of materials of it", () => {
    const { packages, missing } = productionTree(APP);
    expect(missing).toEqual([]);
    expect(refused(packages)).toEqual([]);
    for (const name of ["hono", "zod", "jose", "pdf-lib", "pako", "tslib", "@admetos/contracts", "@admetos/sdk"]) expect(packages.map((p) => p.name)).toContain(name);
    // Dev dependencies (wrangler, the conformance kit) are not shipped and are not in the tree.
    for (const name of ["wrangler", "@admetos/conformance", "vitest"]) expect(packages.map((p) => p.name)).not.toContain(name);
    const dir = mkdtempSync(join(tmpdir(), "candor-sbom-"));
    try {
      const out = join(dir, "candor.cdx.json");
      const run = spawnSync(process.execPath, [SCRIPT, "--sbom", out], { encoding: "utf8" });
      expect(run.status, run.stderr).toBe(0);
      const bom = JSON.parse(readFileSync(out, "utf8")) as ReturnType<typeof sbom>;
      expect(bom).toMatchObject({ bomFormat: "CycloneDX", specVersion: "1.5", metadata: { component: { name: "@admetos/candor" } } });
      expect(bom.components.map((c) => c.name).sort()).toEqual(packages.map((p) => p.name).sort());
      expect(bom.components.find((c) => c.name === "pako")).toMatchObject({ purl: expect.stringMatching(/^pkg:npm\/pako@/), licenses: [{ expression: "(MIT AND Zlib)" }] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("holds the allowlist PROVENANCE.md states", () => {
    const provenance = readFileSync(new URL("../PROVENANCE.md", import.meta.url), "utf8");
    const line = /allowlist over transitive production dependencies \(([^)]+)\)/.exec(provenance)?.[1] ?? "";
    expect(line.split(";")[0]!.split(/,\s*/)).toEqual([...ALLOWED_LICENCES]);
  });
});
