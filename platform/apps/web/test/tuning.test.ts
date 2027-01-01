// Live tuning (lib/tuning): production resolves every tuned config to exactly what DialKit shows before anyone
// touches a control, the CSS that paints before the app runs carries the same values, and only lib/tuning
// reaches DialKit.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { type DialConfig, DialStore, resolveDialValues } from "dialkit/store";
import { describe, expect, it } from "vitest";
import { FACE, ORB } from "./fixtures/previous-ui/components/orb/tuning";
import { PRELOADER } from "./fixtures/previous-ui/components/preloader/PostSignInPreloader";
import { STEPS } from "./fixtures/previous-ui/components/steps";
import { MOTION, motionVars } from "./fixtures/previous-ui/lib/ease";
import { SURFACES, surfaceVars } from "./fixtures/previous-ui/lib/surfaces";
import { useDialKit as standIn } from "./fixtures/previous-ui/lib/tuning/stand-in";

const SRC = new URL("../src/", import.meta.url).pathname;
const read = (p: string) => readFileSync(join(SRC, p), "utf8");

/** What DialKit's own store resolves for a config nobody has tuned. */
function dialkitDefaults(id: string, config: Parameters<typeof resolveDialValues>[0]) {
  DialStore.registerPanel(id, id, config);
  try {
    return resolveDialValues(config, DialStore.getValues(id));
  } finally {
    DialStore.unregisterPanel(id);
  }
}

const CONFIGS = { MOTION, SURFACES, STEPS, PRELOADER, ORB, FACE };

describe("the production stand-in", () => {
  for (const [name, config] of Object.entries(CONFIGS)) {
    it(`resolves ${name} exactly as DialKit does`, () => {
      expect(standIn(name, config)).toEqual(dialkitDefaults(`parity-${name}`, config));
    });
  }

  it("matches DialKit on the edges too: out-of-range, swapped and empty ranges, selects, springs, easings, folders", () => {
    const edge = {
      clamped: [12, 0, 10],
      swapped: [5, 10, 0],
      empty: [3, 3, 3],
      bare: 1.5,
      on: true,
      words: "Hello",
      colour: "#5b5bd6",
      choice: { type: "select", options: ["a", "b"] },
      chosen: { type: "select", options: [{ value: "x", label: "X" }, { value: "y", label: "Y" }], default: "y" },
      time: { type: "spring", visualDuration: 0.3, bounce: 0 },
      physics: { type: "spring", stiffness: 300, damping: 30, mass: 1 },
      curve: { type: "easing", duration: 0.2, ease: [0.4, 0, 1, 1] },
      go: { type: "action" },
      folder: { _collapsed: true, inner: [2, 0, 4], deeper: { n: [1, 0, 2, 0.5] } },
    } satisfies DialConfig;
    const warn = console.warn;
    console.warn = () => {}; // DialKit reports the odd ranges; that is the point here
    try {
      expect(standIn("edge", edge)).toEqual(dialkitDefaults("parity-edge", edge));
    } finally {
      console.warn = warn;
    }
  });

  it("hands back one stable object per config, so effects keyed on it settle", () => {
    expect(standIn("Motion", MOTION)).toBe(standIn("Motion", MOTION));
  });
});

describe("first paint matches the declared values", () => {
  const css = read("styles.css");
  const declared = (prop: string) => new RegExp(`^\\s*${prop}: ([^;]+);`, "m").exec(css)?.[1];
  const motion = { easeOut: { ...MOTION.easeOut, ease: [...MOTION.easeOut.ease] }, easeOutStrong: { ...MOTION.easeOutStrong, ease: [...MOTION.easeOutStrong.ease] }, easeIn: { ...MOTION.easeIn, ease: [...MOTION.easeIn.ease] }, quick: MOTION.quick[0], medium: MOTION.medium[0], slow: MOTION.slow[0] } as Parameters<typeof motionVars>[0];
  const surfaces = standIn("surfaces", SURFACES) as Parameters<typeof surfaceVars>[0];

  for (const [prop, value] of Object.entries({ ...motionVars(motion), ...surfaceVars(surfaces) })) {
    it(`styles.css declares ${prop}: ${value}`, () => expect(declared(prop), `copy the tuned value into styles.css`).toBe(value));
  }

  it("the backdrops' fallbacks are the declared values", () => {
    const sheet = read("components/sheet.tsx");
    const s = surfaceVars(surfaces);
    expect(css).toContain(`var(--modal-scrim, ${s["--modal-scrim"]})`);
    expect(css).toContain(`var(--modal-blur, ${s["--modal-blur"]})`);
    expect(css).toContain(`var(--modal-open, ${s["--modal-open"]})`);
    expect(css).toContain(`var(--modal-close, ${s["--modal-close"]})`);
    expect(sheet).toContain(`var(--sheet-scrim,${s["--sheet-scrim"]})`);
    expect(sheet).toContain(`var(--sheet-open,${s["--sheet-open"]})`);
  });

  it("the preloader's fallbacks are its declared timings", () => {
    const pl = read("styles/preloader.css");
    const t = standIn("preloader", PRELOADER) as { settle: number; sweep: number; lockup: number; out: number };
    expect(pl).toContain(`var(--pl-settle, ${t.settle}ms)`);
    expect(pl).toContain(`var(--pl-sweep, ${t.sweep}ms)`);
    expect(pl).toContain(`var(--pl-lockup, ${t.lockup}ms)`);
    expect(pl).toContain(`var(--pl-out, ${t.out}ms)`);
  });

  it("there is one ease-out: no second curve under another name", () => {
    const all = [read("styles.css"), ...readdirSync(join(SRC, "styles")).map((f) => read(`styles/${f}`))].join("\n");
    expect(all).not.toContain("cubic-bezier(0.16, 1, 0.3, 1)");
  });
});

describe("only lib/tuning reaches DialKit", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) return f === "jiggicons" ? [] : files(p);
      return /\.(ts|tsx|css)$/.test(f) ? [p] : [];
    });
  it("imports dialkit nowhere else", () => {
    const offenders = files(SRC)
      .map((p) => relative(SRC, p))
      .filter((p) => !p.startsWith("lib/tuning/") && /from ["']dialkit|import ["']dialkit/.test(read(p)));
    expect(offenders).toEqual([]);
  });
  it("keeps the panel's state off browser storage (no persist)", () => {
    const offenders = files(SRC)
      .map((p) => relative(SRC, p))
      .filter((p) => /\bpersist\s*:/.test(read(p)));
    expect(offenders).toEqual([]);
  });
});
