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

// Test complete dimensions through one rem. A leading digit alone also
// matched the 36px login button and 44px Orbit colour picker after the
// actual Accounts assets were built. Keep the glyph, class and motion
// checks independent of dimensions, including in generated CSS.
const SMALL = String.raw`(?:(?:(?:[1-9]|1[0-5])(?:\.\d+)?|16(?:\.0+)?|0?\.\d+)px|(?:0?\.\d+|1(?:\.0+)?)rem)`;
const size = String.raw`(?<![\w-])(?:(?:min|max)-)?(?:width|height|inline-size|block-size)\s*:\s*${SMALL}\b`;
const round = String.raw`\bborder-radius\s*:\s*(?:50%|9999?px)`;
const roundSmall = new RegExp(`${size}[^}"]*${round}|${round}[^}"]*${size}`, "i");
const banned = [/[●○◉]|&#9679;|&#x25cf;/i, /class=["'][^"']*\b(?:status-)?dot\b/, /\banimate-(?:ping|pulse)\b|@keyframes\s+(?:pulse|ping|blink)\b/, roundSmall];

describe("no dots", () => {
  it("distinguishes indicators from full-size controls without a file exemption", () => {
    const detects = (line: string) => banned.some((re) => re.test(line));
    for (const unit of ["2px", "7.5px", "8.5px", "12px", "16px", ".25rem", "0.75rem", "1rem"]) {
      expect(detects("width: " + unit + "; border-radius:50%"), unit).toBe(true);
      expect(detects("border-radius: 999px;block-size:" + unit), unit).toBe(true);
    }
    for (const marker of ["●", "<i class='status-dot'>", "animate-pulse", "@keyframes ping"]) {
      expect(detects(marker), marker).toBe(true);
    }
    expect(detects("height:36px;width:100%;border-radius:999px;line-height:16px")).toBe(false);
    expect(detects("border-radius:50%;height:44px;width:44px")).toBe(false);
    expect(detects("border-radius:50%;height:44px} .mark{width:8px}")).toBe(false);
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
