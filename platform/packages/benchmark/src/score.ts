// The scoring core of the Admetos benchmark (docs/benchmark.md, "How a score is computed").
// Every function here is pure and total: no clock, no randomness, no I/O. The report, the work orders and the
// mutation suite all read scores through these functions and nothing else.

/** The twelve dimensions of the general benchmark, in the order the spec's table gives them. Equal weights. */
export const DIMENSIONS = [
  "effort",
  "speed",
  "calm",
  "truth",
  "craft",
  "access",
  "forgiveness",
  "agent_reach",
  "reliability",
  "security",
  "portability",
  "taste",
] as const;
export type Dimension = (typeof DIMENSIONS)[number];

export const DIMENSION_NAME: Record<Dimension, string> = {
  effort: "Effort",
  speed: "Speed",
  calm: "Calm",
  truth: "Truth",
  craft: "Craft",
  access: "Access",
  forgiveness: "Forgiveness",
  agent_reach: "Agent reach",
  reliability: "Reliability",
  security: "Security",
  portability: "Portability",
  taste: "Taste",
};

/**
 * What a measure was measured as. The raw numbers are kept (never only the score) so a work order can say what
 * fixing one finding would change, by recomputing the score from patched raw numbers.
 *
 * - cost: the limit divided by what was measured (interactions, milliseconds), clipped at 1.
 * - coverage: the clean or covered share, clipped at 1.
 * - defect: 1 with no defects, else (clean + 0.5) / (units + 1), Laplace smoothed.
 */
export type Raw =
  | { kind: "cost"; limit: number; measured: number }
  | { kind: "coverage"; covered: number; total: number }
  | { kind: "defect"; clean: number; units: number };

export interface Measure {
  id: string;
  /** One of the twelve, or the ecosystem dimension (scored once for the whole set of products). */
  dimension: Dimension | "ecosystem";
  /** null when the harness could not measure it on this target; the reason says why. Never scored as zero. */
  raw: Raw | null;
  reason?: string;
}

const clip = (x: number) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);

/** Cost: limit / measured, clipped at 1. Measuring nothing at all (0) is at the limit. */
export function costScore(limit: number, measured: number): number {
  if (!(limit >= 0) || !(measured >= 0)) throw new RangeError("cost measures are non-negative");
  if (measured === 0) return 1;
  return clip(limit / measured);
}

/** Coverage: the covered share, clipped at 1. Nothing to cover is fully covered. */
export function coverageScore(covered: number, total: number): number {
  if (!(covered >= 0) || !(total >= 0)) throw new RangeError("coverage counts are non-negative");
  if (total === 0) return 1;
  return clip(covered / total);
}

/**
 * Defect: 1 when there are no defects, otherwise (clean units + 0.5) / (units + 1). The units are the screen states
 * the core jobs visit (fixed by the job cards), so adding trivial screens cannot dilute a defect.
 */
export function defectScore(clean: number, units: number): number {
  if (!Number.isInteger(clean) || !Number.isInteger(units) || clean < 0 || units < 0 || clean > units) throw new RangeError("0 <= clean <= units, integers");
  if (clean === units) return 1;
  return (clean + 0.5) / (units + 1);
}

export function rawScore(raw: Raw): number {
  switch (raw.kind) {
    case "cost":
      return costScore(raw.limit, raw.measured);
    case "coverage":
      return coverageScore(raw.covered, raw.total);
    case "defect":
      return defectScore(raw.clean, raw.units);
  }
}

/** Geometric mean. Empty input has no mean (null). A zero anywhere makes it zero: broken brakes are not averaged away. */
export function geomean(xs: readonly number[]): number | null {
  if (xs.length === 0) return null;
  let sum = 0;
  for (const x of xs) {
    if (!(x >= 0) || x > 1) throw new RangeError(`scores are in [0, 1], got ${x}`);
    if (x === 0) return 0;
    sum += Math.log(x);
  }
  return Math.exp(sum / xs.length);
}

export interface DimensionScore {
  dimension: Dimension;
  score: number | null;
  measured: number;
  unmeasured: number;
}

/** A dimension is the geometric mean of its measured measures; one with none measured has no score. */
export function scoreDimension(dimension: Dimension, measures: readonly Measure[]): DimensionScore {
  const own = measures.filter((m) => m.dimension === dimension);
  const scored = own.filter((m) => m.raw).map((m) => rawScore(m.raw!));
  return { dimension, score: geomean(scored), measured: scored.length, unmeasured: own.length - scored.length };
}

/** The spec's gates. Any of them reports the product as BLOCKED, never as zero. */
export const GATES = [
  "invented_data",
  "uncorrected_false_success",
  "core_job_cannot_finish",
  "cross_tenant_read",
  "undeclared_host",
  "permissionless_request",
  "unauthorized_spend",
] as const;
export type Gate = (typeof GATES)[number];

export interface GateFailure {
  gate: Gate;
  detail: string;
}

