import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * PROVENANCE.md, "The header rule": a file that takes anything from Atrium
 * starts with the exact header line, and the files with that line are
 * exactly the derived files listed under "Atrium" in
 * platform/THIRD_PARTY_NOTICES.md. Every file in src/core is ported and
 * carries the header, except the ones PROVENANCE.md lists under "Written new
 * in src/core": those start with the written-new line instead, and carry no
 * Atrium header.
 */
const HEADER = "// Adapted from Atrium (Apache-2.0), mosnin/agentic-dataroom@aec71af — modified for Candor";
const WRITTEN_NEW_LINE = '// Written for Candor, not derived from Atrium (PROVENANCE.md, "Written new in src/core")';
/** src/core files written for Candor without opening Atrium's source (PROVENANCE.md). */
const WRITTEN_NEW = ["src/core/questionnaire.ts"];
const PROVENANCE = new URL("../PROVENANCE.md", import.meta.url);

const APP = new URL("../", import.meta.url);
const NOTICES = new URL("../../../THIRD_PARTY_NOTICES.md", import.meta.url);

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(new URL(dir, APP))) {
    const rel = `${dir}${name}`;
    if (statSync(new URL(rel, APP)).isDirectory()) out.push(...files(`${rel}/`));
    else if (/\.(ts|tsx|sql|css|json)$/.test(name)) out.push(rel);
  }
  return out;
}

const firstLine = (rel: string) => readFileSync(new URL(rel, APP), "utf8").split("\n", 1)[0];

function listedInNotices(): string[] {
  const text = readFileSync(NOTICES, "utf8");
  const start = text.indexOf("\n## Atrium\n");
  expect(start, "THIRD_PARTY_NOTICES.md has an Atrium section").toBeGreaterThan(-1);
  const rest = text.slice(start + 1);
  const end = rest.indexOf("\n## ", 3);
  const section = end < 0 ? rest : rest.slice(0, end);
  return [...section.matchAll(/^- `apps\/candor\/([^`]+)`$/gm)].map((m) => m[1]!).sort();
}

describe("provenance", () => {
  const all = [...files("src/"), ...files("test/"), ...files("migrations/")];

  it("every file in src/core starts with the Atrium header, or is listed as written new and says so", () => {
    const core = files("src/core/");
    expect(core.length).toBeGreaterThan(0);
    for (const f of core) expect(firstLine(f), f).toBe(WRITTEN_NEW.includes(f) ? WRITTEN_NEW_LINE : HEADER);
    // The list here and PROVENANCE.md's list agree.
    const text = readFileSync(PROVENANCE, "utf8");
    const start = text.indexOf("Written new in src/core");
    expect(start, "PROVENANCE.md has a 'Written new in src/core' section").toBeGreaterThan(-1);
    const listed = [...text.slice(start).split("\n## ")[0]!.matchAll(/^- `(src\/core\/[^`]+)`/gm)].map((m) => m[1]!).sort();
    expect(listed).toEqual([...WRITTEN_NEW].sort());
  });

  it("the header is only ever the exact line, and only on the first line", () => {
    for (const f of all) {
      const lines = readFileSync(new URL(f, APP), "utf8").split("\n");
      lines.forEach((l, i) => {
        if (i > 0 && l.startsWith("// Adapted from Atrium")) throw new Error(`${f}:${i + 1} has the header below the first line`);
      });
      if (lines[0]!.startsWith("// Adapted from Atrium")) expect(lines[0], f).toBe(HEADER);
    }
  });

  it("the files with the header are exactly the derived files the NOTICE lists", () => {
    const headed = all.filter((f) => firstLine(f) === HEADER).sort();
    expect(headed).toEqual(listedInNotices());
  });

  it("every platform file that says it is adapted from yoji is in the NOTICE's yoji list, and points at it", () => {
    const platform = new URL("../../../", import.meta.url);
    const found: string[] = [];
    const walk = (rel: string) => {
      const at = new URL(rel, platform);
      if (!existsSync(at)) return;
      for (const name of readdirSync(at)) {
        if (name === "node_modules" || name === "dist" || name.startsWith(".")) continue;
        const child = `${rel}${name}`;
        if (statSync(new URL(child, platform)).isDirectory()) walk(`${child}/`);
        else if (/\.(ts|tsx|css|js|html)$/.test(name) && /adapted from yoji/i.test(readFileSync(new URL(child, platform), "utf8"))) found.push(child);
      }
    };
    for (const top of ["apps/", "packages/"]) for (const name of readdirSync(new URL(top, platform))) for (const sub of ["src/", "public/"]) walk(`${top}${name}/${sub}`);
    const text = readFileSync(NOTICES, "utf8");
    const start = text.indexOf("\n## yoji\n");
    expect(start, "THIRD_PARTY_NOTICES.md has a yoji section").toBeGreaterThan(-1);
    const rest = text.slice(start + 1);
    const section = rest.slice(0, rest.indexOf("\n## ", 3));
    const listed = [...section.matchAll(/^- `([^`]+)`$/gm)].map((m) => m[1]!).sort();
    expect(found.sort()).toEqual(listed);
    for (const f of found) expect(readFileSync(new URL(f, platform), "utf8"), f).not.toMatch(/yoji[^\n]*see NOTICE\b/);
  });
});
