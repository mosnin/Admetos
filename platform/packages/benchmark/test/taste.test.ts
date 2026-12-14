import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { cohenKappa, scoreTaste, TASTE_GATES } from "../src/taste.ts";

const review = (reviewer: string, fail: Record<string, string[]> = {}) => ({
  reviewer,
  builtIt: false,
  gates: Object.fromEntries(
    TASTE_GATES.map((g) => [g, ["s1", "s2", "s3", "s4"].map((shot) => (fail[g]?.includes(shot) ? { shot, pass: false, evidence: "quoted note" } : { shot, pass: true }))]),
  ),
});

describe("taste", () => {
  it("kappa is 1 for identical verdicts and symmetric", () => {
    fc.assert(fc.property(fc.array(fc.boolean(), { minLength: 1, maxLength: 30 }), fc.array(fc.boolean(), { minLength: 1, maxLength: 30 }), (a, b0) => {
      const b = a.map((_, i) => b0[i % b0.length]!);
      return cohenKappa(a, a) === 1 && Math.abs(cohenKappa(a, b) - cohenKappa(b, a)) < 1e-12 && cohenKappa(a, b) <= 1;
    }));
  });

  it("scores the share of agreed gates that pass; a gate fails on either reviewer's evidenced failure", () => {
    const r = scoreTaste({ product: "drive", reviews: [review("r1", { fit: ["s2"] }), review("r2", { fit: ["s2"] })] });
    expect(r.measure.raw).toEqual({ kind: "coverage", covered: 6, total: 7 });
    expect(r.gates.find((g) => g.gate === "fit")!.failures).toEqual(["s2: quoted note", "s2: quoted note"]);
  });

  it("a gate below the agreement floor does not count until it is rewritten", () => {
    const r = scoreTaste({ product: "drive", reviews: [review("r1", { detail: ["s1", "s2"] }), review("r2", { detail: ["s3", "s4"] })] });
    expect(r.gates.find((g) => g.gate === "detail")!.counts).toBe(false);
    expect(r.measure.raw).toEqual({ kind: "coverage", covered: 6, total: 6 });
  });

  it("refuses a builder's review and a single reviewer", () => {
    expect(() => scoreTaste({ product: "drive", reviews: [{ ...review("r1"), builtIt: true }, review("r2")] })).toThrow();
    expect(() => scoreTaste({ product: "drive", reviews: [review("r1"), review("r1")] })).toThrow(/independent/);
  });
});
