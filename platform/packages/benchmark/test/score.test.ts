import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { costScore, coverageScore, defectScore, DIMENSIONS, ecosystemScore, geomean, marginalGain, scoreProduct, workOrders, type Finding, type Measure } from "../src/score.ts";

const unit = fc.double({ min: 0.001, max: 1, noNaN: true });

describe("measures", () => {
  it("a cost scores the limit over what was measured, clipped at 1", () => {
    expect(costScore(2, 4)).toBe(0.5);
    expect(costScore(4, 2)).toBe(1);
    expect(costScore(3, 0)).toBe(1);
    expect(costScore(3, Infinity)).toBe(0);
    fc.assert(fc.property(fc.double({ min: 0, max: 1e6, noNaN: true }), fc.double({ min: 0, max: 1e6, noNaN: true }), (l, m) => {
      const s = costScore(l, m);
      return s >= 0 && s <= 1;
    }));
  });

  it("a cost never rises when more was measured", () => {
    fc.assert(fc.property(fc.double({ min: 0.1, max: 100, noNaN: true }), fc.double({ min: 0.1, max: 100, noNaN: true }), fc.double({ min: 0, max: 100, noNaN: true }), (l, m, d) => costScore(l, m + d) <= costScore(l, m)));
  });

  it("coverage is the covered share, clipped at 1", () => {
    expect(coverageScore(3, 4)).toBe(0.75);
    expect(coverageScore(0, 0)).toBe(1);
    expect(coverageScore(5, 4)).toBe(1);
  });

  it("a defect measure is 1 with none, else (clean + 0.5) / (units + 1)", () => {
    expect(defectScore(10, 10)).toBe(1);
    expect(defectScore(9, 10)).toBeCloseTo(9.5 / 11);
    expect(defectScore(0, 1)).toBe(0.25);
    expect(defectScore(0, 0)).toBe(1);
    fc.assert(fc.property(fc.integer({ min: 1, max: 500 }), fc.integer({ min: 0, max: 500 }), (units, c) => {
      const clean = Math.min(c, units - 1);
      const s = defectScore(clean, units);
      // Smoothed: one defect never zeroes a product, and always costs something.
      return s > 0 && s < 1;
    }));
  });

  it("fixing a defect always raises the score, and adding clean units cannot hide one at a fixed unit count", () => {
    fc.assert(fc.property(fc.integer({ min: 2, max: 200 }), fc.integer({ min: 0, max: 199 }), (units, c) => {
      const clean = Math.min(c, units - 2);
      return defectScore(clean + 1, units) > defectScore(clean, units);
    }));
  });
});

describe("geometric means", () => {
  it("is the geometric mean, and a zero anywhere is zero", () => {
    expect(geomean([0.25, 1])).toBeCloseTo(0.5);
    expect(geomean([0, 1, 1])).toBe(0);
    expect(geomean([])).toBeNull();
  });

  it("lies between the smallest and the largest score", () => {
    fc.assert(fc.property(fc.array(unit, { minLength: 1, maxLength: 20 }), (xs) => {
      const g = geomean(xs)!;
      return g >= Math.min(...xs) - 1e-12 && g <= Math.max(...xs) + 1e-12;
    }));
  });

  it("never exceeds the arithmetic mean, so one strong dimension cannot carry a weak one", () => {
    fc.assert(fc.property(fc.array(unit, { minLength: 1, maxLength: 20 }), (xs) => geomean(xs)! <= xs.reduce((s, x) => s + x, 0) / xs.length + 1e-12));
  });

  it("is monotone in every argument", () => {
    fc.assert(fc.property(fc.array(unit, { minLength: 1, maxLength: 12 }), fc.nat(11), fc.double({ min: 0, max: 1, noNaN: true }), (xs, i, up) => {
      const k = i % xs.length;
      const ys = [...xs];
      ys[k] = Math.min(1, ys[k]! + up * (1 - ys[k]!));
      return geomean(ys)! >= geomean(xs)! - 1e-12;
    }));
  });
});

const m = (id: string, dimension: Measure["dimension"], raw: Measure["raw"]): Measure => ({ id, dimension, raw });

