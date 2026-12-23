import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Honest copy (ADR 0078 decision 17; plan section 8): until Admetos holds a
 * SOC 2 attestation report, nothing Candor ships or documents claims to be
 * certified or compliant. This scans Candor's whole source tree (code, tests,
 * migrations, manifest, docs) and Candor's platform docs. The pattern below is
 * written so that it does not match itself.
 */
const APP = fileURLToPath(new URL("../", import.meta.url));
const PLATFORM = fileURLToPath(new URL("../../../", import.meta.url));
const SKIP = new Set(["node_modules", ".wrangler", "dist", "coverage"]);
const TEXT = /\.(ts|tsx|js|mjs|json|md|sql|toml|html|css|txt|csv)$/;

const CLAIM = new RegExp(["soc", "[\\s\\u00a0-]*", "(?:2|ii|two)", "[\\s\\u00a0-]*", "(?:type[\\s\\u00a0-]*(?:1|2|i|ii)[\\s\\u00a0-]*)?", "(?:certified|compliant)"].join(""), "i");

export function copyProblems(files: { path: string; text: string }[]): string[] {
  const out: string[] = [];
  for (const f of files) {
    for (const [i, line] of f.text.split("\n").entries()) if (CLAIM.test(line)) out.push(`${f.path}:${i + 1}: ${line.trim().slice(0, 120)}`);
  }
  return out;
}

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) yield* walk(full);
    else if (TEXT.test(name)) yield full;
  }
}

describe("copy lint", () => {
  it("catches the claims in their usual spellings, and not honest statements", () => {
    // Assembled from parts so this file does not hold the claims it looks for.
    const bad = [["SOC 2", "certified"], ["soc2", "compliant"], ["SOC-2", "Compliant"], ["SOC 2 Type II", "certified"], ["SOC II", "compliant"], ["SOC\u00a02", "certified"]].map(([a, b]) => `${a} ${b}`);
    for (const b of bad) expect(copyProblems([{ path: "x", text: `We are ${b}.` }]), b).toHaveLength(1);
    const fine = ["We share our SOC 2 Type II report under NDA.", "Readiness for SOC 2; no attestation yet.", "Upload a SOC 2 report."];
    for (const f of fine) expect(copyProblems([{ path: "x", text: f }]), f).toEqual([]);
  });

  it("finds no certification or compliance claim in Candor's source, tests, docs or platform docs", () => {
    const files = [...walk(APP)].map((p) => ({ path: p.slice(PLATFORM.length), text: readFileSync(p, "utf8") }));
    for (const rel of ["docs/specs/candor.md", "docs/adr/0078-candor.md"]) files.push({ path: rel, text: readFileSync(join(PLATFORM, rel), "utf8") });
    expect(files.length).toBeGreaterThan(50);
    expect(copyProblems(files)).toEqual([]);
  });
});
