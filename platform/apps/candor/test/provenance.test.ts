import { readFileSync, readdirSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * PROVENANCE.md, "The header rule": a file that takes anything from Atrium
 * starts with the exact header line, and the files with that line are
 * exactly the derived files listed under "Atrium" in
 * platform/THIRD_PARTY_NOTICES.md. Every file in src/core is ported, so every
 * one of them carries the header.
 */
const HEADER = "// Adapted from Atrium (Apache-2.0), mosnin/agentic-dataroom@aec71af — modified for Candor";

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

  it("every file in src/core starts with the Atrium header", () => {
    const core = files("src/core/");
    expect(core.length).toBeGreaterThan(0);
    for (const f of core) expect(firstLine(f), f).toBe(HEADER);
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
});