describe("the product score", () => {
  it("is the geometric mean of the dimensions, each the geometric mean of its measures, with the weakest named", () => {
    const measures = [m("e1", "effort", { kind: "cost", limit: 1, measured: 4 }), m("e2", "effort", { kind: "cost", limit: 1, measured: 1 }), m("t", "truth", { kind: "defect", clean: 3, units: 3 })];
    const s = scoreProduct(measures);
    expect(s.dimensions.find((d) => d.dimension === "effort")!.score).toBeCloseTo(0.5);
    expect(s.score).toBeCloseTo(Math.sqrt(0.5));
    expect(s.weakest).toBe("effort");
    expect(s.provisional).toBe(true);
    expect(s.status).toBe("SCORED");
  });

  it("weighs the twelve dimensions equally", () => {
    fc.assert(fc.property(fc.array(unit, { minLength: 12, maxLength: 12 }), (xs) => {
      const measures = DIMENSIONS.map((d, i) => m(d, d, { kind: "coverage", covered: xs[i]! * 1000, total: 1000 }));
      const permuted = DIMENSIONS.map((d, i) => m(d, d, { kind: "coverage", covered: xs[(i + 5) % 12]! * 1000, total: 1000 }));
      return Math.abs(scoreProduct(measures).score! - scoreProduct(permuted).score!) < 1e-9 && !scoreProduct(measures).provisional;
    }));
  });

  it("the weakest dimension is never above the product score", () => {
    fc.assert(fc.property(fc.array(unit, { minLength: 12, maxLength: 12 }), (xs) => {
      const s = scoreProduct(DIMENSIONS.map((d, i) => m(d, d, { kind: "coverage", covered: xs[i]! * 1000, total: 1000 })));
      return s.dimensions.find((d) => d.dimension === s.weakest)!.score! <= s.score! + 1e-12;
    }));
  });

  it("a gate reports BLOCKED, never zero", () => {
    const s = scoreProduct([m("t", "truth", { kind: "defect", clean: 1, units: 1 })], [{ gate: "undeclared_host", detail: "x" }]);
    expect(s.status).toBe("BLOCKED");
    expect(s.score).toBe(1);
  });

  it("an unmeasured measure is left out, not scored as zero", () => {
    const s = scoreProduct([m("t", "truth", { kind: "defect", clean: 1, units: 1 }), m("p", "portability", null)]);
    expect(s.score).toBe(1);
    expect(s.dimensions.find((d) => d.dimension === "portability")!.score).toBeNull();
  });
});

describe("the ecosystem score", () => {
  it("is the square root of the products' geometric mean times the ecosystem dimension", () => {
    expect(ecosystemScore([0.5, 0.5], 0.5)).toBeCloseTo(0.5);
    expect(ecosystemScore([1, 0.25], 1)).toBeCloseTo(Math.sqrt(0.5));
    fc.assert(fc.property(fc.array(unit, { minLength: 1, maxLength: 20 }), unit, (ps, e) => {
      const s = ecosystemScore(ps, e)!;
      // Connection weighs as much as every product together: it sits between the two.
      return s >= Math.min(geomean(ps)!, e) - 1e-12 && s <= Math.max(geomean(ps)!, e) + 1e-12;
    }));
  });
});

describe("work orders", () => {
  it("each carries its marginal gain, and they come sorted by it", () => {
    const measures = [m("e1", "effort", { kind: "cost", limit: 1, measured: 4 }), m("t", "truth", { kind: "defect", clean: 9, units: 10 }), m("c", "craft", { kind: "defect", clean: 5, units: 10 })];
    const findings: Finding[] = [
      { id: "a", dimension: "truth", measure: "t", where: "s1", what: "term", fixed: { t: { kind: "defect", clean: 10, units: 10 } } },
      { id: "b", dimension: "effort", measure: "e1", where: "job", what: "slow", fixed: { e1: { kind: "cost", limit: 1, measured: 1 } } },
      { id: "c", dimension: "craft", measure: "c", where: "s2", what: "dot", fixed: { c: { kind: "defect", clean: 6, units: 10 } } },
    ];
    const orders = workOrders(measures, findings);
    // A geometric mean rewards relative change: one fix on the weak craft measure (5.5 to 6.5 of 11)
    // outranks clearing the last truth defect (9.5 to 11 of 11).
    expect(orders.map((o) => o.id)).toEqual(["b", "c", "a"]);
    for (const o of orders) expect(o.marginalGain).toBeCloseTo(marginalGain(measures, o));
    expect(orders.every((o, i) => i === 0 || orders[i - 1]!.marginalGain >= o.marginalGain)).toBe(true);
  });

  it("a fix never lowers the score", () => {
    fc.assert(fc.property(fc.integer({ min: 2, max: 50 }), fc.integer({ min: 0, max: 48 }), fc.double({ min: 1, max: 50, noNaN: true }), (units, c, measured) => {
      const clean = Math.min(c, units - 1);
      const measures = [m("t", "truth", { kind: "defect", clean, units }), m("e", "effort", { kind: "cost", limit: 1, measured })];
      const f: Finding = { id: "x", dimension: "truth", measure: "t", where: "", what: "", fixed: { t: { kind: "defect", clean: clean + 1, units } } };
      return marginalGain(measures, f) > 0;
    }));
  });
});

describe("work orders when a measure is zero", () => {
  it("still ranks every other finding, against the score with the zero fixed", () => {
    const measures = [m("e", "effort", { kind: "cost", limit: 1, measured: Infinity }), m("t", "truth", { kind: "defect", clean: 1, units: 3 }), m("c", "craft", { kind: "defect", clean: 2, units: 3 })];
    const findings: Finding[] = [
      { id: "e", dimension: "effort", measure: "e", where: "", what: "", fixed: { e: { kind: "cost", limit: 1, measured: 1 } } },
      { id: "t", dimension: "truth", measure: "t", where: "", what: "", fixed: { t: { kind: "defect", clean: 2, units: 3 } } },
      { id: "c", dimension: "craft", measure: "c", where: "", what: "", fixed: { c: { kind: "defect", clean: 3, units: 3 } } },
    ];
    const orders = workOrders(measures, findings);
    expect(orders.every((o) => o.marginalGain > 0)).toBe(true);
    expect(orders[0]!.id).toBe("e");
  });
});
