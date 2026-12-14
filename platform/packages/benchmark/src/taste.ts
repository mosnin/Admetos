// Taste: the one judged dimension (docs/benchmark.md, row 12). Seven gates, two independent reviewers per gate who
// did not build the work, every finding tied to a named screenshot and a quoted note. The rubric is rubric/taste.md.
import { z } from "zod";
import type { Measure } from "./score.ts";

export const TASTE_GATES = ["job", "ecosystem", "structure", "system", "components", "detail", "fit"] as const;
export type TasteGate = (typeof TASTE_GATES)[number];

/** Below this kappa a gate is ambiguous and is rewritten before its score counts (a convention, not a derived limit). */
export const KAPPA_FLOOR = 0.6;

const Item = z.object({
  /** The screen state or screenshot judged. */
  shot: z.string().min(1),
  pass: z.boolean(),
  /** A failure carries evidence: what is wrong and the note it breaks, quoted. */
  evidence: z.string().optional(),
});

export const Review = z.object({
  reviewer: z.string().min(1),
  /** The reviewer did not build the work. Reviews by a builder are refused. */
  builtIt: z.literal(false),
  gates: z.record(z.enum(TASTE_GATES), z.array(Item).min(1)),
});
export type Review = z.infer<typeof Review>;

export const TasteFile = z.object({ product: z.string(), reviews: z.array(Review).length(2) });

/** Cohen's kappa for two raters' pass/fail verdicts on the same items. */
export function cohenKappa(a: readonly boolean[], b: readonly boolean[]): number {
  if (a.length !== b.length || a.length === 0) throw new RangeError("two equal, non-empty lists");
  const n = a.length;
  let agree = 0;
  let aPass = 0;
  let bPass = 0;
  for (let i = 0; i < n; i++) {
    if (a[i] === b[i]) agree++;
    if (a[i]) aPass++;
    if (b[i]) bPass++;
  }
  const po = agree / n;
  const pe = (aPass / n) * (bPass / n) + (1 - aPass / n) * (1 - bPass / n);
  if (pe === 1) return 1; // both raters gave one verdict to everything: complete agreement
  return (po - pe) / (1 - pe);
}

export interface TasteResult {
  gates: { gate: TasteGate; pass: boolean; kappa: number; counts: boolean; failures: string[] }[];
  measure: Measure;
}

/** A gate fails if either reviewer fails any item with evidence. Gates below the kappa floor do not count yet. */
export function scoreTaste(raw: unknown): TasteResult {
  const file = TasteFile.parse(raw);
  const [r1, r2] = file.reviews as [Review, Review];
  if (r1.reviewer === r2.reviewer) throw new Error("two independent reviewers");
  const gates = TASTE_GATES.map((gate) => {
    const a = r1.gates[gate] ?? [];
    const b = r2.gates[gate] ?? [];
    const shots = [...new Set([...a, ...b].map((i) => i.shot))].sort();
    const va = shots.map((s) => a.find((i) => i.shot === s)?.pass ?? true);
    const vb = shots.map((s) => b.find((i) => i.shot === s)?.pass ?? true);
    const failures = [...a, ...b].filter((i) => !i.pass && i.evidence).map((i) => `${i.shot}: ${i.evidence}`);
    const kappa = shots.length ? cohenKappa(va, vb) : 1;
    return { gate, pass: failures.length === 0, kappa, counts: kappa >= KAPPA_FLOOR, failures };
  });
  const counted = gates.filter((g) => g.counts);
  return {
    gates,
    measure: {
      id: "taste.gates",
      dimension: "taste",
      raw: counted.length ? { kind: "coverage", covered: counted.filter((g) => g.pass).length, total: counted.length } : null,
      ...(counted.length ? {} : { reason: "every gate is below the agreement floor" }),
    },
  };
}
