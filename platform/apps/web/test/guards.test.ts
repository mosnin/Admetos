// The architecture rules of ADR 0050, read from the source: screens reach the platform only through the
// client port, no vendor SDK or token handling enters the browser bundle, and nothing is kept in browser
// storage except the theme preference.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = new URL("../src/", import.meta.url).pathname;
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return f === "jiggicons" ? [] : files(p);
    return /\.(ts|tsx)$/.test(f) ? [p] : [];
  });
const sources = files(SRC).map((p) => ({ path: relative(SRC, p), code: readFileSync(p, "utf8") }));

describe("architecture guards", () => {
  it("only the http adapter and the composition root call fetch", () => {
    const offenders = sources.filter((s) => /\bfetch\(/.test(s.code) && !["client/http.ts", "main.tsx"].includes(s.path));
    expect(offenders.map((s) => s.path)).toEqual([]);
  });

  it("screens and the fixtures stay out of the first load: nothing outside a screen imports one statically", () => {
    const statics = sources.filter((s) => !s.path.startsWith("pages/") && /^import (?!type)[^;]*from "\.\/(pages\/|client\/fake")/m.test(s.code));
    expect(statics.map((s) => s.path)).toEqual([]);
  });

  it("no vendor SDK, token or platform origin in the browser code", () => {
    for (const s of sources) {
      expect(s.code, s.path).not.toMatch(/from ["'](ably|@ably|@openuidev\/react-ui|@composio|stripe|@clerk)/);
      expect(s.code, s.path).not.toMatch(/Bearer |access_token|refresh_token/);
      expect(s.code, s.path).not.toMatch(/https:\/\/(events|billing|connections|cards|messaging)\./);
    }
  });

  it("keeps nothing in browser storage but the theme", () => {
    const uses = sources.filter((s) => /localStorage|sessionStorage|indexedDB/.test(s.code)).map((s) => s.path);
    expect(uses).toEqual(["lib/theme.ts"]);
  });

  it("imports contracts for types only, so zod never enters the bundle", () => {
    for (const s of sources) expect(s.code, s.path).not.toMatch(/^import \{[^}]*\} from "@admetos\/contracts"/m);
  });
});

// Owner rule (platform/docs/design/STANDARD.md, "No dots"): state is a word, a NumberFlow count or the agent
// orb. The one dot is a human's presence, drawn by Avatar in components/ui.tsx, which is the allow-list.
describe("no dots", () => {
  const SMALL = "(?:[1-9]|1[0-2])px|0?\\.[5-9]\\d*rem|[1-7]\\d*\\.?\\d*(?:px)";
  const roundSmall = new RegExp(`(?:width|height): ?(?:${SMALL})[^}"]*border-radius: ?(?:50%|9999?px|999px)|border-radius: ?(?:50%|9999?px|999px)[^}"]*(?:width|height): ?(?:${SMALL})`);
  const tailwindDot = /\bsize-(?:1|1\.5|2|2\.5|3)\b[^"`]*\brounded-full\b|\brounded-full\b[^"`]*\bsize-(?:1|1\.5|2|2\.5|3)\b/;
  const banned = [/[●○◉]|&#9679;|&#x25cf;/i, /className="[^"]*\b(?:status-)?dot\b/, /\banimate-ping\b|\banimate-pulse\b|@keyframes (?:pulse|ping|blink)\b/, roundSmall, tailwindDot];
  const ALLOWED = new Set(["components/ui.tsx"]);
  const css = readdirSync(join(SRC, "styles")).map((f) => ({ path: `styles/${f}`, code: readFileSync(join(SRC, "styles", f), "utf8") }));
  it("draws no dot, pulse or ping except a person's presence", () => {
    const offenders: string[] = [];
    for (const s of [...sources, ...css, { path: "styles.css", code: readFileSync(join(SRC, "styles.css"), "utf8") }]) {
      if (ALLOWED.has(s.path)) continue;
      s.code.split("\n").forEach((line, i) => banned.some((re) => re.test(line)) && offenders.push(`${s.path}:${i + 1}`));
    }
    expect(offenders).toEqual([]);
  });
  it("the allowed dot is presence and nothing else", () => {
    const ui = readFileSync(join(SRC, "components/ui.tsx"), "utf8");
    expect(ui.split("\n").filter((l) => tailwindDot.test(l)).every((l) => /Online|Away/.test(l))).toBe(true);
  });
});
