import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Owner rule (platform/docs/design/STANDARD.md, "No dots"): the only acceptable dot shows whether a human is
// online. State is a word. This test fails on a status dot, a pulse or a ping in the pages Accounts renders.
// Allow-list: none today. A human-presence primitive would be named here, with the reason, before it is used.
const ALLOWED = new Set<string>();

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.(ts|css|html)$/.test(name) ? [path] : [];
  });
}

// A variable number of integer digits here also matched 36px sign-in
// controls and 44px color pickers after the shared assets were built.
const SMALL = "(?:(?:[1-9]|1[0-2])(?:\\.\\d+)?|0?\\.\\d+)px|0?\\.\\d+rem";
const roundSmall = new RegExp(`(?:width|height): ?(?:${SMALL})[^}"]*border-radius: ?(?:50%|9999?px|999px)|border-radius: ?(?:50%|9999?px|999px)[^}"]*(?:width|height): ?(?:${SMALL})`);
const banned = [/[●○◉]|&#9679;|&#x25cf;/i, /class="[^"]*\b(?:status-)?dot\b/, /\banimate-ping\b|@keyframes (?:pulse|ping|blink)\b/, roundSmall];

describe("no dots", () => {
  it("checks small round elements without flagging full-size controls", () => {
    for (const dimension of ["1px", "7.5px", "8px", "12px", ".5rem", "0.75rem"]) {
      expect(roundSmall.test("width:" + dimension + ";border-radius:50%")).toBe(true);
      expect(roundSmall.test("border-radius:999px;height: " + dimension)).toBe(true);
    }
    for (const dimension of ["16px", "36px", "44px", "72px", "100px", "100%"]) {
      expect(roundSmall.test("height:" + dimension + ";border-radius:999px")).toBe(false);
      expect(roundSmall.test("border-radius:50%;width:" + dimension)).toBe(false);
    }
  });

  it("draws no dot, pulse or ping in the pages Accounts serves", () => {
    const offenders: string[] = [];
    for (const dir of ["src", "public"]) {
      for (const file of files(join(import.meta.dirname, "..", dir))) {
        if (ALLOWED.has(file)) continue;
        readFileSync(file, "utf8").split("\n").forEach((line, i) => {
          if (!/\bimg\b/.test(line) && banned.some((re) => re.test(line))) offenders.push(`${file.split("accounts/")[1]}:${i + 1}`);
        });
      }
    }
    expect(offenders, "State is a word; the only dot is a human being online (STANDARD.md, No dots)").toEqual([]);
  });
});
