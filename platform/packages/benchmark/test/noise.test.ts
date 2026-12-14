import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { bootstrapBand, falseBlockRate, verdict } from "../src/noise.ts";

describe("the noise band", () => {
  it("is deterministic for a seed", () => {
    const xs = [0.81, 0.79, 0.84, 0.8, 0.82];
    expect(bootstrapBand(xs, 7)).toEqual(bootstrapBand(xs, 7));
  });

  it("contains the baseline mean and lies within the baseline's range", () => {
    fc.assert(
      fc.property(fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { minLength: 5, maxLength: 5 }), fc.integer({ min: 1, max: 1000 }), (xs, seed) => {
        const b = bootstrapBand(xs, seed, 500);
        const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
        return b.lo <= mean + 1e-12 && b.hi >= mean - 1e-12 && b.lo >= Math.min(...xs) - 1e-12 && b.hi <= Math.max(...xs) + 1e-12;
      }),
    );
  });

  it("is zero-width for identical runs and for one deterministic run", () => {
    expect(bootstrapBand([1, 1, 1, 1, 1])).toMatchObject({ lo: 1, hi: 1 });
    expect(bootstrapBand([0.4])).toMatchObject({ lo: 0.4, hi: 0.4, n: 1 });
  });

  it("calls a fall only when the re-run confirms it", () => {
    const b = bootstrapBand([0.8, 0.81, 0.79, 0.8, 0.8]);
    expect(verdict(b, 0.8)).toBe("holds");
    expect(verdict(b, 0.5)).toBe("unconfirmed");
    expect(verdict(b, 0.5, 0.8)).toBe("unconfirmed");
    expect(verdict(b, 0.5, 0.52)).toBe("fell");
    expect(verdict(b, 0.95)).toBe("rose");
  });

  it("matches the spec's arithmetic: about forty measures block a harmless change more often than not without the re-run, and under one in thirty with it", () => {
    expect(falseBlockRate(40, 0.025, false)).toBeGreaterThan(0.5);
    expect(falseBlockRate(40, 0.025, true)).toBeLessThan(1 / 30);
  });
});