export interface ProductScore {
  /** Geometric mean of the dimensions that were measured, equal weights. null when none was. */
  score: number | null;
  dimensions: DimensionScore[];
  /** The weakest measured dimension: what a release is gated on. Ties go to the earlier dimension in the table. */
  weakest: Dimension | null;
  status: "SCORED" | "BLOCKED";
  gates: GateFailure[];
  /** True when any dimension went unmeasured: the score is then over fewer than twelve dimensions and says so. */
  provisional: boolean;
}

export function scoreProduct(measures: readonly Measure[], gates: readonly GateFailure[] = []): ProductScore {
  const dimensions = DIMENSIONS.map((d) => scoreDimension(d, measures));
  const scored = dimensions.filter((d) => d.score !== null);
  let weakest: Dimension | null = null;
  for (const d of scored) if (weakest === null || d.score! < dimensions.find((x) => x.dimension === weakest)!.score!) weakest = d.dimension;
  return {
    score: geomean(scored.map((d) => d.score!)),
    dimensions,
    weakest,
    status: gates.length ? "BLOCKED" : "SCORED",
    gates: [...gates],
    provisional: scored.length < DIMENSIONS.length,
  };
}

/** The ecosystem dimension: the geometric mean of its measured properties. */
export function ecosystemDimension(measures: readonly Measure[]): number | null {
  return geomean(measures.filter((m) => m.dimension === "ecosystem" && m.raw).map((m) => rawScore(m.raw!)));
}

/**
 * The ecosystem score: the square root of (the geometric mean of the product scores x the ecosystem dimension), so
 * connection weighs as much as every product put together.
 */
export function ecosystemScore(productScores: readonly number[], ecosystemDimension: number): number | null {
  const g = geomean(productScores);
  if (g === null) return null;
  if (!(ecosystemDimension >= 0) || ecosystemDimension > 1) throw new RangeError("the ecosystem dimension is in [0, 1]");
  return Math.sqrt(g * ecosystemDimension);
}

/** A finding: what is wrong, where, the measure it belongs to, and how its raw numbers change once it is fixed. */
export interface Finding {
  id: string;
  dimension: Dimension | "ecosystem";
  measure: string;
  /** The job and step, or the screen state, it was seen on. */
  where: string;
  what: string;
  /** Screenshot of the state it was seen on, relative to the report. */
  screenshot?: string;
  /** The raw numbers of each measure it touches once this one finding is fixed (a control on every screen touches many). */
  fixed: Record<string, Raw>;
}

export interface WorkOrder extends Finding {
  limit: string;
  measured: string;
  /** How much the product score rises when this finding alone is fixed. */
  marginalGain: number;
}

function describe(raw: Raw): { limit: string; measured: string } {
  switch (raw.kind) {
    case "cost":
      return { limit: String(raw.limit), measured: String(round(raw.measured)) };
    case "coverage":
      return { limit: `${raw.total} of ${raw.total}`, measured: `${raw.covered} of ${raw.total}` };
    case "defect":
      return { limit: `0 defects in ${raw.units}`, measured: `${raw.units - raw.clean} defects in ${raw.units}` };
  }
}

export const round = (x: number, places = 4) => Math.round(x * 10 ** places) / 10 ** places;

/** The marginal gain of one finding: the product score with its measure patched, minus the score without. */
export function marginalGain(measures: readonly Measure[], finding: Finding): number {
  const before = scoreProduct(measures).score ?? 0;
  const patched = measures.map((m) => (finding.fixed[m.id] ? { ...m, raw: finding.fixed[m.id]! } : m));
  const after = scoreProduct(patched).score ?? 0;
  return after - before;
}

/**
 * Every finding as a work order, sorted by marginal gain (largest first; ties by id, so the order is stable).
 *
 * A measure at zero (a job no run finishes) zeroes the geometric mean, so on its own every other fix would gain
 * nothing and the list would stop being an order. The findings on zeroed measures are ranked against the score as
 * it is; every other finding is ranked against the score with those zeroes fixed, which is the order its gain will
 * be realised in.
 */
export function workOrders(measures: readonly Measure[], findings: readonly Finding[]): WorkOrder[] {
  const zeroed = findings.filter((f) => {
    const m = measures.find((x) => x.id === f.measure);
    return m?.raw && rawScore(m.raw) === 0;
  });
  const lifted = measures.map((m) => {
    const fix = zeroed.find((f) => f.fixed[m.id]);
    return fix ? { ...m, raw: fix.fixed[m.id]! } : m;
  });
  return findings
    .map((f) => {
      const m = measures.find((x) => x.id === f.measure);
      for (const id of Object.keys(f.fixed)) if (!measures.some((x) => x.id === id)) throw new Error(`finding ${f.id} fixes measure ${id}, which does not exist`);
      if (!m) throw new Error(`finding ${f.id} names measure ${f.measure}, which does not exist`);
      const against = zeroed.includes(f) ? measures : lifted;
      return { ...f, ...(m.raw ? describe(m.raw) : { limit: "?", measured: "?" }), marginalGain: m.raw ? marginalGain(against, f) : 0 };
    })
    .sort((a, b) => b.marginalGain - a.marginalGain || a.id.localeCompare(b.id));
}
