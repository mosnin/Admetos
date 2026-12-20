import { existsSync, readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The control map's rule (plan section 8; `docs/control-map.md`): every row
 * cites, in its Evidence column, at least one path that exists today. The
 * same linter holds the threat model's rows to their tests. A cited test
 * must be a test file, not a helper. Paths are relative to `platform/`.
 */
const PLATFORM = new URL("../../../", import.meta.url);
const DOCS = new URL("../docs/", import.meta.url);

type Exists = (path: string) => "file" | "dir" | null;

const onDisk: Exists = (p) => {
  const u = new URL(p, PLATFORM);
  if (!existsSync(u)) return null;
  return statSync(u).isDirectory() ? "dir" : "file";
};

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());

/** Problems with the Evidence column of every table in `markdown` that has one. Empty means the rule holds. */
export function evidenceProblems(markdown: string, exists: Exists): string[] {
  const problems: string[] = [];
  const lines = markdown.split("\n");
  let col = -1;
  let rows = 0;
  for (const [i, line] of lines.entries()) {
    if (!line.trim().startsWith("|")) {
      col = -1;
      continue;
    }
    const cs = cells(line);
    if (col < 0) {
      col = cs.findIndex((c) => /^evidence$/i.test(c));
      if (col < 0) col = -2; // a table without an Evidence column: not ours
      continue;
    }
    if (col === -2 || cs.every((c) => /^:?-+:?$/.test(c))) continue;
    rows++;
    const where = `line ${i + 1} (${cs[0]})`;
    const cell = cs[col] ?? "";
    const cited = [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);
    const rest = cell.replace(/`[^`]+`/g, "").replace(/[,\s]/g, "");
    if (cited.length === 0) problems.push(`${where}: no evidence path`);
    if (rest) problems.push(`${where}: the Evidence column holds text that is not a path: "${rest}"`);
    for (const p of cited) {
      if (!/^[A-Za-z0-9_.\-/]+$/.test(p) || !(p.includes("/") || /\.[a-z]{2,5}$/.test(p))) {
        problems.push(`${where}: "${p}" is not a repository path`);
        continue;
      }
      const kind = exists(p);
      if (!kind) problems.push(`${where}: ${p} does not exist`);
      else if (/(^|\/)test\/[^/]+\.ts$/.test(p) && !p.endsWith(".test.ts")) problems.push(`${where}: ${p} is a test helper, not a test`);
    }
  }
  if (rows === 0) problems.push("no table with an Evidence column");
  return problems;
}

describe("the evidence linter", () => {
  const fake: Exists = (p) => (["apps/candor/test/a.test.ts", "apps/candor/test/kit.ts", "docs/x.md"].includes(p) ? "file" : null);
  const table = (row: string) => `| TSC | Does | Evidence |\n|---|---|---|\n${row}\n`;

  it("accepts a row that cites existing files", () => {
    expect(evidenceProblems(table("| CC6.1 | x | `apps/candor/test/a.test.ts`, `docs/x.md` |"), fake)).toEqual([]);
  });

  it("rejects a row with no evidence path, a missing path, prose, a helper or a bare word", () => {
    expect(evidenceProblems(table("| CC6.1 | x |  |"), fake)).toEqual(["line 3 (CC6.1): no evidence path"]);
    expect(evidenceProblems(table("| CC6.1 | x | `apps/candor/test/gone.test.ts` |"), fake)).toEqual(["line 3 (CC6.1): apps/candor/test/gone.test.ts does not exist"]);
    expect(evidenceProblems(table("| CC6.1 | x | `docs/x.md` and our policy |"), fake)[0]).toMatch(/not a path/);
    expect(evidenceProblems(table("| CC6.1 | x | `apps/candor/test/kit.ts` |"), fake)[0]).toMatch(/helper/);
    expect(evidenceProblems(table("| CC6.1 | x | `grant` |"), fake)[0]).toMatch(/not a repository path/);
    expect(evidenceProblems("no tables here", fake)).toEqual(["no table with an Evidence column"]);
  });
});

describe("Candor's compliance documents", () => {
  for (const name of ["control-map.md", "threat-model.md"]) {
    it(`${name}: every row cites evidence that exists`, () => {
      expect(evidenceProblems(readFileSync(new URL(name, DOCS), "utf8"), onDisk)).toEqual([]);
    });
  }

  it("the threat model covers all six STRIDE categories, with unique row ids", () => {
    const md = readFileSync(new URL("threat-model.md", DOCS), "utf8");
    const ids = [...md.matchAll(/^\| ([STRIDE][0-9]+) \|/gm)].map((m) => m[1]!);
    expect(new Set(ids).size).toBe(ids.length);
    for (const letter of "STRIDE") expect(ids.some((id) => id.startsWith(letter)), letter).toBe(true);
  });

  it("the control map says it is not an attestation", () => {
    const md = readFileSync(new URL("control-map.md", DOCS), "utf8");
    expect(md).toMatch(/not an attestation/);
  });
});
