import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { FITNESS_MIN_GRADED, compareFitness, costPerHeld, fitnessEvidence, fitnessOf, scoreOf, type OutcomeCounts, type Rankable } from "../src/index.js";

const SEED = 20261213;
const counts = (met: number, missed: number, refuted = 0, unevaluable = 0): OutcomeCounts => ({ met, missed, refuted, unevaluable });
const arbCounts = fc.record({ met: fc.nat(300), missed: fc.nat(300), refuted: fc.nat(100), unevaluable: fc.nat(50) });
const arbGates = fc.record({ passed: fc.nat(200), failed: fc.nat(200) });

describe("fitness (ADR 0068)", () => {
  it("folds gates into the claims: a pass is met, a fail is missed, never refuted", () => {
    expect(fitnessEvidence(counts(3, 1, 2, 4), { passed: 5, failed: 6 })).toEqual(counts(8, 7, 2, 4));
  });

  it("is the lower bound of the evidence's interval, and says when there is too little", () => {
    const f = fitnessOf(counts(9, 1, 1, 1), { passed: 1, failed: 1 });
    expect(f.evidence).toEqual(scoreOf(counts(10, 2, 1, 1)));
    expect(f.score).toBe(f.evidence.lower);
    expect(f.state).toBe("scored");
    expect(fitnessOf(counts(0, 0, 0, 7), { passed: 0, failed: 0 })).toEqual({ score: null, state: "insufficient", evidence: scoreOf(counts(0, 0, 0, 7)) });
    expect(fitnessOf(counts(FITNESS_MIN_GRADED - 1, 0), { passed: 0, failed: 0 }).state).toBe("insufficient");
    expect(fitnessOf(counts(FITNESS_MIN_GRADED, 0), { passed: 0, failed: 0 }).state).toBe("scored");
  });

  it("is earned: a perfect record scores higher with more of it", () => {
    const scores = [1, 3, 10, 30, 100].map((n) => fitnessOf(counts(n, 0), { passed: 0, failed: 0 }).score!);
    for (let i = 1; i < scores.length; i++) expect(scores[i]).toBeGreaterThan(scores[i - 1]!);
    expect(scores[0]).toBeLessThan(0.25);
  });

  it("never rises with a refutation or a failed gate, never falls with a held outcome, and stays in [0, 1]", () => {
    fc.assert(
      fc.property(arbCounts, arbGates, (c, g) => {
        const base = fitnessOf(c, g).score ?? 0;
        const inRange = base >= 0 && base <= 1;
        const refuted = fitnessOf({ ...c, refuted: c.refuted + 1 }, g).score!;
        const failed = fitnessOf(c, { ...g, failed: g.failed + 1 }).score!;
        const met = fitnessOf({ ...c, met: c.met + 1 }, g).score!;
        const passed = fitnessOf(c, { ...g, passed: g.passed + 1 }).score!;
        const empty = c.met + c.missed + c.refuted + g.passed + g.failed === 0;
        return inRange && refuted <= base + 1e-9 && failed <= base + 1e-9 && (empty || (met >= base - 1e-9 && passed >= base - 1e-9));
      }),
      { seed: SEED, numRuns: 300 },
    );
  });

  it("is deterministic and ignores unevaluable", () => {
    fc.assert(
      fc.property(arbCounts, arbGates, (c, g) => {
        const a = JSON.stringify(fitnessOf(c, g));
        return a === JSON.stringify(fitnessOf({ ...c }, { ...g })) && fitnessOf(c, g).score === fitnessOf({ ...c, unevaluable: c.unevaluable + 5 }, g).score;
      }),
      { seed: SEED, numRuns: 200 },
    );
  });

  it("prices a held outcome, and has no price for nothing", () => {
    expect(costPerHeld(4_000_000, 10)).toBe(400_000);
    expect(costPerHeld(10, 3)).toBe(3);
    expect(costPerHeld(5_000, 0)).toBeNull();
    expect(costPerHeld(-5, 2)).toBe(0);
  });

  it("ranks scored before insufficient, then score, then cheaper, then id, as a total order", () => {
    const r = (id: string, state: "scored" | "insufficient", score: number | null, cost: number | null): Rankable => ({ id, fitness: { state, score }, costPerHeld: cost });
    const list = [r("e", "insufficient", 0.9, 1), r("d", "scored", 0.5, null), r("c", "scored", 0.5, 7), r("b", "scored", 0.8, 100), r("a", "scored", 0.5, 7), r("f", "insufficient", null, null)];
    expect([...list].sort(compareFitness).map((x) => x.id)).toEqual(["b", "a", "c", "d", "e", "f"]);
    fc.assert(
      fc.property(fc.shuffledSubarray(list, { minLength: list.length }), (shuffled) => JSON.stringify([...shuffled].sort(compareFitness)) === JSON.stringify([...list].sort(compareFitness))),
      { seed: SEED },
    );
  });
});
